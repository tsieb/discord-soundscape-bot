import { EventEmitter } from 'node:events';
import { Decoder } from '../audio/decoder';
import { MediaError } from '../audio/media';
import { VoiceGateway, VoiceJoinError } from '../audio/voice';
import { Limits } from '../config';
import {
  compileCurve,
  DEFAULT_PACE_PRESET,
  describePace,
  getPacePreset,
  PACE_PRESETS,
  PacePreset,
  presetSetting,
  validateCurve,
} from '../domain/pace';
import {
  canControl,
  canManageSounds,
  MemberAccess,
  PermissionError,
  requireAdmin,
  requireControl,
  requireSoundManager,
  resolveAccessLevel,
} from '../domain/permissions';
import {
  BUILT_IN_SCENES,
  DEFAULT_SCENE_ID,
  getBuiltInScene,
} from '../library/built-in-scenes';
import {
  LibraryError,
  LibraryUsage,
  NewSound,
  SoundEdit,
  SoundLibrary,
} from '../library/sound-library';
import { GuildStore } from '../store/guild-store';
import {
  AccessLevel,
  Actor,
  ControlMode,
  CurvePoint,
  GuildSettings,
  PanelRef,
  PlayEvent,
  Scene,
  SessionSnapshot,
  Sound,
  SoundKind,
  SoundMix,
  UploadMode,
} from '../types';
import * as logger from '../util/logger';
import {
  DiscordDirectory,
  GuildInfo,
  RoleInfo,
  VoiceChannelInfo,
} from './directory';
import { GuildSession, PlaybackPlan, SessionEvent } from './guild-session';

/** Something the person asked for cannot be done, and we can say why. */
export class ControlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ControlError';
  }
}

/** True for errors whose message is written for the person who caused them. */
export const isUserError = (error: unknown): error is Error => {
  return (
    error instanceof ControlError ||
    error instanceof PermissionError ||
    error instanceof LibraryError ||
    error instanceof MediaError ||
    error instanceof VoiceJoinError
  );
};

export type Change =
  | { scope: 'session' }
  | { scope: 'settings' }
  | { scope: 'sounds' }
  | { scope: 'scenes' }
  | { scope: 'sound'; key: string }
  | { scope: 'played'; event: PlayEvent };

export interface SoundView {
  readonly key: string;
  readonly name: string;
  readonly category: string;
  readonly kind: SoundKind;
  readonly builtIn: boolean;
  readonly durationMs: number;
  readonly mix: SoundMix;
  readonly plays: number;
  readonly lastPlayedAt: number | null;
}

export interface SceneView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly emoji: string;
  readonly builtIn: boolean;
  readonly beds: number;
  readonly sounds: number;
}

export interface SettingsView {
  readonly volume: number;
  readonly controlMode: ControlMode;
  readonly djRoleId: string | null;
  readonly uploadMode: UploadMode;
  readonly stayWhenEmpty: boolean;
  readonly sceneId: string | null;
  readonly sceneDirty: boolean;
}

export interface PaceView {
  readonly preset: string;
  readonly points: CurvePoint[];
  readonly summary: string;
  readonly presets: readonly PacePreset[];
}

export interface GuildState {
  readonly guild: GuildInfo;
  readonly me: {
    readonly userId: string;
    readonly name: string;
    readonly level: AccessLevel;
    readonly canControl: boolean;
    readonly canManageSounds: boolean;
    readonly isAdmin: boolean;
    readonly voiceChannelId: string | null;
  };
  readonly session: SessionSnapshot;
  readonly settings: SettingsView;
  readonly pace: PaceView;
  readonly sounds: SoundView[];
  readonly scenes: SceneView[];
  readonly voiceChannels: VoiceChannelInfo[];
  readonly roles: RoleInfo[];
  readonly usage: LibraryUsage;
  readonly limits: Limits;
}

export interface AccessPatch {
  controlMode?: ControlMode;
  djRoleId?: string | null;
  uploadMode?: UploadMode;
  stayWhenEmpty?: boolean;
}

export interface PlayOptions {
  /** Channel to join if the bot is not already somewhere people are listening. */
  readonly channelId?: string | null;
  readonly sceneId?: string;
}

interface ServiceEvents {
  change: [guildId: string, change: Change];
}

const FIRE_COOLDOWN_MS = 200;
const MAX_SCENE_NAME_LENGTH = 32;

const defaultMix = (sound: Sound): SoundMix => {
  // Uploads are on the moment they arrive. Built-ins stay off until a scene or
  // a person switches them on, so new starter sounds never surprise anyone.
  return { enabled: !sound.builtIn, volume: 1, weight: 1 };
};

const clamp = (value: number, min: number, max: number): number => {
  return Math.min(max, Math.max(min, value));
};

const slugify = (value: string): string => {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
};

/**
 * The one control surface for a soundscape. Slash commands, panel buttons and
 * the web control room all call these methods, so every surface can do the
 * same things, with the same rules, and sees the same state.
 */
export class SoundscapeService extends EventEmitter<ServiceEvents> {
  private readonly sessions = new Map<string, GuildSession>();

  private readonly connecting = new Map<string, Promise<GuildSession>>();

  private readonly aloneTimers = new Map<string, NodeJS.Timeout>();

  private readonly notices = new Map<string, string>();

  private readonly lastFireAt = new Map<string, number>();

  private stopping = false;

  constructor(
    private readonly store: GuildStore,
    private readonly library: SoundLibrary,
    private readonly directory: DiscordDirectory,
    private readonly voice: VoiceGateway,
    private readonly decoder: Decoder,
    private readonly limits: Limits,
  ) {
    super();
  }

  // ---------------------------------------------------------------- reading

  public getSettings(guildId: string): GuildSettings {
    const found = this.store.findSettings(guildId);
    if (found !== null) {
      return found;
    }

    const scene = getBuiltInScene(DEFAULT_SCENE_ID) ?? BUILT_IN_SCENES[0];
    const settings: GuildSettings = {
      volume: scene.volume,
      pace: scene.pace,
      sceneId: scene.id,
      sceneDirty: false,
      controlMode: 'everyone',
      djRoleId: null,
      uploadMode: 'admins',
      stayWhenEmpty: false,
      panel: null,
    };
    this.store.saveSettings(guildId, settings);
    this.store.replaceMix(guildId, this.sceneMix(guildId, scene));
    return settings;
  }

  public actorFor(
    guildId: string,
    userId: string,
    access: MemberAccess,
  ): Actor {
    return {
      userId,
      name: access.displayName,
      level: resolveAccessLevel(access, this.getSettings(guildId)),
    };
  }

  public async resolveActor(
    guildId: string,
    userId: string,
  ): Promise<Actor | null> {
    const access = await this.directory.getMemberAccess(guildId, userId);
    return access === null ? null : this.actorFor(guildId, userId, access);
  }

  public get sessionCount(): number {
    return this.sessions.size;
  }

  public hasSession(guildId: string): boolean {
    return this.sessions.has(guildId);
  }

  public getSessionSnapshot(guildId: string): SessionSnapshot {
    const session = this.sessions.get(guildId);
    if (session === undefined) {
      return {
        connected: false,
        channelId: null,
        channelName: null,
        playing: false,
        connectedAt: null,
        nextAt: null,
        nowPlaying: [],
        recent: [],
        listeners: 0,
        notice: this.notices.get(guildId) ?? null,
      };
    }

    const channel = this.directory.getVoiceChannel(guildId, session.channelId);
    return {
      connected: true,
      channelId: session.channelId,
      channelName: channel?.name ?? null,
      playing: session.playing,
      connectedAt: session.connectedAt,
      nextAt: session.nextAt,
      nowPlaying: [...session.nowPlaying.values()],
      recent: session.recent,
      listeners: channel?.listeners ?? 0,
      notice: null,
    };
  }

  public listSounds(guildId: string): SoundView[] {
    this.getSettings(guildId);
    const mix = this.store.getMix(guildId);
    const stats = this.store.getStats(guildId);
    return this.library.list(guildId).map((sound) => {
      const stat = stats.get(sound.key);
      return {
        key: sound.key,
        name: sound.name,
        category: sound.category,
        kind: sound.kind,
        builtIn: sound.builtIn,
        durationMs: sound.durationMs,
        mix: mix.get(sound.key) ?? defaultMix(sound),
        plays: stat?.plays ?? 0,
        lastPlayedAt: stat?.lastPlayedAt ?? null,
      };
    });
  }

  public getSoundFile(guildId: string, key: string): Sound | undefined {
    return this.library.get(guildId, key);
  }

  public findSound(guildId: string, keyOrName: string): Sound | undefined {
    return this.library.find(guildId, keyOrName);
  }

  public listScenes(guildId: string): Scene[] {
    return [...BUILT_IN_SCENES, ...this.store.listScenes(guildId)];
  }

  public listSceneViews(guildId: string): SceneView[] {
    const kinds = new Map(
      this.library.list(guildId).map((sound) => [sound.key, sound.kind]),
    );
    return this.listScenes(guildId).map((scene) => {
      const keys = Object.keys(scene.mix).filter((key) => kinds.has(key));
      const beds = keys.filter((key) => kinds.get(key) === 'loop').length;
      return {
        id: scene.id,
        name: scene.name,
        description: scene.description,
        emoji: scene.emoji,
        builtIn: scene.builtIn,
        beds,
        sounds: keys.length - beds,
      };
    });
  }

  public getSettingsView(guildId: string): SettingsView {
    const settings = this.getSettings(guildId);
    return {
      volume: settings.volume,
      controlMode: settings.controlMode,
      djRoleId: settings.djRoleId,
      uploadMode: settings.uploadMode,
      stayWhenEmpty: settings.stayWhenEmpty,
      sceneId: settings.sceneId,
      sceneDirty: settings.sceneDirty,
    };
  }

  public getPaceView(guildId: string): PaceView {
    const { pace } = this.getSettings(guildId);
    return {
      preset: pace.preset,
      points: pace.points,
      summary: describePace(pace),
      presets: PACE_PRESETS,
    };
  }

  public getState(
    guildId: string,
    actor: Actor,
    voiceChannelId: string | null = null,
  ): GuildState {
    const guild = this.directory.getGuild(guildId);
    if (guild === null) {
      throw new ControlError('Soundscape is not in that server.');
    }

    const settings = this.getSettings(guildId);
    return {
      guild,
      me: {
        userId: actor.userId,
        name: actor.name,
        level: actor.level,
        canControl: canControl(actor.level),
        canManageSounds: canManageSounds(actor.level, settings),
        isAdmin: actor.level === 'admin',
        voiceChannelId,
      },
      session: this.getSessionSnapshot(guildId),
      settings: this.getSettingsView(guildId),
      pace: this.getPaceView(guildId),
      sounds: this.listSounds(guildId),
      scenes: this.listSceneViews(guildId),
      voiceChannels: this.directory.listVoiceChannels(guildId),
      roles: actor.level === 'admin' ? this.directory.listRoles(guildId) : [],
      usage: this.library.usage(guildId),
      limits: this.limits,
    };
  }

  // --------------------------------------------------------------- transport

  /**
   * Start the soundscape, joining a voice channel first if needed. This is the
   * whole "get it going" flow in one call.
   */
  public async play(
    guildId: string,
    actor: Actor,
    options: PlayOptions = {},
  ): Promise<void> {
    requireControl(actor);

    if (options.sceneId !== undefined) {
      this.applySceneToSettings(guildId, options.sceneId);
    }

    let session = this.sessions.get(guildId);
    const hint = options.channelId ?? null;
    if (session === undefined) {
      if (hint === null) {
        throw new ControlError('Join a voice channel first, then try again.');
      }

      session = await this.connectTo(guildId, hint);
    } else if (hint !== null && hint !== session.channelId) {
      // Follow the person who asked, unless that would pull the bot away from
      // people who are already listening somewhere else.
      const current = this.directory.getVoiceChannel(
        guildId,
        session.channelId,
      );
      if ((current?.listeners ?? 0) === 0) {
        session = await this.connectTo(guildId, hint);
      }
    }

    if (!session.start()) {
      throw new ControlError(
        'Every sound is switched off. Pick a scene, or switch some sounds on.',
      );
    }

    this.persistSession(guildId);
    this.emitChange(guildId, { scope: 'session' });
    logger.info(`Playback started in guild ${guildId} by ${actor.userId}.`);
  }

  /** Join (or move to) a specific voice channel without starting playback. */
  public async connect(
    guildId: string,
    actor: Actor,
    channelId: string,
  ): Promise<void> {
    requireControl(actor);
    await this.connectTo(guildId, channelId);
    this.emitChange(guildId, { scope: 'session' });
  }

  public pause(guildId: string, actor: Actor): void {
    requireControl(actor);
    const session = this.requireSession(guildId);
    session.pause();
    this.persistSession(guildId);
    logger.info(`Playback paused in guild ${guildId} by ${actor.userId}.`);
  }

  public leave(guildId: string, actor: Actor): void {
    requireControl(actor);
    this.requireSession(guildId);
    this.endSession(guildId, null);
    logger.info(
      `Left voice in guild ${guildId} at the request of ${actor.userId}.`,
    );
  }

  /** Play one sound immediately, on top of whatever is already sounding. */
  public async fire(
    guildId: string,
    actor: Actor,
    key: string,
    channelId: string | null = null,
  ): Promise<PlayEvent> {
    requireControl(actor);

    const sound = this.library.get(guildId, key);
    if (sound === undefined) {
      throw new ControlError('That sound is not in this server’s library.');
    }

    if (sound.kind === 'loop') {
      throw new ControlError(
        `${sound.name} is a background bed. Switch it on in the mix instead of firing it.`,
      );
    }

    const now = Date.now();
    if (now - (this.lastFireAt.get(guildId) ?? 0) < FIRE_COOLDOWN_MS) {
      throw new ControlError(
        'Sounds can only be played one at a time. Try again in a moment.',
      );
    }
    this.lastFireAt.set(guildId, now);

    let session = this.sessions.get(guildId);
    if (session === undefined) {
      if (channelId === null) {
        throw new ControlError(
          'The bot is not in a voice channel. Join one and use /start first.',
        );
      }

      session = await this.connectTo(guildId, channelId);
    }

    const mix = this.store.getMix(guildId).get(key) ?? defaultMix(sound);
    const event = session.fire(sound, mix.volume, actor.name);
    if (event === null) {
      throw new ControlError(
        'Too many sounds are playing at once. Try again in a moment.',
      );
    }

    return event;
  }

  // ------------------------------------------------------------------- mix

  public setVolume(guildId: string, actor: Actor, volume: number): number {
    requireControl(actor);
    if (!Number.isFinite(volume)) {
      throw new ControlError('Volume must be a number between 0 and 100%.');
    }

    const settings = this.getSettings(guildId);
    settings.volume = Math.round(clamp(volume, 0, 1) * 100) / 100;
    this.store.saveSettings(guildId, settings);
    this.afterMixChange(guildId, { scope: 'settings' });
    return settings.volume;
  }

  public setPace(
    guildId: string,
    actor: Actor,
    input: { preset: string } | { points: CurvePoint[] },
  ): void {
    requireControl(actor);
    const settings = this.getSettings(guildId);

    if ('preset' in input) {
      if (getPacePreset(input.preset) === undefined) {
        throw new ControlError(`There is no pace called "${input.preset}".`);
      }

      settings.pace = presetSetting(input.preset);
    } else {
      const points = input.points.map((point) => ({
        t: Math.round(point.t * 10) / 10,
        d: Math.round(point.d * 1000) / 1000,
      }));
      const validation = validateCurve(points);
      if (!validation.ok) {
        throw new ControlError(validation.error);
      }

      settings.pace = { preset: 'custom', points };
    }

    settings.sceneDirty = true;
    this.store.saveSettings(guildId, settings);
    this.afterMixChange(guildId, { scope: 'settings' });
  }

  public tuneSound(
    guildId: string,
    actor: Actor,
    key: string,
    patch: Partial<SoundMix>,
  ): SoundMix {
    requireControl(actor);
    const sound = this.library.get(guildId, key);
    if (sound === undefined) {
      throw new ControlError('That sound is not in this server’s library.');
    }

    const settings = this.getSettings(guildId);
    const current = this.store.getMix(guildId).get(key) ?? defaultMix(sound);
    const next: SoundMix = {
      enabled:
        typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      volume: Number.isFinite(patch.volume)
        ? Math.round(clamp(patch.volume as number, 0, 2) * 100) / 100
        : current.volume,
      weight: Number.isFinite(patch.weight)
        ? Math.round(clamp(patch.weight as number, 0.1, 10) * 10) / 10
        : current.weight,
    };

    this.store.setMix(guildId, key, next);
    if (!settings.sceneDirty) {
      settings.sceneDirty = true;
      this.store.saveSettings(guildId, settings);
      this.emitChange(guildId, { scope: 'settings' });
    }

    this.afterMixChange(guildId, { scope: 'sound', key });
    return next;
  }

  // ----------------------------------------------------------------- scenes

  public applyScene(guildId: string, actor: Actor, sceneId: string): Scene {
    requireControl(actor);
    const scene = this.applySceneToSettings(guildId, sceneId);
    this.afterMixChange(guildId, { scope: 'sounds' });
    this.emitChange(guildId, { scope: 'settings' });
    return scene;
  }

  /** Save the current mix, pace and volume as a named scene. */
  public saveScene(guildId: string, actor: Actor, rawName: string): Scene {
    requireControl(actor);
    const name = rawName
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_SCENE_NAME_LENGTH);
    const slug = slugify(name);
    if (slug === '') {
      throw new ControlError(
        'Give the scene a name with at least one letter or number.',
      );
    }

    if (getBuiltInScene(slug) !== undefined) {
      throw new ControlError(
        `"${name}" is the name of a built-in scene. Pick a different name.`,
      );
    }

    const id = `c-${slug}`;
    const existing = this.store.listScenes(guildId);
    if (
      existing.length >= this.limits.maxScenesPerGuild &&
      !existing.some((scene) => scene.id === id)
    ) {
      throw new ControlError(
        `This server already has ${this.limits.maxScenesPerGuild} saved scenes. Delete one first.`,
      );
    }

    const settings = this.getSettings(guildId);
    const mix: Scene['mix'] = {};
    for (const sound of this.listSounds(guildId)) {
      if (sound.mix.enabled) {
        mix[sound.key] = { volume: sound.mix.volume, weight: sound.mix.weight };
      }
    }

    const scene: Scene = {
      id,
      name,
      description: `Saved by ${actor.name}`,
      emoji: '🎚️',
      builtIn: false,
      volume: settings.volume,
      pace: settings.pace,
      mix,
    };
    this.store.saveScene(guildId, scene);
    settings.sceneId = id;
    settings.sceneDirty = false;
    this.store.saveSettings(guildId, settings);
    this.emitChange(guildId, { scope: 'scenes' });
    this.emitChange(guildId, { scope: 'settings' });
    return scene;
  }

  public deleteScene(guildId: string, actor: Actor, sceneId: string): Scene {
    requireControl(actor);
    const scene = this.store
      .listScenes(guildId)
      .find((entry) => entry.id === sceneId);
    if (scene === undefined) {
      throw new ControlError(
        getBuiltInScene(sceneId) !== undefined
          ? 'Built-in scenes cannot be deleted.'
          : 'That scene does not exist any more.',
      );
    }

    this.store.deleteScene(guildId, sceneId);
    const settings = this.getSettings(guildId);
    if (settings.sceneId === sceneId) {
      settings.sceneId = null;
      settings.sceneDirty = false;
      this.store.saveSettings(guildId, settings);
      this.emitChange(guildId, { scope: 'settings' });
    }

    this.emitChange(guildId, { scope: 'scenes' });
    return scene;
  }

  // ---------------------------------------------------------------- library

  public async addSound(
    guildId: string,
    actor: Actor,
    input: Omit<NewSound, 'addedBy'>,
  ): Promise<Sound> {
    const settings = this.getSettings(guildId);
    requireSoundManager(actor, settings);
    const sound = await this.library.add(guildId, {
      ...input,
      addedBy: actor.userId,
    });
    this.afterMixChange(guildId, { scope: 'sounds' });
    return sound;
  }

  public editSound(
    guildId: string,
    actor: Actor,
    key: string,
    edit: SoundEdit,
  ): Sound {
    requireSoundManager(actor, this.getSettings(guildId));
    const sound = this.library.edit(guildId, key, edit);
    this.afterMixChange(guildId, { scope: 'sounds' });
    return sound;
  }

  public async removeSound(
    guildId: string,
    actor: Actor,
    key: string,
  ): Promise<Sound> {
    requireSoundManager(actor, this.getSettings(guildId));
    const sound = await this.library.remove(guildId, key);
    this.afterMixChange(guildId, { scope: 'sounds' });
    return sound;
  }

  // ----------------------------------------------------------------- access

  public updateAccess(
    guildId: string,
    actor: Actor,
    patch: AccessPatch,
  ): SettingsView {
    requireAdmin(actor);
    const settings = this.getSettings(guildId);

    if (patch.djRoleId !== undefined) {
      if (
        patch.djRoleId !== null &&
        !this.directory
          .listRoles(guildId)
          .some((role) => role.id === patch.djRoleId)
      ) {
        throw new ControlError('That role does not exist on this server.');
      }

      settings.djRoleId = patch.djRoleId;
    }

    if (patch.controlMode !== undefined) {
      if (patch.controlMode !== 'everyone' && patch.controlMode !== 'dj') {
        throw new ControlError(
          'Control must be open to everyone or limited to a DJ role.',
        );
      }

      settings.controlMode = patch.controlMode;
    }

    if (settings.controlMode === 'dj' && settings.djRoleId === null) {
      throw new ControlError('Choose a DJ role before limiting control to it.');
    }

    if (patch.uploadMode !== undefined) {
      if (patch.uploadMode !== 'admins' && patch.uploadMode !== 'controllers') {
        throw new ControlError(
          'Uploads must be open to admins or to everyone who can control.',
        );
      }

      settings.uploadMode = patch.uploadMode;
    }

    if (patch.stayWhenEmpty !== undefined) {
      settings.stayWhenEmpty = patch.stayWhenEmpty === true;
    }

    this.store.saveSettings(guildId, settings);
    this.evaluateAlone(guildId);
    this.emitChange(guildId, { scope: 'settings' });
    return this.getSettingsView(guildId);
  }

  public getPanel(guildId: string): PanelRef | null {
    return this.getSettings(guildId).panel;
  }

  public setPanel(guildId: string, panel: PanelRef | null): void {
    const settings = this.getSettings(guildId);
    settings.panel = panel;
    this.store.saveSettings(guildId, settings);
  }

  // -------------------------------------------------------------- lifecycle

  /** Call whenever anyone's voice state changes in a server. */
  public handleVoiceActivity(guildId: string): void {
    const session = this.sessions.get(guildId);
    if (session === undefined) {
      return;
    }

    this.persistSession(guildId);
    this.evaluateAlone(guildId);
    this.emitChange(guildId, { scope: 'session' });
  }

  /** Call when the bot is removed from a server. */
  public forgetGuild(guildId: string): void {
    if (this.sessions.has(guildId)) {
      this.endSession(guildId, null);
    }
  }

  /** Rejoin the channels the bot was playing in before the last restart. */
  public async resumeSessions(): Promise<void> {
    for (const saved of this.store.listVoiceSessions()) {
      const channel = this.directory.getVoiceChannel(
        saved.guildId,
        saved.channelId,
      );
      const settings = this.directory.hasGuild(saved.guildId)
        ? this.getSettings(saved.guildId)
        : null;
      const worthIt =
        channel !== null &&
        channel.joinable &&
        settings !== null &&
        (channel.listeners > 0 || settings.stayWhenEmpty);

      if (!worthIt) {
        this.store.deleteVoiceSession(saved.guildId);
        continue;
      }

      try {
        const session = await this.connectTo(saved.guildId, saved.channelId);
        if (saved.playing) {
          session.start();
        }

        this.persistSession(saved.guildId);
        this.emitChange(saved.guildId, { scope: 'session' });
        logger.info(`Resumed session in guild ${saved.guildId}.`);
      } catch (error: unknown) {
        logger.warn(
          `Could not resume session in guild ${saved.guildId}: ${String(error)}`,
        );
        this.store.deleteVoiceSession(saved.guildId);
      }
    }
  }

  /** Stop everything, but remember what was playing so a restart can resume. */
  public shutdown(): void {
    this.stopping = true;
    for (const timer of this.aloneTimers.values()) {
      clearTimeout(timer);
    }
    this.aloneTimers.clear();

    for (const session of this.sessions.values()) {
      session.destroy();
    }
    this.sessions.clear();
  }

  // ---------------------------------------------------------------- private

  private requireSession(guildId: string): GuildSession {
    const session = this.sessions.get(guildId);
    if (session === undefined) {
      throw new ControlError('I am not in a voice channel right now.');
    }

    return session;
  }

  /** Serialises joins per server so two people pressing play get one session. */
  private connectTo(guildId: string, channelId: string): Promise<GuildSession> {
    const pending = this.connecting.get(guildId);
    const attempt = (pending ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.openSession(guildId, channelId))
      .finally(() => {
        if (this.connecting.get(guildId) === attempt) {
          this.connecting.delete(guildId);
        }
      });
    this.connecting.set(guildId, attempt);
    return attempt;
  }

  private async openSession(
    guildId: string,
    channelId: string,
  ): Promise<GuildSession> {
    const channel = this.directory.getVoiceChannel(guildId, channelId);
    if (channel === null) {
      throw new ControlError(
        'I cannot find that voice channel. I can only join regular voice channels, not stages.',
      );
    }

    if (!channel.joinable) {
      throw new ControlError(
        `I cannot join ${channel.name}. I need View Channel, Connect and Speak there.`,
      );
    }

    const existing = this.sessions.get(guildId);
    if (existing !== undefined) {
      if (existing.channelId !== channelId) {
        await existing.link.moveTo(channelId);
        this.persistSession(guildId);
        this.evaluateAlone(guildId);
      }

      return existing;
    }

    this.getSettings(guildId);
    const link = await this.voice.join(guildId, channelId);
    const session = new GuildSession(
      guildId,
      link,
      this.decoder,
      () => this.buildPlan(guildId),
      (event) => {
        this.handleSessionEvent(guildId, event);
      },
    );
    link.onLost(() => {
      if (this.sessions.get(guildId) === session && !this.stopping) {
        this.endSession(guildId, 'I was disconnected from the voice channel.');
      }
    });

    this.sessions.set(guildId, session);
    this.notices.delete(guildId);
    this.persistSession(guildId);
    this.evaluateAlone(guildId);
    logger.info(`Joined channel ${channelId} in guild ${guildId}.`);
    return session;
  }

  private endSession(guildId: string, notice: string | null): void {
    const session = this.sessions.get(guildId);
    if (session === undefined) {
      return;
    }

    this.sessions.delete(guildId);
    this.clearAloneTimer(guildId);
    session.destroy();
    this.store.deleteVoiceSession(guildId);
    if (notice === null) {
      this.notices.delete(guildId);
    } else {
      this.notices.set(guildId, notice);
    }

    this.emitChange(guildId, { scope: 'session' });
  }

  private handleSessionEvent(guildId: string, event: SessionEvent): void {
    if (event.type === 'played') {
      this.store.recordPlay(guildId, event.event.key, event.event.at);
      this.emitChange(guildId, { scope: 'played', event: event.event });
    }

    this.emitChange(guildId, { scope: 'session' });
  }

  private buildPlan(guildId: string): PlaybackPlan {
    const settings = this.getSettings(guildId);
    const mix = this.store.getMix(guildId);
    const oneShots: { sound: Sound; mix: SoundMix }[] = [];
    const beds: { sound: Sound; mix: SoundMix }[] = [];

    for (const sound of this.library.list(guildId)) {
      const entry = mix.get(sound.key) ?? defaultMix(sound);
      if (!entry.enabled) {
        continue;
      }

      (sound.kind === 'loop' ? beds : oneShots).push({ sound, mix: entry });
    }

    let curve;
    try {
      curve = compileCurve(settings.pace.points);
    } catch {
      curve = compileCurve(presetSetting(DEFAULT_PACE_PRESET).points);
    }

    return {
      volume: settings.volume,
      curve,
      paceKey: JSON.stringify(settings.pace.points),
      oneShots,
      beds,
    };
  }

  private sceneMix(guildId: string, scene: Scene): Map<string, SoundMix> {
    const mix = new Map<string, SoundMix>();
    for (const sound of this.library.list(guildId)) {
      const entry = scene.mix[sound.key];
      mix.set(
        sound.key,
        entry === undefined
          ? { enabled: false, volume: 1, weight: 1 }
          : { enabled: true, volume: entry.volume, weight: entry.weight },
      );
    }

    return mix;
  }

  private applySceneToSettings(guildId: string, sceneId: string): Scene {
    const scene = this.listScenes(guildId).find(
      (entry) => entry.id === sceneId,
    );
    if (scene === undefined) {
      throw new ControlError('That scene does not exist any more.');
    }

    const settings = this.getSettings(guildId);
    settings.volume = scene.volume;
    settings.pace = scene.pace;
    settings.sceneId = scene.id;
    settings.sceneDirty = false;
    this.store.saveSettings(guildId, settings);
    this.store.replaceMix(guildId, this.sceneMix(guildId, scene));
    return scene;
  }

  /** Push a mix change into the live session, then tell everyone watching. */
  private afterMixChange(guildId: string, change: Change): void {
    this.emitChange(guildId, change);
    this.sessions.get(guildId)?.refresh();
  }

  private persistSession(guildId: string): void {
    const session = this.sessions.get(guildId);
    if (session === undefined) {
      return;
    }

    this.store.saveVoiceSession({
      guildId,
      channelId: session.channelId,
      playing: session.playing,
    });
  }

  private evaluateAlone(guildId: string): void {
    const session = this.sessions.get(guildId);
    if (session === undefined) {
      return;
    }

    const channel = this.directory.getVoiceChannel(guildId, session.channelId);
    const alone = (channel?.listeners ?? 0) === 0;
    if (!alone || this.getSettings(guildId).stayWhenEmpty) {
      this.clearAloneTimer(guildId);
      return;
    }

    if (this.aloneTimers.has(guildId)) {
      return;
    }

    const timer = setTimeout(() => {
      this.aloneTimers.delete(guildId);
      const name = channel?.name ?? 'the voice channel';
      logger.info(`Leaving empty channel in guild ${guildId}.`);
      this.endSession(guildId, `I left ${name} because nobody was listening.`);
    }, this.limits.aloneTimeoutMinutes * 60_000);
    timer.unref();
    this.aloneTimers.set(guildId, timer);
  }

  private clearAloneTimer(guildId: string): void {
    const timer = this.aloneTimers.get(guildId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.aloneTimers.delete(guildId);
    }
  }

  private emitChange(guildId: string, change: Change): void {
    this.emit('change', guildId, change);
  }
}
