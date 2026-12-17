import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/database.ts';
import { AppError } from './errors.ts';
import { HelperError } from '../helper/client.ts';

export interface Job {
  id: string;
  kind: string;
  title: string;
  status: 'running' | 'succeeded' | 'failed';
  /** 0–100, or null when the length of the work is unknown. */
  progress: number | null;
  message: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface JobHandle {
  update(progress: number | null, message: string): void;
}

interface JobRow {
  id: string;
  kind: string;
  title: string;
  status: Job['status'];
  progress: number | null;
  message: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

const iso = (sqlTime: string | null) => (sqlTime ? `${sqlTime.replace(' ', 'T')}Z` : null);

/**
 * Work that takes longer than a web request (formatting drives, mirroring).
 * The UI starts a job, then polls it for progress. Only one job of each kind
 * runs at a time.
 */
export class JobRunner {
  private readonly db: Db;
  private readonly log: FastifyBaseLogger;

  constructor(db: Db, log: FastifyBaseLogger) {
    this.db = db;
    this.log = log;
    // Jobs cannot survive a restart of the API.
    db.prepare(
      `UPDATE jobs SET status = 'failed', error = 'Interrupted because HornbillOS restarted.', finished_at = datetime('now')
        WHERE status = 'running'`,
    ).run();
  }

  get(id: string): Job | null {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined;
    return row ? toJob(row) : null;
  }

  /** The running job of a kind, if any. */
  active(kinds: string[]): Job | null {
    const placeholders = kinds.map(() => '?').join(',');
    const row = this.db
      .prepare(`SELECT * FROM jobs WHERE status = 'running' AND kind IN (${placeholders}) ORDER BY created_at DESC LIMIT 1`)
      .get(...kinds) as JobRow | undefined;
    return row ? toJob(row) : null;
  }

  start(kind: string, title: string, userId: number | null, work: (job: JobHandle) => Promise<void>): Job {
    if (this.active([kind])) throw new AppError(409, 'busy', 'This is already in progress. Please wait for it to finish.');
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO jobs (id, kind, title, status, progress, message, created_by) VALUES (?, ?, ?, 'running', 0, 'Starting…', ?)")
      .run(id, kind, title, userId);

    const handle: JobHandle = {
      update: (progress, message) => {
        try {
          this.db
            .prepare("UPDATE jobs SET progress = ?, message = ? WHERE id = ? AND status = 'running'")
            .run(progress === null ? null : Math.max(0, Math.min(100, Math.round(progress))), message, id);
        } catch {
          // The API is shutting down.
        }
      },
    };

    // Not awaited: the request returns the job straight away. If the API shuts
    // down first, the database is closed; the job is marked failed at next start.
    const finish = (sql: string, ...args: (string | null)[]) => {
      try {
        this.db.prepare(sql).run(...args);
      } catch (err) {
        this.log.warn({ err, job: kind }, 'Could not record how a job ended');
      }
    };
    void work(handle).then(
      () => finish("UPDATE jobs SET status = 'succeeded', progress = 100, finished_at = datetime('now') WHERE id = ?", id),
      (err: unknown) => {
        const message =
          err instanceof AppError || err instanceof HelperError ? err.message : 'Something went wrong. Check the server logs.';
        this.log.error({ err, job: kind }, 'Job failed');
        finish("UPDATE jobs SET status = 'failed', error = ?, finished_at = datetime('now') WHERE id = ?", message, id);
      },
    );
    return this.get(id)!;
  }
}

function toJob(row: JobRow): Job {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    status: row.status,
    progress: row.progress,
    message: row.message,
    error: row.error,
    createdAt: iso(row.created_at)!,
    finishedAt: iso(row.finished_at),
  };
}
