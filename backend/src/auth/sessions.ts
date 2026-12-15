import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/database.ts';

export interface SessionUser {
  id: number;
  username: string;
  displayName: string;
  isAdmin: boolean;
}

/** Only a hash of the token is stored, so a leaked database cannot be used to log in. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class SessionStore {
  private readonly db: Db;
  private readonly ttlHours: number;

  constructor(db: Db, ttlHours: number) {
    this.db = db;
    this.ttlHours = ttlHours;
  }

  create(userId: number): { token: string; expiresAt: string } {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + this.ttlHours * 3_600_000).toISOString();
    this.db
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(hashToken(token), userId, expiresAt);
    return { token, expiresAt };
  }

  lookup(token: string): SessionUser | null {
    const row = this.db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.is_admin, s.expires_at
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ?`,
      )
      .get(hashToken(token)) as
      | { id: number; username: string; display_name: string; is_admin: number; expires_at: string }
      | undefined;
    if (!row) return null;
    if (Date.parse(row.expires_at) <= Date.now()) {
      this.revoke(token);
      return null;
    }
    return { id: row.id, username: row.username, displayName: row.display_name, isAdmin: row.is_admin === 1 };
  }

  revoke(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  }

  /** Signs a user out everywhere, optionally except the current session. */
  revokeAll(userId: number, exceptToken?: string): void {
    this.db
      .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
      .run(userId, exceptToken ? hashToken(exceptToken) : '');
  }

  purgeExpired(): void {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
  }
}
