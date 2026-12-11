import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * One SQLite file holds everything that must survive a restart. Migrations are
 * append-only: add a new entry, never edit an old one.
 */
const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE guilds (
    guild_id   TEXT PRIMARY KEY,
    settings   TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sounds (
    id          TEXT PRIMARY KEY,
    guild_id    TEXT NOT NULL,
    name        TEXT NOT NULL,
    category    TEXT NOT NULL,
    kind        TEXT NOT NULL,
    file        TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    size_bytes  INTEGER NOT NULL,
    added_by    TEXT,
    created_at  INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX sounds_guild_name ON sounds (guild_id, name COLLATE NOCASE);
  CREATE TABLE sound_mix (
    guild_id  TEXT NOT NULL,
    sound_key TEXT NOT NULL,
    enabled   INTEGER NOT NULL,
    volume    REAL NOT NULL,
    weight    REAL NOT NULL,
    PRIMARY KEY (guild_id, sound_key)
  );
  CREATE TABLE scenes (
    guild_id   TEXT NOT NULL,
    id         TEXT NOT NULL,
    data       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, id)
  );
  CREATE TABLE sound_stats (
    guild_id       TEXT NOT NULL,
    sound_key      TEXT NOT NULL,
    plays          INTEGER NOT NULL,
    last_played_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, sound_key)
  );
  CREATE TABLE voice_sessions (
    guild_id   TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    playing    INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE web_sessions (
    id_hash    TEXT PRIMARY KEY,
    data       TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  `,
];

export const openDatabase = (dataDir: string | ':memory:'): DatabaseSync => {
  let database: DatabaseSync;
  if (dataDir === ':memory:') {
    database = new DatabaseSync(':memory:');
  } else {
    mkdirSync(dataDir, { recursive: true });
    database = new DatabaseSync(path.join(dataDir, 'soundscape.db'));
    database.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  }

  database.exec('PRAGMA foreign_keys = ON;');
  const row = database.prepare('PRAGMA user_version').get() as {
    user_version: number;
  };

  for (
    let version = row.user_version;
    version < MIGRATIONS.length;
    version += 1
  ) {
    database.exec('BEGIN');
    try {
      database.exec(MIGRATIONS[version]);
      database.exec(`PRAGMA user_version = ${version + 1}`);
      database.exec('COMMIT');
    } catch (error: unknown) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  return database;
};
