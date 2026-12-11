import { randomBytes } from 'node:crypto';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { MediaTools } from '../audio/media';
import { Limits } from '../config';
import { GuildStore, StoredSound } from '../store/guild-store';
import { Sound, SoundKind } from '../types';
import * as logger from '../util/logger';
import { builtInKey, STARTER_PACK } from './starter-pack';

export class LibraryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LibraryError';
  }
}

export interface NewSound {
  readonly name: string;
  readonly category?: string;
  readonly kind: SoundKind;
  readonly data: Buffer;
  readonly addedBy: string | null;
}

export interface SoundEdit {
  readonly name?: string;
  readonly category?: string;
  readonly kind?: SoundKind;
}

export interface LibraryUsage {
  readonly count: number;
  readonly bytes: number;
}

const MAX_NAME_LENGTH = 40;
const MAX_CATEGORY_LENGTH = 24;
const DEFAULT_CATEGORY = 'uploads';

/** Turn a filename or typed name into a tidy display name. */
export const cleanSoundName = (raw: string): string => {
  const withoutExtension = raw.replace(/\.[a-z0-9]{2,5}$/i, '');
  const cleaned = withoutExtension
    .replace(/[^\p{L}\p{N} '&!?.-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim();
  if (cleaned === '') {
    throw new LibraryError(
      'That sound needs a name with at least one letter or number.',
    );
  }

  return cleaned;
};

export const cleanCategory = (raw: string | undefined): string => {
  if (raw === undefined) {
    return DEFAULT_CATEGORY;
  }

  const cleaned = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_CATEGORY_LENGTH);
  return cleaned === '' ? DEFAULT_CATEGORY : cleaned;
};

/**
 * Every sound a server can play: the built-in starter pack (shared, read-only)
 * plus that server's own uploads.
 */
export class SoundLibrary {
  private builtIns: Sound[] = [];

  private readonly uploadsDir: string;

  constructor(
    private readonly store: GuildStore,
    private readonly media: MediaTools,
    private readonly options: {
      readonly assetsDir: string;
      readonly dataDir: string;
      readonly limits: Limits;
    },
  ) {
    this.uploadsDir = path.join(options.dataDir, 'sounds');
  }

  public async loadBuiltIns(): Promise<void> {
    const loaded: Sound[] = [];
    for (const spec of STARTER_PACK) {
      const filePath = path.join(
        this.options.assetsDir,
        'sounds',
        `${spec.slug}.ogg`,
      );
      try {
        const { size } = await stat(filePath);
        loaded.push({
          key: builtInKey(spec.slug),
          name: spec.name,
          category: spec.category,
          kind: spec.kind,
          builtIn: true,
          path: filePath,
          durationMs: Math.round(spec.seconds * 1000),
          sizeBytes: size,
          addedBy: null,
        });
      } catch {
        // Reported once below.
      }
    }

    this.builtIns = loaded;
    if (loaded.length < STARTER_PACK.length) {
      logger.warn(
        `Starter pack is incomplete (${loaded.length}/${STARTER_PACK.length}). Run "npm run generate-sounds".`,
      );
    } else {
      logger.info(`Starter pack ready: ${loaded.length} sounds.`);
    }
  }

  public list(guildId: string): Sound[] {
    return [
      ...this.builtIns,
      ...this.store.listSounds(guildId).map((row) => this.toSound(row)),
    ];
  }

  public get(guildId: string, key: string): Sound | undefined {
    return this.list(guildId).find((sound) => sound.key === key);
  }

  /** Look a sound up by key first, then by (case-insensitive) name. */
  public find(guildId: string, keyOrName: string): Sound | undefined {
    const sounds = this.list(guildId);
    const needle = keyOrName.trim().toLowerCase();
    return (
      sounds.find((sound) => sound.key === keyOrName) ??
      sounds.find((sound) => sound.name.toLowerCase() === needle)
    );
  }

  public usage(guildId: string): LibraryUsage {
    const rows = this.store.listSounds(guildId);
    return {
      count: rows.length,
      bytes: rows.reduce((sum, row) => sum + row.sizeBytes, 0),
    };
  }

  public async add(guildId: string, input: NewSound): Promise<Sound> {
    const { limits } = this.options;
    if (input.data.length > limits.maxUploadBytes) {
      throw new LibraryError(
        `That file is too big. The limit is ${Math.round(limits.maxUploadBytes / 1024 / 1024)} MB.`,
      );
    }

    const usage = this.usage(guildId);
    if (usage.count >= limits.maxSoundsPerGuild) {
      throw new LibraryError(
        `This server already has ${limits.maxSoundsPerGuild} sounds. Remove one to make room.`,
      );
    }

    const name = this.uniqueName(guildId, cleanSoundName(input.name));
    const category = cleanCategory(input.category);
    const id = randomBytes(6).toString('base64url');
    const file = path.join(guildId, `${id}.ogg`);
    const imported = await this.media.importAudio(
      input.data,
      path.join(this.uploadsDir, file),
      input.kind === 'loop' ? limits.maxLoopSeconds : limits.maxOneShotSeconds,
    );

    if (usage.bytes + imported.sizeBytes > limits.maxGuildStorageBytes) {
      await rm(path.join(this.uploadsDir, file), { force: true });
      throw new LibraryError(
        'This server has used all of its sound storage. Remove a few sounds to make room.',
      );
    }

    const row: StoredSound = {
      id,
      guildId,
      name,
      category,
      kind: input.kind,
      file,
      durationMs: imported.durationMs,
      sizeBytes: imported.sizeBytes,
      addedBy: input.addedBy,
      createdAt: Date.now(),
    };
    this.store.insertSound(row);
    logger.info(`Added sound "${name}" (${row.id}) to guild ${guildId}.`);
    return this.toSound(row);
  }

  public edit(guildId: string, key: string, edit: SoundEdit): Sound {
    const row = this.requireUpload(guildId, key);
    let name = row.name;
    if (edit.name !== undefined) {
      const cleaned = cleanSoundName(edit.name);
      if (cleaned.toLowerCase() !== row.name.toLowerCase()) {
        if (this.nameTaken(guildId, cleaned)) {
          throw new LibraryError(
            `There is already a sound called "${cleaned}".`,
          );
        }
      }
      name = cleaned;
    }

    const next = {
      name,
      category:
        edit.category === undefined
          ? row.category
          : cleanCategory(edit.category),
      kind: edit.kind ?? row.kind,
    };
    this.store.updateSound(guildId, row.id, next);
    return this.toSound({ ...row, ...next });
  }

  public async remove(guildId: string, key: string): Promise<Sound> {
    const row = this.requireUpload(guildId, key);
    this.store.deleteSound(guildId, row.id);
    await rm(path.join(this.uploadsDir, row.file), { force: true });
    logger.info(
      `Removed sound "${row.name}" (${row.id}) from guild ${guildId}.`,
    );
    return this.toSound(row);
  }

  private requireUpload(guildId: string, key: string): StoredSound {
    if (key.startsWith('b:')) {
      throw new LibraryError(
        'Built-in sounds cannot be changed or removed. Switch one off in the mix instead.',
      );
    }

    const row = this.store
      .listSounds(guildId)
      .find((candidate) => `g:${candidate.id}` === key);
    if (row === undefined) {
      throw new LibraryError('That sound is not in this server’s library.');
    }

    return row;
  }

  private nameTaken(guildId: string, name: string): boolean {
    const needle = name.toLowerCase();
    return this.list(guildId).some(
      (sound) => sound.name.toLowerCase() === needle,
    );
  }

  private uniqueName(guildId: string, name: string): string {
    if (!this.nameTaken(guildId, name)) {
      return name;
    }

    for (let suffix = 2; suffix < 1000; suffix += 1) {
      const tail = ` ${suffix}`;
      const candidate = `${name.slice(0, MAX_NAME_LENGTH - tail.length)}${tail}`;
      if (!this.nameTaken(guildId, candidate)) {
        return candidate;
      }
    }

    throw new LibraryError(`There are too many sounds called "${name}".`);
  }

  private toSound(row: StoredSound): Sound {
    return {
      key: `g:${row.id}`,
      name: row.name,
      category: row.category,
      kind: row.kind,
      builtIn: false,
      path: path.join(this.uploadsDir, row.file),
      durationMs: row.durationMs,
      sizeBytes: row.sizeBytes,
      addedBy: row.addedBy,
    };
  }
}
