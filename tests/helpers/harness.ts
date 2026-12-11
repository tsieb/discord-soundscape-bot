import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Decoder } from '../../src/audio/decoder';
import { MediaTools } from '../../src/audio/media';
import { FRAME_BYTES } from '../../src/audio/mixer';
import { NullVoiceGateway } from '../../src/audio/voice';
import { Limits, loadConfig } from '../../src/config';
import { DemoDirectory, DEMO_GUILD_ID } from '../../src/core/demo';
import { SoundscapeService } from '../../src/core/soundscape-service';
import { SoundLibrary } from '../../src/library/sound-library';
import { STARTER_PACK } from '../../src/library/starter-pack';
import { openDatabase } from '../../src/store/database';
import { GuildStore } from '../../src/store/guild-store';
import { Actor } from '../../src/types';

export const GUILD = DEMO_GUILD_ID;

export const admin: Actor = { userId: 'u-admin', name: 'Ada', level: 'admin' };
export const dj: Actor = { userId: 'u-dj', name: 'Dee', level: 'controller' };
export const member: Actor = {
  userId: 'u-member',
  name: 'Mo',
  level: 'member',
};

/** A decoder that yields silence: a few frames for one-shots, endless for loops. */
export const createFakeDecoder = (): Decoder & {
  started: string[];
  live: number;
} => {
  const decoder = ((filePath: string, options: { loop: boolean }) => {
    decoder.started.push(filePath);
    decoder.live += 1;
    let remaining = options.loop ? Number.POSITIVE_INFINITY : 3;
    const stream = new Readable({
      read() {
        if (remaining <= 0) {
          this.push(null);
          return;
        }
        remaining -= 1;
        this.push(Buffer.alloc(FRAME_BYTES));
      },
    });
    let stopped = false;
    return {
      stream,
      stop: () => {
        if (!stopped) {
          stopped = true;
          decoder.live -= 1;
          stream.destroy();
        }
      },
    };
  }) as Decoder & { started: string[]; live: number };
  decoder.started = [];
  decoder.live = 0;
  return decoder;
};

/** Media tools that accept anything and write a tiny placeholder file. */
export const fakeMedia: MediaTools = {
  importAudio: async (data, targetPath) => {
    mkdirSync(path.dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, data);
    return { durationMs: 1500, sizeBytes: data.length };
  },
  probeDurationMs: async () => 1500,
};

export interface Harness {
  service: SoundscapeService;
  directory: DemoDirectory;
  voice: NullVoiceGateway;
  decoder: ReturnType<typeof createFakeDecoder>;
  store: GuildStore;
  library: SoundLibrary;
  limits: Limits;
  cleanup(): void;
}

export const createHarness = async (
  limitOverrides: Partial<Limits> = {},
): Promise<Harness> => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'soundscape-test-'));
  const assetsDir = path.join(root, 'assets');
  mkdirSync(path.join(assetsDir, 'sounds'), { recursive: true });
  for (const spec of STARTER_PACK) {
    writeFileSync(path.join(assetsDir, 'sounds', `${spec.slug}.ogg`), 'x');
  }

  const limits = {
    ...loadConfig({ DEMO_MODE: '1' }).limits,
    ...limitOverrides,
  };
  const store = new GuildStore(openDatabase(':memory:'));
  const library = new SoundLibrary(store, fakeMedia, {
    assetsDir,
    dataDir: path.join(root, 'data'),
    limits,
  });
  await library.loadBuiltIns();

  const directory = new DemoDirectory();
  const voice = new NullVoiceGateway();
  const decoder = createFakeDecoder();
  const service = new SoundscapeService(
    store,
    library,
    directory,
    voice,
    decoder,
    limits,
  );

  return {
    service,
    directory,
    voice,
    decoder,
    store,
    library,
    limits,
    cleanup: () => {
      service.shutdown();
      rmSync(root, { recursive: true, force: true });
    },
  };
};

export const wait = (ms: number): Promise<void> => {
  return new Promise((resolve) => setTimeout(resolve, ms));
};
