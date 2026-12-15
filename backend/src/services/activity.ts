import type { SessionUser } from '../auth/sessions.ts';
import type { Db } from '../db/database.ts';

export interface ActivityEntry {
  id: number;
  at: string;
  username: string | null;
  message: string;
}

/** A plain-language record of who changed what, shown under Settings. */
export class ActivityLog {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  record(actor: SessionUser | null, message: string): void {
    this.db
      .prepare('INSERT INTO activity (user_id, username, message) VALUES (?, ?, ?)')
      .run(actor?.id ?? null, actor?.displayName ?? null, message);
    // Keep the log from growing forever.
    this.db.prepare('DELETE FROM activity WHERE id <= (SELECT MAX(id) - 5000 FROM activity)').run();
  }

  list(limit = 100): ActivityEntry[] {
    return (
      this.db
        .prepare('SELECT id, at, username, message FROM activity ORDER BY id DESC LIMIT ?')
        .all(Math.min(Math.max(limit, 1), 500)) as unknown as ActivityEntry[]
    ).map((e) => ({ ...e, at: `${e.at.replace(' ', 'T')}Z` }));
  }
}
