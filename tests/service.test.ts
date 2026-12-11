import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  Change,
  ControlError,
  SoundscapeService,
} from '../src/core/soundscape-service';
import { PermissionError } from '../src/domain/permissions';
import { LibraryError } from '../src/library/sound-library';
import {
  admin,
  createHarness,
  dj,
  GUILD,
  Harness,
  member,
  wait,
} from './helpers/harness';

const FAST_PACE = [
  { t: 0.3, d: 1 },
  { t: 0.4, d: 1 },
];

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(() => {
  h.cleanup();
});

describe('first contact with a server', () => {
  it('starts on the Classic scene: every one-shot on, every bed off', () => {
    const sounds = h.service.listSounds(GUILD);
    expect(sounds.length).toBeGreaterThan(15);
    for (const sound of sounds) {
      expect(sound.mix.enabled).toBe(sound.kind === 'oneshot');
    }

    const settings = h.service.getSettingsView(GUILD);
    expect(settings).toMatchObject({
      sceneId: 'classic',
      sceneDirty: false,
      controlMode: 'everyone',
      uploadMode: 'admins',
    });
  });
});

describe('transport', () => {
  it('joins and starts in one call', async () => {
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    const session = h.service.getSessionSnapshot(GUILD);
    expect(session).toMatchObject({
      connected: true,
      playing: true,
      channelId: 'vc-lounge',
      channelName: 'Lounge',
      listeners: 3,
    });
    expect(session.nextAt).toBeGreaterThan(Date.now());
  });

  it('needs to know where to play', async () => {
    await expect(h.service.play(GUILD, dj)).rejects.toThrow(
      /Join a voice channel/,
    );
  });

  it('refuses channels it cannot speak in', async () => {
    await expect(
      h.service.play(GUILD, dj, { channelId: 'vc-staff' }),
    ).rejects.toThrow(/cannot join Staff Only/);
  });

  it('does not let viewers control anything', async () => {
    await expect(
      h.service.play(GUILD, member, { channelId: 'vc-lounge' }),
    ).rejects.toThrow(PermissionError);
    expect(() => h.service.setVolume(GUILD, member, 1)).toThrow(
      PermissionError,
    );
    expect(() => h.service.applyScene(GUILD, member, 'haunted')).toThrow(
      PermissionError,
    );
  });

  it('stays with its listeners when someone elsewhere presses play', async () => {
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    await h.service.play(GUILD, dj, { channelId: 'vc-games' });
    expect(h.service.getSessionSnapshot(GUILD).channelId).toBe('vc-lounge');
  });

  it('moves when told to explicitly', async () => {
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    await h.service.connect(GUILD, dj, 'vc-games');
    expect(h.service.getSessionSnapshot(GUILD).channelId).toBe('vc-games');
  });

  it('pauses and leaves', async () => {
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    h.service.pause(GUILD, dj);
    expect(h.service.getSessionSnapshot(GUILD)).toMatchObject({
      connected: true,
      playing: false,
      nextAt: null,
    });

    h.service.leave(GUILD, dj);
    expect(h.service.getSessionSnapshot(GUILD).connected).toBe(false);
    expect(() => h.service.pause(GUILD, dj)).toThrow(ControlError);
  });

  it('opens one session when two people press play at once', async () => {
    await Promise.all([
      h.service.play(GUILD, dj, { channelId: 'vc-lounge' }),
      h.service.play(GUILD, admin, { channelId: 'vc-lounge' }),
    ]);
    expect(h.store.listVoiceSessions()).toHaveLength(1);
  });

  it('will not start with everything switched off', async () => {
    for (const sound of h.service.listSounds(GUILD)) {
      h.service.tuneSound(GUILD, dj, sound.key, { enabled: false });
    }
    await expect(
      h.service.play(GUILD, dj, { channelId: 'vc-lounge' }),
    ).rejects.toThrow(/switched off/);
  });
});

describe('the timeline', () => {
  it('plays enabled one-shots at the pace it was given, never beds', async () => {
    h.service.setPace(GUILD, dj, { points: FAST_PACE });
    h.service.tuneSound(GUILD, dj, 'b:rain', { enabled: true });
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    await wait(1500);

    const { recent } = h.service.getSessionSnapshot(GUILD);
    expect(recent.length).toBeGreaterThanOrEqual(2);
    expect(recent.every((event) => event.source === 'timeline')).toBe(true);
    expect(recent.some((event) => event.key === 'b:rain')).toBe(false);
    expect(recent[0].key).not.toBe(recent[1].key);

    const plays = h.service
      .listSounds(GUILD)
      .reduce((sum, sound) => sum + sound.plays, 0);
    expect(plays).toBe(recent.length);
  });

  it('only ever picks sounds that are switched on', async () => {
    for (const sound of h.service.listSounds(GUILD)) {
      h.service.tuneSound(GUILD, dj, sound.key, {
        enabled: sound.key === 'b:gong',
      });
    }
    h.service.setPace(GUILD, dj, { points: FAST_PACE });
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    await wait(1100);

    const { recent } = h.service.getSessionSnapshot(GUILD);
    expect(recent.length).toBeGreaterThan(0);
    expect(recent.every((event) => event.key === 'b:gong')).toBe(true);
  });

  it('stops scheduling when paused', async () => {
    h.service.setPace(GUILD, dj, { points: FAST_PACE });
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    h.service.pause(GUILD, dj);
    const before = h.service.getSessionSnapshot(GUILD).recent.length;
    await wait(900);
    expect(h.service.getSessionSnapshot(GUILD).recent.length).toBe(before);
  });
});

describe('beds', () => {
  it('start with playback, follow the mix, and stop on pause', async () => {
    await h.service.play(GUILD, dj, {
      channelId: 'vc-lounge',
      sceneId: 'rainy-night',
    });
    const rainPath = h.service.getSoundFile(GUILD, 'b:rain')?.path;
    expect(h.decoder.started).toEqual([rainPath]);

    h.service.tuneSound(GUILD, dj, 'b:wind', { enabled: true });
    expect(h.decoder.started).toHaveLength(2);

    h.service.tuneSound(GUILD, dj, 'b:rain', { enabled: false });
    h.service.pause(GUILD, dj);
    await wait(1600);
    expect(h.decoder.live).toBe(0);
  });
});

describe('firing sounds', () => {
  it('plays over the top and records who did it', async () => {
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    const event = await h.service.fire(GUILD, dj, 'b:knock');
    expect(event).toMatchObject({
      key: 'b:knock',
      source: 'manual',
      by: 'Dee',
    });
    expect(h.service.getSessionSnapshot(GUILD).nowPlaying).toHaveLength(1);
  });

  it('joins the caller’s channel when the bot is not connected', async () => {
    await h.service.fire(GUILD, dj, 'b:knock', 'vc-lounge');
    expect(h.service.getSessionSnapshot(GUILD)).toMatchObject({
      connected: true,
      playing: false,
    });
  });

  it('explains what to do when there is nowhere to play', async () => {
    await expect(h.service.fire(GUILD, dj, 'b:knock')).rejects.toThrow(
      /not in a voice channel/,
    );
  });

  it('refuses beds and rapid-fire spam', async () => {
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    await expect(h.service.fire(GUILD, dj, 'b:rain')).rejects.toThrow(
      /background bed/,
    );
    await h.service.fire(GUILD, dj, 'b:knock');
    await expect(h.service.fire(GUILD, dj, 'b:bell')).rejects.toThrow(
      /One sound at a time/,
    );
  });
});

describe('scenes', () => {
  it('swap the whole mix, pace and volume at once', () => {
    h.service.applyScene(GUILD, dj, 'focus');
    const on = h.service
      .listSounds(GUILD)
      .filter((sound) => sound.mix.enabled)
      .map((sound) => sound.key)
      .sort();
    expect(on).toEqual(['b:chime', 'b:rain', 'b:room-tone']);
    expect(h.service.getSettingsView(GUILD)).toMatchObject({
      sceneId: 'focus',
      sceneDirty: false,
      volume: 0.35,
    });
    expect(h.service.getPaceView(GUILD).preset).toBe('sparse');
  });

  it('are marked edited once the mix is touched, but not by volume alone', () => {
    h.service.applyScene(GUILD, dj, 'focus');
    h.service.setVolume(GUILD, dj, 0.8);
    expect(h.service.getSettingsView(GUILD).sceneDirty).toBe(false);
    h.service.tuneSound(GUILD, dj, 'b:chime', { volume: 1.5 });
    expect(h.service.getSettingsView(GUILD).sceneDirty).toBe(true);
  });

  it('can be saved, reapplied, overwritten and deleted', () => {
    h.service.applyScene(GUILD, dj, 'focus');
    h.service.tuneSound(GUILD, dj, 'b:gong', { enabled: true, weight: 4 });
    const saved = h.service.saveScene(GUILD, dj, '  Game   Night ');
    expect(saved).toMatchObject({
      id: 'c-game-night',
      name: 'Game Night',
      builtIn: false,
    });
    expect(saved.mix['b:gong']).toEqual({ volume: 1, weight: 4 });

    h.service.applyScene(GUILD, dj, 'classic');
    h.service.applyScene(GUILD, dj, 'c-game-night');
    const gong = h.service
      .listSounds(GUILD)
      .find((sound) => sound.key === 'b:gong');
    expect(gong?.mix).toEqual({ enabled: true, volume: 1, weight: 4 });

    h.service.saveScene(GUILD, dj, 'game night');
    expect(
      h.service.listScenes(GUILD).filter((scene) => !scene.builtIn),
    ).toHaveLength(1);

    h.service.deleteScene(GUILD, dj, 'c-game-night');
    expect(h.service.getSettingsView(GUILD).sceneId).toBeNull();
    expect(() => h.service.deleteScene(GUILD, dj, 'classic')).toThrow(
      /Built-in/,
    );
    expect(() => h.service.saveScene(GUILD, dj, 'Classic')).toThrow(
      /built-in scene/,
    );
  });

  it('are isolated per server', () => {
    h.service.saveScene(GUILD, dj, 'Mine');
    expect(
      h.service
        .listScenes('other-guild')
        .some((scene) => scene.name === 'Mine'),
    ).toBe(false);
  });
});

describe('the library', () => {
  const upload = {
    name: 'air_horn.mp3',
    kind: 'oneshot' as const,
    data: Buffer.from('abc'),
  };

  it('is admin-only by default, and can be opened up', async () => {
    await expect(h.service.addSound(GUILD, dj, upload)).rejects.toThrow(
      /Only server admins/,
    );
    h.service.updateAccess(GUILD, admin, { uploadMode: 'controllers' });
    const sound = await h.service.addSound(GUILD, dj, upload);
    expect(sound).toMatchObject({
      name: 'air horn',
      category: 'uploads',
      builtIn: false,
    });
  });

  it('switches new uploads on, and de-duplicates names', async () => {
    const first = await h.service.addSound(GUILD, admin, upload);
    const second = await h.service.addSound(GUILD, admin, upload);
    expect(second.name).toBe('air horn 2');
    const view = h.service
      .listSounds(GUILD)
      .find((sound) => sound.key === first.key);
    expect(view?.mix.enabled).toBe(true);
  });

  it('keeps one server’s uploads out of another', async () => {
    await h.service.addSound(GUILD, admin, upload);
    expect(h.library.list('other-guild').some((sound) => !sound.builtIn)).toBe(
      false,
    );
  });

  it('enforces the per-server limits', async () => {
    h.cleanup();
    h = await createHarness({ maxSoundsPerGuild: 1, maxUploadBytes: 10 });
    await expect(
      h.service.addSound(GUILD, admin, { ...upload, data: Buffer.alloc(11) }),
    ).rejects.toThrow(/too big/);
    await h.service.addSound(GUILD, admin, upload);
    await expect(h.service.addSound(GUILD, admin, upload)).rejects.toThrow(
      LibraryError,
    );
  });

  it('renames and removes uploads, but never built-ins', async () => {
    const sound = await h.service.addSound(GUILD, admin, upload);
    expect(
      h.service.editSound(GUILD, admin, sound.key, { name: 'Honk!' }).name,
    ).toBe('Honk!');
    await h.service.removeSound(GUILD, admin, sound.key);
    expect(h.service.getSoundFile(GUILD, sound.key)).toBeUndefined();
    await expect(h.service.removeSound(GUILD, admin, 'b:rain')).rejects.toThrow(
      /Built-in/,
    );
  });
});

describe('access settings', () => {
  it('can only be changed by admins', () => {
    expect(() =>
      h.service.updateAccess(GUILD, dj, { stayWhenEmpty: true }),
    ).toThrow(PermissionError);
  });

  it('will not lock control to a role that was never chosen', () => {
    expect(() =>
      h.service.updateAccess(GUILD, admin, { controlMode: 'dj' }),
    ).toThrow(/Choose a DJ role/);
    expect(() =>
      h.service.updateAccess(GUILD, admin, { djRoleId: 'nope' }),
    ).toThrow(/does not exist/);
    const view = h.service.updateAccess(GUILD, admin, {
      djRoleId: 'role-dj',
      controlMode: 'dj',
    });
    expect(view).toMatchObject({ controlMode: 'dj', djRoleId: 'role-dj' });
  });

  it('resolves actors through the directory', async () => {
    h.service.updateAccess(GUILD, admin, {
      djRoleId: 'role-mods',
      controlMode: 'dj',
    });
    h.directory.access = { ...h.directory.access, isAdmin: false, roleIds: [] };
    expect((await h.service.resolveActor(GUILD, 'u1'))?.level).toBe('member');
    h.directory.access = { ...h.directory.access, roleIds: ['role-mods'] };
    expect((await h.service.resolveActor(GUILD, 'u1'))?.level).toBe(
      'controller',
    );
  });
});

describe('unattended behaviour', () => {
  it('leaves an empty channel after the timeout, and says why', async () => {
    h.cleanup();
    h = await createHarness({ aloneTimeoutMinutes: 0.005 });
    await h.service.play(GUILD, dj, { channelId: 'vc-games' });
    await wait(500);
    const session = h.service.getSessionSnapshot(GUILD);
    expect(session.connected).toBe(false);
    expect(session.notice).toMatch(
      /left Game Night because nobody was listening/,
    );
  });

  it('stays in an empty channel when told to', async () => {
    h.cleanup();
    h = await createHarness({ aloneTimeoutMinutes: 0.005 });
    h.service.updateAccess(GUILD, admin, { stayWhenEmpty: true });
    await h.service.play(GUILD, dj, { channelId: 'vc-games' });
    await wait(500);
    expect(h.service.getSessionSnapshot(GUILD).connected).toBe(true);
  });

  it('picks up where it left off after a restart', async () => {
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    h.service.shutdown();
    expect(h.store.listVoiceSessions()).toEqual([
      { guildId: GUILD, channelId: 'vc-lounge', playing: true },
    ]);

    // A new process: same database, fresh service.
    const reborn = new SoundscapeService(
      h.store,
      h.library,
      h.directory,
      h.voice,
      h.decoder,
      h.limits,
    );
    await reborn.resumeSessions();
    expect(reborn.getSessionSnapshot(GUILD)).toMatchObject({
      connected: true,
      playing: true,
      channelId: 'vc-lounge',
    });
    reborn.shutdown();
  });

  it('does not rejoin a channel nobody is in', async () => {
    await h.service.play(GUILD, dj, { channelId: 'vc-games' });
    h.service.shutdown();
    const reborn = new SoundscapeService(
      h.store,
      h.library,
      h.directory,
      h.voice,
      h.decoder,
      h.limits,
    );
    await reborn.resumeSessions();
    expect(reborn.hasSession(GUILD)).toBe(false);
    expect(h.store.listVoiceSessions()).toEqual([]);
  });
});

describe('change events', () => {
  it('announce what changed so every surface can follow along', async () => {
    const seen: Change['scope'][] = [];
    h.service.on('change', (_guildId, change) => seen.push(change.scope));

    h.service.setVolume(GUILD, dj, 0.7);
    h.service.tuneSound(GUILD, dj, 'b:rain', { enabled: true });
    h.service.applyScene(GUILD, dj, 'haunted');
    await h.service.play(GUILD, dj, { channelId: 'vc-lounge' });
    await h.service.fire(GUILD, dj, 'b:knock');

    expect(seen).toContain('settings');
    expect(seen).toContain('sound');
    expect(seen).toContain('sounds');
    expect(seen).toContain('session');
    expect(seen).toContain('played');
  });
});
