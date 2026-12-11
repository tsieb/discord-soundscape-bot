import { DatabaseSync } from 'node:sqlite';
import {
  GuildSettings,
  Scene,
  SoundKind,
  SoundMix,
  SoundStats,
} from '../types';

export interface StoredSound {
  readonly id: string;
  readonly guildId: string;
  readonly name: string;
  readonly category: string;
  readonly kind: SoundKind;
  readonly file: string;
  readonly durationMs: number;
  readonly sizeBytes: number;
  readonly addedBy: string | null;
  readonly createdAt: number;
}

export interface StoredVoiceSession {
  readonly guildId: string;
  readonly channelId: string;
  readonly playing: boolean;
}

interface SoundRow {
  id: string;
  guild_id: string;
  name: string;
  category: string;
  kind: string;
  file: string;
  duration_ms: number;
  size_bytes: number;
  added_by: string | null;
  created_at: number;
}

const toStoredSound = (row: SoundRow): StoredSound => {
  return {
    id: row.id,
    guildId: row.guild_id,
    name: row.name,
    category: row.category,
    kind: row.kind === 'loop' ? 'loop' : 'oneshot',
    file: row.file,
    durationMs: row.duration_ms,
    sizeBytes: row.size_bytes,
    addedBy: row.added_by,
    createdAt: row.created_at,
  };
};

/** All per-server persistence. Plain data in, plain data out; no rules here. */
export class GuildStore {
  constructor(private readonly database: DatabaseSync) {}

  public findSettings(guildId: string): GuildSettings | null {
    const row = this.database
      .prepare('SELECT settings FROM guilds WHERE guild_id = ?')
      .get(guildId) as { settings: string } | undefined;
    return row === undefined
      ? null
      : (JSON.parse(row.settings) as GuildSettings);
  }

  public saveSettings(guildId: string, settings: GuildSettings): void {
    this.database
      .prepare(
        `INSERT INTO guilds (guild_id, settings, created_at) VALUES (?, ?, ?)
         ON CONFLICT (guild_id) DO UPDATE SET settings = excluded.settings`,
      )
      .run(guildId, JSON.stringify(settings), Date.now());
  }

  public listSounds(guildId: string): StoredSound[] {
    const rows = this.database
      .prepare(
        'SELECT * FROM sounds WHERE guild_id = ? ORDER BY name COLLATE NOCASE',
      )
      .all(guildId) as unknown as SoundRow[];
    return rows.map(toStoredSound);
  }

  public insertSound(sound: StoredSound): void {
    this.database
      .prepare(
        `INSERT INTO sounds
           (id, guild_id, name, category, kind, file, duration_ms, size_bytes, added_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sound.id,
        sound.guildId,
        sound.name,
        sound.category,
        sound.kind,
        sound.file,
        sound.durationMs,
        sound.sizeBytes,
        sound.addedBy,
        sound.createdAt,
      );
  }

  public updateSound(
    guildId: string,
    id: string,
    patch: { name: string; category: string; kind: SoundKind },
  ): void {
    this.database
      .prepare(
        'UPDATE sounds SET name = ?, category = ?, kind = ? WHERE guild_id = ? AND id = ?',
      )
      .run(patch.name, patch.category, patch.kind, guildId, id);
  }

  public deleteSound(guildId: string, id: string): void {
    this.transaction(() => {
      this.database
        .prepare('DELETE FROM sounds WHERE guild_id = ? AND id = ?')
        .run(guildId, id);
      this.database
        .prepare('DELETE FROM sound_mix WHERE guild_id = ? AND sound_key = ?')
        .run(guildId, `g:${id}`);
      this.database
        .prepare('DELETE FROM sound_stats WHERE guild_id = ? AND sound_key = ?')
        .run(guildId, `g:${id}`);
    });
  }

  public getMix(guildId: string): Map<string, SoundMix> {
    const rows = this.database
      .prepare(
        'SELECT sound_key, enabled, volume, weight FROM sound_mix WHERE guild_id = ?',
      )
      .all(guildId) as unknown as {
      sound_key: string;
      enabled: number;
      volume: number;
      weight: number;
    }[];
    return new Map(
      rows.map((row) => [
        row.sound_key,
        { enabled: row.enabled === 1, volume: row.volume, weight: row.weight },
      ]),
    );
  }

  public setMix(guildId: string, soundKey: string, mix: SoundMix): void {
    this.database
      .prepare(
        `INSERT INTO sound_mix (guild_id, sound_key, enabled, volume, weight)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (guild_id, sound_key) DO UPDATE SET
           enabled = excluded.enabled, volume = excluded.volume, weight = excluded.weight`,
      )
      .run(guildId, soundKey, mix.enabled ? 1 : 0, mix.volume, mix.weight);
  }

  /** Swap the whole mix in one transaction (used when a scene is applied). */
  public replaceMix(guildId: string, mix: Map<string, SoundMix>): void {
    this.transaction(() => {
      this.database
        .prepare('DELETE FROM sound_mix WHERE guild_id = ?')
        .run(guildId);
      for (const [soundKey, entry] of mix) {
        this.setMix(guildId, soundKey, entry);
      }
    });
  }

  public listScenes(guildId: string): Scene[] {
    const rows = this.database
      .prepare('SELECT data FROM scenes WHERE guild_id = ? ORDER BY created_at')
      .all(guildId) as unknown as { data: string }[];
    return rows.map((row) => JSON.parse(row.data) as Scene);
  }

  public saveScene(guildId: string, scene: Scene): void {
    this.database
      .prepare(
        `INSERT INTO scenes (guild_id, id, data, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (guild_id, id) DO UPDATE SET data = excluded.data`,
      )
      .run(guildId, scene.id, JSON.stringify(scene), Date.now());
  }

  public deleteScene(guildId: string, id: string): void {
    this.database
      .prepare('DELETE FROM scenes WHERE guild_id = ? AND id = ?')
      .run(guildId, id);
  }

  public recordPlay(guildId: string, soundKey: string, at: number): void {
    this.database
      .prepare(
        `INSERT INTO sound_stats (guild_id, sound_key, plays, last_played_at)
         VALUES (?, ?, 1, ?)
         ON CONFLICT (guild_id, sound_key) DO UPDATE SET
           plays = plays + 1, last_played_at = excluded.last_played_at`,
      )
      .run(guildId, soundKey, at);
  }

  public getStats(guildId: string): Map<string, SoundStats> {
    const rows = this.database
      .prepare(
        'SELECT sound_key, plays, last_played_at FROM sound_stats WHERE guild_id = ?',
      )
      .all(guildId) as unknown as {
      sound_key: string;
      plays: number;
      last_played_at: number;
    }[];
    return new Map(
      rows.map((row) => [
        row.sound_key,
        { plays: row.plays, lastPlayedAt: row.last_played_at },
      ]),
    );
  }

  public saveVoiceSession(session: StoredVoiceSession): void {
    this.database
      .prepare(
        `INSERT INTO voice_sessions (guild_id, channel_id, playing, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (guild_id) DO UPDATE SET
           channel_id = excluded.channel_id, playing = excluded.playing,
           updated_at = excluded.updated_at`,
      )
      .run(
        session.guildId,
        session.channelId,
        session.playing ? 1 : 0,
        Date.now(),
      );
  }

  public deleteVoiceSession(guildId: string): void {
    this.database
      .prepare('DELETE FROM voice_sessions WHERE guild_id = ?')
      .run(guildId);
  }

  public listVoiceSessions(): StoredVoiceSession[] {
    const rows = this.database
      .prepare('SELECT guild_id, channel_id, playing FROM voice_sessions')
      .all() as unknown as {
      guild_id: string;
      channel_id: string;
      playing: number;
    }[];
    return rows.map((row) => ({
      guildId: row.guild_id,
      channelId: row.channel_id,
      playing: row.playing === 1,
    }));
  }

  private transaction(work: () => void): void {
    this.database.exec('SAVEPOINT guild_store');
    try {
      work();
      this.database.exec('RELEASE guild_store');
    } catch (error: unknown) {
      this.database.exec('ROLLBACK TO guild_store; RELEASE guild_store');
      throw error;
    }
  }
}
