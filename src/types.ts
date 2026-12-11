/** A single control point of a pace curve: gap length (seconds) → likelihood. */
export interface CurvePoint {
  t: number;
  d: number;
}

export type PaceCurve = CurvePoint[];

export type SoundKind = 'oneshot' | 'loop';

/**
 * A playable sound. Built-in sounds (`b:` keys) ship with the bot and are
 * visible to every server; uploaded sounds (`g:` keys) belong to one server.
 */
export interface Sound {
  readonly key: string;
  readonly name: string;
  readonly category: string;
  readonly kind: SoundKind;
  readonly builtIn: boolean;
  readonly path: string;
  readonly durationMs: number;
  readonly sizeBytes: number;
  readonly addedBy: string | null;
}

/** Per-server mix settings for one sound. */
export interface SoundMix {
  enabled: boolean;
  /** 0–2, multiplied with the master volume. */
  volume: number;
  /** 0.1–10. For one-shots: how often it is picked relative to the others. */
  weight: number;
}

export type ControlMode = 'everyone' | 'dj';
export type UploadMode = 'controllers' | 'admins';

export interface PaceSetting {
  /** A preset name, or `custom` when `points` were drawn by hand. */
  preset: string;
  points: PaceCurve;
}

export interface PanelRef {
  channelId: string;
  messageId: string;
}

export interface GuildSettings {
  /** Master volume, 0–1. */
  volume: number;
  pace: PaceSetting;
  /** Scene the current mix was last loaded from, if any. */
  sceneId: string | null;
  /** True once the mix has been changed since `sceneId` was applied. */
  sceneDirty: boolean;
  controlMode: ControlMode;
  djRoleId: string | null;
  uploadMode: UploadMode;
  /** Keep the bot in voice even when nobody is listening. */
  stayWhenEmpty: boolean;
  panel: PanelRef | null;
}

/** A saved mix: which sounds are on, how loud, how often, and at what pace. */
export interface Scene {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly emoji: string;
  readonly builtIn: boolean;
  readonly volume: number;
  readonly pace: PaceSetting;
  /** Sounds that are on in this scene. Everything else is off. */
  readonly mix: Record<string, { volume: number; weight: number }>;
}

export type AccessLevel = 'admin' | 'controller' | 'member';

/** Who is asking. Every control action is authorised against this. */
export interface Actor {
  readonly userId: string;
  readonly name: string;
  readonly level: AccessLevel;
}

export type PlaySource = 'timeline' | 'manual' | 'bed';

export interface PlayEvent {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly category: string;
  readonly source: PlaySource;
  readonly by: string | null;
  readonly at: number;
  readonly durationMs: number;
}

export interface SessionSnapshot {
  connected: boolean;
  channelId: string | null;
  channelName: string | null;
  playing: boolean;
  connectedAt: number | null;
  /** Epoch ms of the next timeline sound, when one is scheduled. */
  nextAt: number | null;
  nowPlaying: PlayEvent[];
  recent: PlayEvent[];
  listeners: number;
  /** A one-line explanation of the last thing the bot did by itself. */
  notice: string | null;
}

export interface SoundStats {
  plays: number;
  lastPlayedAt: number | null;
}
