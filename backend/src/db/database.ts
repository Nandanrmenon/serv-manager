import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Ordered schema migrations. Append only: never edit or reorder a migration
 * that has shipped, add a new one instead.
 */
const migrations: string[] = [
  // 1: panel accounts and login sessions
  `
  CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name  TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    is_admin      INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at  TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,

  // 2: users become real accounts; folders, access, background jobs, activity log
  `
  ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
  -- 0 until the user's share password has been stored on the system (done at sign-in if missed)
  ALTER TABLE users ADD COLUMN share_synced INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE folders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL CHECK (kind IN ('shared', 'personal')),
    -- shared: the folder name (also its directory name); personal: the owner's username
    name        TEXT NOT NULL,
    owner_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX folders_shared_name ON folders(name COLLATE NOCASE) WHERE kind = 'shared';
  CREATE UNIQUE INDEX folders_personal_owner ON folders(owner_id) WHERE kind = 'personal';

  CREATE TABLE folder_access (
    folder_id  INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    level      TEXT NOT NULL CHECK (level IN ('edit', 'view')),
    PRIMARY KEY (folder_id, user_id)
  );

  CREATE TABLE jobs (
    id           TEXT PRIMARY KEY,
    kind         TEXT NOT NULL,
    title        TEXT NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
    progress     REAL,
    message      TEXT,
    error        TEXT,
    created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at  TEXT
  );

  CREATE TABLE activity (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    at        TEXT NOT NULL DEFAULT (datetime('now')),
    user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    username  TEXT,
    message   TEXT NOT NULL
  );
  CREATE INDEX activity_at ON activity(at);
  `,

  // 3: network sharing options per folder
  `
  -- 1: shared on the network (the default)
  ALTER TABLE folders ADD COLUMN network INTEGER NOT NULL DEFAULT 1;
  -- 1: anyone on the network may open it read-only, without signing in
  ALTER TABLE folders ADD COLUMN guest INTEGER NOT NULL DEFAULT 0;
  -- 1: Macs may back up to it with Time Machine
  ALTER TABLE folders ADD COLUMN time_machine INTEGER NOT NULL DEFAULT 0;
  UPDATE folders SET time_machine = 1 WHERE kind = 'shared' AND name = 'Backups' COLLATE NOCASE;
  `,

  // 4: App Store
  `
  CREATE TABLE apps (
    id          TEXT PRIMARY KEY,
    -- JSON: port settings as numbers, folder settings as folder ids
    settings    TEXT NOT NULL,
    -- installing: first install not finished; ready; broken: the last change failed
    status      TEXT NOT NULL CHECK (status IN ('installing', 'ready', 'broken')),
    -- installed version (Docker apps); changes only when an administrator updates
    version     TEXT,
    error       TEXT,
    installed_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT
  );
  `,

  // 5: the server owner (first administrator): also the server's Linux login, with sudo
  `
  ALTER TABLE users ADD COLUMN owner INTEGER NOT NULL DEFAULT 0;
  `,

  // 6: per-account preferences (desktop layout, appearance)
  `
  CREATE TABLE user_prefs (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key     TEXT NOT NULL,
    value   TEXT NOT NULL,
    PRIMARY KEY (user_id, key)
  );
  `,

  // 7: alerts for administrators, and apps an administrator stopped on purpose
  `
  CREATE TABLE alerts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    -- what the alert is about, e.g. "drive.failing:WD-123"; one open alert per key
    key         TEXT NOT NULL,
    level       TEXT NOT NULL CHECK (level IN ('critical', 'warning', 'info')),
    title       TEXT NOT NULL,
    message     TEXT NOT NULL,
    -- the desktop tool that deals with it (storage, apps, settings), if any
    tool        TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
    dismissed_at TEXT,
    resolved_at TEXT
  );
  CREATE UNIQUE INDEX alerts_open ON alerts (key) WHERE resolved_at IS NULL;
  ALTER TABLE apps ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0;
  `,
];

/** Small helpers for the settings table. */
export function getSetting(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSetting(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value,
  );
}

/** Runs fn inside a transaction (synchronous; node:sqlite is synchronous). */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export type Db = DatabaseSync;

export function openDatabase(dataDir: string): Db {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'hornbillos.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  const current = row.user_version;
  for (let i = current; i < migrations.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(migrations[i]!);
      db.exec(`PRAGMA user_version = ${i + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Database migration ${i + 1} failed`, { cause: err });
    }
  }
}
