import path from 'node:path';

export interface AppConfig {
  readonly discordToken: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Public origin of the control room, e.g. https://soundscape.example.com */
  readonly publicUrl: string;
  /**
   * Where links posted in Discord point. Normally the same as publicUrl; in
   * an on-demand deployment it is the always-on wake page instead.
   */
  readonly entryUrl: string;
  /**
   * Shared secret for /internal routes. When set, Discord interactions are
   * accepted over HTTP from the wake Lambda instead of the gateway.
   */
  readonly internalSecret: string | null;
  readonly port: number;
  readonly dataDir: string;
  readonly assetsDir: string;
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
  /** Register commands to one guild instantly instead of globally. */
  readonly devGuildId: string | null;
  /** Run without Discord: fake guild, fake voice, auto-login. Never in production. */
  readonly demoMode: boolean;
  readonly limits: Limits;
}

export interface Limits {
  readonly maxSoundsPerGuild: number;
  readonly maxUploadBytes: number;
  readonly maxGuildStorageBytes: number;
  readonly maxOneShotSeconds: number;
  readonly maxLoopSeconds: number;
  readonly maxScenesPerGuild: number;
  /** Minutes the bot waits alone in a channel before leaving. */
  readonly aloneTimeoutMinutes: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const readNumber = (
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
): number => {
  const raw = env[name];
  if (raw === undefined || raw === '') {
    return fallback;
  }

  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new ConfigError(`${name} must be a positive number.`);
  }

  return value;
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): AppConfig => {
  const demoMode = env.DEMO_MODE === '1';
  if (demoMode && env.NODE_ENV === 'production') {
    throw new ConfigError('DEMO_MODE cannot be enabled in production.');
  }

  const required = (name: string): string => {
    const value = env[name];
    if (value !== undefined && value !== '') {
      return value;
    }

    if (demoMode) {
      return `demo-${name.toLowerCase()}`;
    }

    throw new ConfigError(
      `Missing required environment variable ${name}. See .env.example.`,
    );
  };

  const port = readNumber(env, 'PORT', 8080);
  const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(
    /\/+$/,
    '',
  );

  return {
    discordToken: required('DISCORD_TOKEN'),
    clientId: required('CLIENT_ID'),
    clientSecret: required('CLIENT_SECRET'),
    publicUrl,
    entryUrl: (env.ENTRY_URL ?? publicUrl).replace(/\/+$/, ''),
    internalSecret:
      env.INTERNAL_SECRET === undefined || env.INTERNAL_SECRET === ''
        ? null
        : env.INTERNAL_SECRET,
    port,
    dataDir: path.resolve(env.DATA_DIR ?? './data'),
    assetsDir: path.resolve(env.ASSETS_DIR ?? './assets'),
    ffmpegPath: env.FFMPEG_PATH ?? 'ffmpeg',
    ffprobePath: env.FFPROBE_PATH ?? 'ffprobe',
    devGuildId:
      env.GUILD_ID === undefined || env.GUILD_ID === '' ? null : env.GUILD_ID,
    demoMode,
    limits: {
      maxSoundsPerGuild: readNumber(env, 'MAX_SOUNDS_PER_GUILD', 100),
      maxUploadBytes: readNumber(env, 'MAX_UPLOAD_MB', 10) * 1024 * 1024,
      maxGuildStorageBytes:
        readNumber(env, 'MAX_GUILD_STORAGE_MB', 150) * 1024 * 1024,
      maxOneShotSeconds: readNumber(env, 'MAX_ONESHOT_SECONDS', 60),
      maxLoopSeconds: readNumber(env, 'MAX_LOOP_SECONDS', 600),
      maxScenesPerGuild: readNumber(env, 'MAX_SCENES_PER_GUILD', 25),
      aloneTimeoutMinutes: readNumber(env, 'ALONE_TIMEOUT_MINUTES', 5),
    },
  };
};
