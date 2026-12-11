// Soundscape wake function.
//
// The bot's server is switched off when nobody is using it. This function is
// the part that is always there: Discord sends every slash command and button
// press here, and the control room's front door lives here too.
//
//   server up   -> pass the interaction straight through to the bot
//   server down -> tell Discord "thinking…", start the server, and hand the
//                  interaction over once the bot is ready (about a minute)
//
// No dependencies beyond the AWS SDK that ships with the Lambda runtime.

import https from 'node:https';
import {
  DescribeInstancesCommand,
  EC2Client,
  StartInstancesCommand,
} from '@aws-sdk/client-ec2';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { holdingResponse, signatureIsValid } from './logic.mjs';

const {
  INSTANCE_ID,
  ROOM_HOSTNAME,
  PARAMETER_PREFIX,
  AWS_LAMBDA_FUNCTION_NAME,
} = process.env;

const ec2 = new EC2Client({});
const lambda = new LambdaClient({});
const ssm = new SSMClient({});

const FORWARD_TIMEOUT_MS = 1500;
const BOOT_WAIT_MS = 4 * 60_000;

let cachedSecrets = null;
const secrets = async () => {
  if (cachedSecrets === null) {
    const read = async (name) => {
      const result = await ssm.send(
        new GetParameterCommand({
          Name: `${PARAMETER_PREFIX}/${name}`,
          WithDecryption: true,
        }),
      );
      return result.Parameter.Value.trim();
    };
    const [publicKey, internalSecret] = await Promise.all([
      read('public-key'),
      read('internal-secret'),
    ]);
    cachedSecrets = { publicKey, internalSecret };
  }

  return cachedSecrets;
};

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const instanceState = async () => {
  const result = await ec2.send(
    new DescribeInstancesCommand({ InstanceIds: [INSTANCE_ID] }),
  );
  const instance = result.Reservations?.[0]?.Instances?.[0];
  return {
    state: instance?.State?.Name ?? 'unknown',
    ip: instance?.PublicIpAddress ?? null,
  };
};

const startInstance = async () => {
  try {
    await ec2.send(new StartInstancesCommand({ InstanceIds: [INSTANCE_ID] }));
  } catch (error) {
    // "stopping" instances cannot be started yet; the waiter retries.
    console.log(`start: ${error.name}`);
  }
};

/**
 * Talk to the bot by IP with the right TLS name, so a DNS record that has not
 * caught up with the server's new address cannot get in the way.
 */
const callBot = (ip, { method, path, headers = {}, body = null, timeoutMs }) =>
  new Promise((resolve) => {
    const request = https.request(
      {
        host: ip,
        servername: ROOM_HOSTNAME,
        method,
        path,
        headers: { host: ROOM_HOSTNAME, ...headers },
        timeout: timeoutMs,
      },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      },
    );
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(0));
    request.end(body);
  });

const forward = async (ip, rawBody, alreadyDeferred, timeoutMs) => {
  const { internalSecret } = await secrets();
  return callBot(ip, {
    method: 'POST',
    path: '/internal/interactions',
    headers: {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(rawBody),
      'x-internal-secret': internalSecret,
      ...(alreadyDeferred ? { 'x-already-deferred': '1' } : {}),
    },
    body: rawBody,
    timeoutMs,
  });
};

const botIsUp = async (ip) =>
  (await callBot(ip, {
    method: 'GET',
    path: '/healthz',
    timeoutMs: FORWARD_TIMEOUT_MS,
  })) === 200;

/** Second, asynchronous invocation: wait for the bot, then hand over. */
const deliverWhenReady = async ({ rawBody }) => {
  const deadline = Date.now() + BOOT_WAIT_MS;
  while (Date.now() < deadline) {
    const { state, ip } = await instanceState();
    if (state === 'stopped') {
      await startInstance();
    } else if (state === 'running' && ip !== null) {
      if ((await forward(ip, rawBody, true, 5000)) === 202) {
        return;
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 3000));
  }

  console.log('Gave up waiting for the bot to start.');
};

const handleInteraction = async (event) => {
  const rawBody = event.isBase64Encoded
    ? Buffer.from(event.body ?? '', 'base64').toString('utf8')
    : (event.body ?? '');
  const { publicKey } = await secrets();
  const signature = event.headers['x-signature-ed25519'] ?? '';
  const timestamp = event.headers['x-signature-timestamp'] ?? '';
  if (!signatureIsValid(publicKey, signature, timestamp, rawBody)) {
    return { statusCode: 401, body: 'invalid request signature' };
  }

  const interaction = JSON.parse(rawBody);
  if (interaction.type === 1) {
    return json(200, { type: 1 });
  }

  const { state, ip } = await instanceState();
  if (state === 'running' && ip !== null) {
    if ((await forward(ip, rawBody, false, FORWARD_TIMEOUT_MS)) === 202) {
      // The bot answers Discord itself through the callback endpoint.
      return { statusCode: 202 };
    }
  }

  if (interaction.type !== 4) {
    if (state === 'stopped') {
      await startInstance();
    }

    await lambda.send(
      new InvokeCommand({
        FunctionName: AWS_LAMBDA_FUNCTION_NAME,
        InvocationType: 'Event',
        Payload: JSON.stringify({ deliver: true, rawBody }),
      }),
    );
  }

  return json(200, holdingResponse(interaction));
};

const wakePage = (target) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Waking Soundscape</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: #14242a; color: #e9efec; font: 1rem/1.5 system-ui, sans-serif; }
  main { max-width: 26rem; padding: 2rem; }
  h1 { font-size: 1.8rem; margin: 0 0 .5rem; }
  p { margin: 0 0 1rem; color: #a9bcbb; }
  .bar { height: 4px; background: #2c4047; border-radius: 2px; overflow: hidden; }
  .bar i { display: block; height: 100%; width: 0; background: #f0b545; transition: width 1s linear; }
  a { color: #f0b545; }
</style>
</head>
<body>
<main>
  <h1>Waking up</h1>
  <p id="note">Soundscape switches itself off when nobody is using it. Starting it takes about a minute.</p>
  <div class="bar" role="progressbar" aria-label="Starting"><i id="fill"></i></div>
  <p style="margin-top:1rem"><a id="link" href="${target}" hidden>Open the control room</a></p>
</main>
<script>
  const target = ${JSON.stringify(target)};
  const started = Date.now();
  const tick = async () => {
    document.getElementById('fill').style.width =
      Math.min(95, ((Date.now() - started) / 70000) * 100) + '%';
    try {
      const status = await (await fetch('/status', { cache: 'no-store' })).json();
      if (status.ready) {
        // The server is up; give DNS a moment to follow it, then go.
        try { await fetch(new URL('/healthz', target), { mode: 'no-cors', cache: 'no-store' }); location.replace(target); return; }
        catch { /* address not visible from here yet */ }
      }
    } catch { /* try again */ }
    if (Date.now() - started > 240000) {
      document.getElementById('note').textContent = 'This is taking longer than it should. Try the link below, or reload in a minute.';
      document.getElementById('link').hidden = false;
      return;
    }
    setTimeout(tick, 3000);
  };
  tick();
</script>
</body>
</html>`;

const handleWeb = async (event) => {
  const path = event.rawPath ?? '/';
  const { state, ip } = await instanceState();
  const ready = state === 'running' && ip !== null && (await botIsUp(ip));

  if (path === '/status') {
    return {
      statusCode: 200,
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      },
      body: JSON.stringify({ ready, state }),
    };
  }

  // Only the control room's own page paths are passed through.
  const safePath = /^\/g\/[\w-]{1,32}$/.test(path) ? path : '/';
  const target = `https://${ROOM_HOSTNAME}${safePath}`;
  if (ready) {
    return {
      statusCode: 302,
      headers: { location: target, 'cache-control': 'no-store' },
    };
  }

  if (state === 'stopped') {
    await startInstance();
  }

  return {
    statusCode: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self' https://${ROOM_HOSTNAME}`,
    },
    body: wakePage(target),
  };
};

export const handler = async (event) => {
  if (event.deliver === true) {
    await deliverWhenReady(event);
    return {};
  }

  const method = event.requestContext?.http?.method;
  if (method === 'POST' && event.rawPath === '/discord/interactions') {
    return handleInteraction(event);
  }

  if (method === 'GET') {
    return handleWeb(event);
  }

  return { statusCode: 404, body: 'Not found' };
};
