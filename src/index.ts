import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from 'discord.js';
import { createFfmpegDecoder } from './audio/decoder';
import { createMediaTools } from './audio/media';
import {
  DiscordVoiceGateway,
  NullVoiceGateway,
  VoiceGateway,
} from './audio/voice';
import { ConfigError, loadConfig } from './config';
import { DemoDirectory } from './core/demo';
import { DiscordDirectory } from './core/directory';
import { SoundscapeService } from './core/soundscape-service';
import { attachBot, Bot, createDiscordClient } from './discord/client';
import { ClientDirectory } from './discord/directory';
import { SoundLibrary } from './library/sound-library';
import { openDatabase } from './store/database';
import { GuildStore } from './store/guild-store';
import { WebSessionStore } from './store/web-session-store';
import * as logger from './util/logger';
import { createDiscordOAuth } from './web/auth';
import { createWebServer } from './web/server';

const run = promisify(execFile);

const main = async (): Promise<void> => {
  const config = loadConfig();

  try {
    await run(config.ffmpegPath, ['-version']);
  } catch {
    throw new ConfigError(
      'FFmpeg was not found. Install it, or point FFMPEG_PATH at the binary.',
    );
  }

  const database = openDatabase(config.dataDir);
  const store = new GuildStore(database);
  const library = new SoundLibrary(
    store,
    createMediaTools(config.ffmpegPath, config.ffprobePath),
    {
      assetsDir: config.assetsDir,
      dataDir: config.dataDir,
      limits: config.limits,
    },
  );
  await library.loadBuiltIns();

  let client: Client | null = null;
  let directory: DiscordDirectory;
  let voice: VoiceGateway;
  if (config.demoMode) {
    logger.warn(
      'DEMO MODE: no Discord connection, no login, audio goes nowhere.',
    );
    directory = new DemoDirectory();
    voice = new NullVoiceGateway();
  } else {
    client = createDiscordClient();
    directory = new ClientDirectory(client);
    voice = new DiscordVoiceGateway(client);
  }

  const service = new SoundscapeService(
    store,
    library,
    directory,
    voice,
    createFfmpegDecoder(config.ffmpegPath),
    config.limits,
  );

  let bot: Bot | null = null;
  if (client !== null) {
    bot = attachBot(client, service, config);
  }

  const web = createWebServer({
    config,
    service,
    directory,
    sessions: new WebSessionStore(database),
    oauth: createDiscordOAuth(config),
    isReady: () => client === null || client.isReady(),
    ingestInteraction: bot?.ingestInteraction,
  });

  let shuttingDown = false;
  const shutdown = (reason: string, exitCode: number): void => {
    if (shuttingDown) {
      return;
    }

    shuttingDown = true;
    logger.info(`${reason}. Shutting down.`);
    bot?.panels.stop();
    service.shutdown();
    web.close();
    void (client?.destroy() ?? Promise.resolve()).finally(() => {
      database.close();
      process.exit(exitCode);
    });
  };

  process.on('SIGINT', () => {
    shutdown('Received SIGINT', 0);
  });
  process.on('SIGTERM', () => {
    shutdown('Received SIGTERM', 0);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection.', reason);
  });
  process.on('uncaughtException', (error) => {
    logger.error('Uncaught exception.', error);
    shutdown('Uncaught exception', 1);
  });

  web.listen(config.port, () => {
    logger.info(
      `Control room listening on port ${config.port} (${config.publicUrl}).`,
    );
  });

  if (client !== null) {
    await client.login(config.discordToken);
  }
};

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    logger.error(error.message);
  } else {
    logger.error('Soundscape failed to start.', error);
  }

  process.exit(1);
});
