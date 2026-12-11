import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ACCEPTED_EXTENSIONS, createMediaTools } from '../src/audio/media';
import { loadConfig } from '../src/config';
import { validateCurve } from '../src/domain/pace';
import { SoundLibrary } from '../src/library/sound-library';
import { openDatabase } from '../src/store/database';
import { GuildStore } from '../src/store/guild-store';
import { CurvePoint, GuildSettings } from '../src/types';

/**
 * Brings a version 1 install (a sounds/ folder plus data/*.json) into one
 * server's library in the new database.
 *
 *   npm run import-legacy -- --guild <server id> --sounds <old sounds dir> [--data <old data dir>]
 *
 * Run it against the same DATA_DIR the bot uses, while the bot is stopped.
 * Version 1 kept one library for every server, so run it once per server
 * that should receive the sounds. Start the bot in that server once first
 * (any command will do) so its settings exist.
 */

interface LegacySoundConfig {
  volume?: number;
  weight?: number;
  enabled?: boolean;
}

const readJson = <T>(file: string): T | null => {
  if (!existsSync(file)) {
    return null;
  }

  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    console.warn(`Skipping unreadable ${file}`);
    return null;
  }
};

const collect = async (
  directory: string,
  category: string | undefined,
): Promise<{ file: string; category: string | undefined }[]> => {
  const found: { file: string; category: string | undefined }[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await collect(full, category ?? entry.name)));
    } else if (
      (ACCEPTED_EXTENSIONS as readonly string[]).includes(
        path.extname(entry.name).toLowerCase(),
      )
    ) {
      found.push({ file: full, category });
    }
  }

  return found;
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      guild: { type: 'string' },
      sounds: { type: 'string' },
      data: { type: 'string' },
    },
  });
  if (values.guild === undefined || values.sounds === undefined) {
    throw new Error(
      'Usage: npm run import-legacy -- --guild <id> --sounds <dir> [--data <dir>]',
    );
  }

  const guildId = values.guild;
  const config = loadConfig({
    ...process.env,
    DEMO_MODE: '1',
    NODE_ENV: 'development',
  });
  const store = new GuildStore(openDatabase(config.dataDir));
  const library = new SoundLibrary(
    store,
    createMediaTools(config.ffmpegPath, config.ffprobePath),
    {
      assetsDir: config.assetsDir,
      dataDir: config.dataDir,
      limits: config.limits,
    },
  );

  const legacyMix =
    values.data === undefined
      ? null
      : readJson<Record<string, Record<string, LegacySoundConfig>>>(
          path.join(values.data, 'sound-configs.json'),
        );

  let imported = 0;
  for (const { file, category } of await collect(
    path.resolve(values.sounds),
    undefined,
  )) {
    const legacyName = path.basename(file, path.extname(file));
    try {
      const sound = await library.add(guildId, {
        name: legacyName,
        category,
        kind: 'oneshot',
        data: await readFile(file),
        addedBy: null,
      });
      const old = legacyMix?.[guildId]?.[legacyName];
      store.setMix(guildId, sound.key, {
        enabled: old?.enabled ?? true,
        volume: Math.min(2, Math.max(0, old?.volume ?? 1)),
        weight: Math.min(10, Math.max(0.1, old?.weight ?? 1)),
      });
      imported += 1;
      console.log(
        `+ ${sound.name}${category === undefined ? '' : ` (${category})`}`,
      );
    } catch (error: unknown) {
      console.warn(
        `! ${legacyName}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const settings: GuildSettings | null = store.findSettings(guildId);
  if (settings !== null && values.data !== undefined) {
    const volume = readJson<Record<string, { volume?: number }>>(
      path.join(values.data, 'config.json'),
    )?.[guildId]?.volume;
    if (typeof volume === 'number') {
      settings.volume = Math.min(1, Math.max(0, volume));
    }

    const curve = readJson<
      Record<string, { preset?: string; points?: CurvePoint[] }>
    >(path.join(values.data, 'density-curves.json'))?.[guildId];
    if (curve?.points !== undefined && validateCurve(curve.points).ok) {
      settings.pace = { preset: 'custom', points: curve.points };
    }

    settings.sceneDirty = true;
    store.saveSettings(guildId, settings);
    console.log('Carried over master volume and pace curve.');
  }

  console.log(`Imported ${imported} sound(s) into server ${guildId}.`);
};

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
