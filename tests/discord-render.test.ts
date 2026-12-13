import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/discord/commands';
import {
  renderAccessSettings,
  renderPanel,
  renderSoundboard,
  renderSoundList,
} from '../src/discord/render';
import { createHarness, dj, GUILD, Harness } from './helpers/harness';

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(() => {
  h.cleanup();
});

const json = (value: { toJSON(): unknown }): string =>
  JSON.stringify(value.toJSON());

describe('slash commands', () => {
  it('have unique names and valid payloads Discord will accept', () => {
    const names = COMMANDS.map((command) => command.data.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining(['soundscape', 'start', 'pause', 'leave']),
    );
    for (const command of COMMANDS) {
      const payload = command.data.toJSON();
      expect(payload.description.length).toBeLessThanOrEqual(100);
      expect(payload.contexts).toEqual([0]);
    }
  });
});

describe('the control panel', () => {
  it('invites people to press play when idle', () => {
    const panel = renderPanel(h.service, GUILD, 'https://s.test');
    expect(json(panel.embeds[0])).toContain('press **Play**');
    expect(panel.components).toHaveLength(4);
    expect(json(panel.components[0])).toContain('"label":"Play"');
    expect(json(panel.components[3])).toContain('https://s.test/g/demo');
  });

  it('reflects a live session', async () => {
    await h.service.play(GUILD, dj, {
      channelId: 'vc-lounge',
      sceneId: 'haunted',
    });
    const panel = renderPanel(h.service, GUILD, 'https://s.test');
    const embed = json(panel.embeds[0]);
    expect(embed).toContain('**Playing** in <#vc-lounge>');
    expect(embed).toContain('Haunted');
    expect(json(panel.components[0])).toContain('"label":"Pause"');
  });

  it('stays within Discord’s component limits', () => {
    for (const row of renderPanel(h.service, GUILD, 'https://s.test')
      .components) {
      expect(row.components.length).toBeLessThanOrEqual(5);
    }
  });
});

describe('the soundboard', () => {
  it('shows one-shots only, twenty to a page, with paging', () => {
    const sounds = h.service.listSounds(GUILD);
    const extra = Array.from({ length: 30 }, (_, index) => ({
      ...sounds.find((sound) => sound.kind === 'oneshot')!,
      key: `g:x${index}`,
      name: `Extra ${index}`,
      builtIn: false,
    }));
    const board = renderSoundboard([...sounds, ...extra], 0);
    expect(board.components).toHaveLength(5);
    const buttons = board.components
      .slice(0, 4)
      .flatMap((row) => row.components);
    expect(buttons).toHaveLength(20);
    expect(
      JSON.stringify(board.components.map((row) => row.toJSON())),
    ).not.toContain('Rain');
    // Uploads lead.
    expect(json(buttons[0])).toContain('Extra');
  });

  it('explains itself when empty', () => {
    expect(json(renderSoundboard([], 0).embeds[0])).toContain('/sounds add');
  });
});

describe('other messages', () => {
  it('lists sounds with their state', () => {
    const embed = json(renderSoundList(h.service.listSounds(GUILD), null));
    expect(embed).toContain('Rain · bed');
    expect(embed).toContain('16 of 22 switched on');
  });

  it('describes access settings in sentences', () => {
    const message = renderAccessSettings(h.service.getSettingsView(GUILD), 5);
    expect(json(message.embeds[0])).toContain('Everyone can play, pause');
    expect(message.components).toHaveLength(4);
  });
});
