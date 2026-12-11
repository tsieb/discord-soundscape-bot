// The parts of the wake function that need no AWS: checked by the test suite.

import { createPublicKey, verify } from 'node:crypto';

const EPHEMERAL = 64;
// Commands whose replies are private. Everything else answers in the channel.
const PRIVATE_COMMANDS = new Set(['soundboard', 'settings', 'help']);

export const signatureIsValid = (
  publicKeyHex,
  signatureHex,
  timestamp,
  body,
) => {
  try {
    const key = createPublicKey({
      key: Buffer.concat([
        Buffer.from('302a300506032b6570032100', 'hex'),
        Buffer.from(publicKeyHex, 'hex'),
      ]),
      format: 'der',
      type: 'spki',
    });
    return verify(
      null,
      Buffer.from(timestamp + body),
      key,
      Buffer.from(signatureHex, 'hex'),
    );
  } catch {
    return false;
  }
};

/** What to tell Discord straight away when the bot cannot answer yet. */
export const holdingResponse = (interaction) => {
  if (interaction.type === 4) {
    // Autocomplete: no suggestions while the server is waking.
    return { type: 8, data: { choices: [] } };
  }

  if (interaction.type === 3) {
    // A button or menu: acknowledge, the panel is redrawn once we are up.
    return { type: 6 };
  }

  const name = interaction.data?.name;
  const sub = interaction.data?.options?.[0]?.name;
  const isPrivate =
    PRIVATE_COMMANDS.has(name) ||
    (name === 'sounds' && (sub === 'list' || sub === 'play'));
  return { type: 5, data: isPrivate ? { flags: EPHEMERAL } : {} };
};
