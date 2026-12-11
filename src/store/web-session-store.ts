import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export interface WebGuildRef {
  readonly id: string;
  readonly name: string;
  readonly icon: string | null;
  readonly canManage: boolean;
}

export interface WebSession {
  userId: string;
  username: string;
  avatarUrl: string | null;
  accessToken: string;
  guilds: WebGuildRef[];
  guildsFetchedAt: number;
}

const hashId = (id: string): string => {
  return createHash('sha256').update(id).digest('hex');
};

/**
 * Browser sessions for the control room. Only a hash of the cookie value is
 * stored, so a leaked database cannot be replayed as a login.
 */
export class WebSessionStore {
  constructor(private readonly database: DatabaseSync) {}

  public create(session: WebSession, ttlMs: number): string {
    const id = randomBytes(32).toString('base64url');
    this.database
      .prepare(
        'INSERT INTO web_sessions (id_hash, data, expires_at) VALUES (?, ?, ?)',
      )
      .run(hashId(id), JSON.stringify(session), Date.now() + ttlMs);
    return id;
  }

  public get(id: string): WebSession | null {
    const row = this.database
      .prepare('SELECT data, expires_at FROM web_sessions WHERE id_hash = ?')
      .get(hashId(id)) as { data: string; expires_at: number } | undefined;
    if (row === undefined) {
      return null;
    }

    if (row.expires_at <= Date.now()) {
      this.delete(id);
      return null;
    }

    return JSON.parse(row.data) as WebSession;
  }

  public update(id: string, session: WebSession): void {
    this.database
      .prepare('UPDATE web_sessions SET data = ? WHERE id_hash = ?')
      .run(JSON.stringify(session), hashId(id));
  }

  public delete(id: string): void {
    this.database
      .prepare('DELETE FROM web_sessions WHERE id_hash = ?')
      .run(hashId(id));
  }

  public prune(): void {
    this.database
      .prepare('DELETE FROM web_sessions WHERE expires_at <= ?')
      .run(Date.now());
  }
}
