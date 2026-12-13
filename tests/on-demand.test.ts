import { generateKeyPairSync, sign } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config';
import { adoptDeferred } from '../src/discord/interactions';
import { openDatabase } from '../src/store/database';
import { WebSessionStore } from '../src/store/web-session-store';
import { createWebServer, WebServer } from '../src/web/server';
import { createHarness, dj, GUILD, Harness } from './helpers/harness';

const SECRET = 'shared-secret-for-tests';

describe('internal routes for the wake function', () => {
  let h: Harness;
  let web: WebServer;
  let ready = true;
  const ingested: { payload: unknown; deferred: boolean }[] = [];

  const start = (internalSecret: string | undefined): void => {
    web = createWebServer({
      config: loadConfig({ DEMO_MODE: '1', INTERNAL_SECRET: internalSecret }),
      service: h.service,
      directory: h.directory,
      sessions: new WebSessionStore(openDatabase(':memory:')),
      oauth: {
        exchangeCode: async () => '',
        fetchUser: async () => ({ id: '', username: '', avatarUrl: null }),
        fetchGuilds: async () => [],
      },
      isReady: () => ready,
      ingestInteraction: (payload, deferred) =>
        ingested.push({ payload, deferred }),
    });
  };

  beforeEach(async () => {
    h = await createHarness();
    ready = true;
    ingested.length = 0;
  });

  afterEach(() => {
    web.close();
    h.cleanup();
  });

  it('do not exist unless a secret is configured', async () => {
    start(undefined);
    await request(web.app).get('/internal/idle').expect(404);
    await request(web.app)
      .get('/internal/idle')
      .set('X-Internal-Secret', '')
      .expect(404);
  });

  it('reject the wrong secret', async () => {
    start(SECRET);
    await request(web.app)
      .get('/internal/idle')
      .set('X-Internal-Secret', 'nope')
      .expect(404);
    await request(web.app)
      .post('/internal/interactions')
      .send({ id: '1' })
      .expect(404);
    expect(ingested).toHaveLength(0);
  });

  it('pass interactions to the bot, noting which were already deferred', async () => {
    start(SECRET);
    await request(web.app)
      .post('/internal/interactions')
      .set('X-Internal-Secret', SECRET)
      .send({ id: '1', type: 2 })
      .expect(202);
    await request(web.app)
      .post('/internal/interactions')
      .set('X-Internal-Secret', SECRET)
      .set('X-Already-Deferred', '1')
      .send({ id: '2', type: 2 })
      .expect(202);
    expect(ingested).toEqual([
      { payload: { id: '1', type: 2 }, deferred: false },
      { payload: { id: '2', type: 2 }, deferred: true },
    ]);
  });

  it('answer 503 until the bot is connected to Discord', async () => {
    start(SECRET);
    ready = false;
    await request(web.app)
      .post('/internal/interactions')
      .set('X-Internal-Secret', SECRET)
      .send({ id: '1' })
      .expect(503);
    expect(ingested).toHaveLength(0);
  });

  it('report busy while a session is live, and idle time once it is not', async () => {
    start(SECRET);
    const idle = () =>
      request(web.app)
        .get('/internal/idle')
        .set('X-Internal-Secret', SECRET)
        .expect(200);

    expect((await idle()).body).toMatchObject({ busy: false });
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    expect((await idle()).body).toEqual({ busy: true, idleSeconds: 0 });
    h.service.leave(GUILD, dj);
    const after = (await idle()).body;
    expect(after.busy).toBe(false);
    expect(after.idleSeconds).toBeLessThan(5);
  });
});

describe('adopting an interaction the wake function already deferred', () => {
  const fake = () => {
    const editReply = vi.fn(async (options: unknown) => ({
      id: 'message-1',
      options,
    }));
    const interaction = {
      deferred: false,
      editReply,
      reply: vi.fn(),
      deferReply: vi.fn(),
      update: vi.fn(),
      deferUpdate: vi.fn(),
    };
    adoptDeferred(interaction as never);
    return { interaction, editReply };
  };

  it('turns reply into an edit of the deferred response, dropping flags', async () => {
    const { interaction, editReply } = fake();
    expect(interaction.deferred).toBe(true);
    await interaction.reply({ content: 'hi', flags: 64 });
    expect(editReply).toHaveBeenCalledWith({ content: 'hi' });
    await interaction.reply('plain');
    expect(editReply).toHaveBeenLastCalledWith({ content: 'plain' });
  });

  it('still hands back the message when the caller asked for the response', async () => {
    const { interaction } = fake();
    const response = (await interaction.reply({
      embeds: [],
      withResponse: true,
    })) as {
      resource: { message: { id: string } };
    };
    expect(response.resource.message.id).toBe('message-1');
  });

  it('makes further defers no-ops and routes update through the edit too', async () => {
    const { interaction, editReply } = fake();
    await interaction.deferReply();
    await interaction.deferUpdate();
    expect(editReply).not.toHaveBeenCalled();
    await interaction.update({ components: [] });
    expect(editReply).toHaveBeenCalledWith({ components: [] });
  });
});

describe('wake function', () => {
  it('verifies Discord signatures and picks the right holding response', async () => {
    // The Lambda is plain JavaScript outside the TypeScript project.
    const modulePath = '../deploy/aws/wake/logic.mjs';
    const internals = (await import(/* @vite-ignore */ modulePath)) as {
      [key: string]: unknown;
    } & {
      signatureIsValid(
        key: string,
        signature: string,
        timestamp: string,
        body: string,
      ): boolean;
      holdingResponse(interaction: unknown): unknown;
    };

    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const keyHex = publicKey
      .export({ format: 'der', type: 'spki' })
      .subarray(-32)
      .toString('hex');
    const body = '{"type":1}';
    const signature = sign(
      null,
      Buffer.from(`1700000000${body}`),
      privateKey,
    ).toString('hex');

    expect(
      internals.signatureIsValid(keyHex, signature, '1700000000', body),
    ).toBe(true);
    expect(
      internals.signatureIsValid(keyHex, signature, '1700000001', body),
    ).toBe(false);
    expect(internals.signatureIsValid(keyHex, 'zz', '1700000000', body)).toBe(
      false,
    );

    expect(
      internals.holdingResponse({ type: 2, data: { name: 'start' } }),
    ).toEqual({
      type: 5,
      data: {},
    });
    expect(
      internals.holdingResponse({ type: 2, data: { name: 'help' } }),
    ).toEqual({
      type: 5,
      data: { flags: 64 },
    });
    expect(
      internals.holdingResponse({
        type: 2,
        data: { name: 'sounds', options: [{ name: 'list' }] },
      }),
    ).toEqual({ type: 5, data: { flags: 64 } });
    expect(internals.holdingResponse({ type: 3 })).toEqual({ type: 6 });
    expect(internals.holdingResponse({ type: 4 })).toEqual({
      type: 8,
      data: { choices: [] },
    });
  });
});
