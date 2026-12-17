import type { FastifyBaseLogger } from 'fastify';
import type { SessionUser } from '../auth/sessions.ts';
import { getSetting, setSetting, type Db } from '../db/database.ts';
import type { ActivityLog } from './activity.ts';
import { badRequest, notFound } from './errors.ts';
import { sendEmail, sendNtfy, type EmailSettings, type NtfySettings } from './notify.ts';

export type AlertLevel = 'critical' | 'warning' | 'info';

/** What a check reports. The key says what it is about; one open alert per key. */
export interface AlertInput {
  key: string;
  level: AlertLevel;
  title: string;
  message: string;
  /** The desktop tool that deals with it: storage, apps or settings. */
  tool?: string | null;
}

export interface Alert extends Required<AlertInput> {
  id: number;
  createdAt: string;
  updatedAt: string;
  dismissed: boolean;
  resolvedAt: string | null;
}

export interface AlertChannels {
  /** Only alerts at least this serious are sent by email or ntfy. */
  minLevel: AlertLevel;
  email: EmailSettings | null;
  ntfy: NtfySettings | null;
}

/** As the UI sees the settings: secrets are never sent back, only whether one is set. */
export interface AlertChannelsView {
  minLevel: AlertLevel;
  email: (Omit<EmailSettings, 'password'> & { hasPassword: boolean }) | null;
  ntfy: (Omit<NtfySettings, 'token'> & { hasToken: boolean }) | null;
}

const RANK: Record<AlertLevel, number> = { info: 0, warning: 1, critical: 2 };
const CHANNELS_KEY = 'alerts.channels';
const DEFAULT_CHANNELS: AlertChannels = { minLevel: 'warning', email: null, ntfy: null };

interface AlertRow {
  id: number;
  key: string;
  level: AlertLevel;
  title: string;
  message: string;
  tool: string | null;
  created_at: string;
  updated_at: string;
  dismissed_at: string | null;
  resolved_at: string | null;
}

const iso = (sqlite: string) => `${sqlite.replace(' ', 'T')}Z`;
const toAlert = (r: AlertRow): Alert => ({
  id: r.id,
  key: r.key,
  level: r.level,
  title: r.title,
  message: r.message,
  tool: r.tool,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  dismissed: r.dismissed_at !== null,
  resolvedAt: r.resolved_at ? iso(r.resolved_at) : null,
});

/**
 * Problems an administrator should know about. Checks raise an alert when a
 * problem appears and clear it when it goes away; a new or worse problem is
 * also sent by email and ntfy when those are set up.
 */
export class AlertService {
  private readonly db: Db;
  private readonly activity: ActivityLog;
  private readonly log: FastifyBaseLogger;
  /** Where the server's own page is, for links in emails and notifications. */
  private readonly link: () => string | null;

  constructor(deps: { db: Db; activity: ActivityLog; link: () => string | null }, log: FastifyBaseLogger) {
    this.db = deps.db;
    this.activity = deps.activity;
    this.link = deps.link;
    this.log = log;
  }

  /** Open alerts, worst first, and the last few that cleared. */
  list(): { active: Alert[]; recent: Alert[] } {
    const active = (
      this.db.prepare('SELECT * FROM alerts WHERE resolved_at IS NULL').all() as unknown as AlertRow[]
    ).map(toAlert);
    active.sort((a, b) => RANK[b.level] - RANK[a.level] || b.updatedAt.localeCompare(a.updatedAt));
    const recent = (
      this.db
        .prepare('SELECT * FROM alerts WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC, id DESC LIMIT 20')
        .all() as unknown as AlertRow[]
    ).map(toAlert);
    return { active, recent };
  }

  /** Raises or updates an alert. Returns true when it is new or got worse. */
  raise(input: AlertInput): boolean {
    const open = this.db.prepare('SELECT * FROM alerts WHERE key = ? AND resolved_at IS NULL').get(input.key) as
      | AlertRow
      | undefined;
    const tool = input.tool ?? null;
    if (!open) {
      this.db
        .prepare('INSERT INTO alerts (key, level, title, message, tool) VALUES (?, ?, ?, ?, ?)')
        .run(input.key, input.level, input.title, input.message, tool);
      if (input.level !== 'info') this.activity.record(null, `${input.title}. ${input.message}`);
      void this.send(input);
      return true;
    }
    const worse = RANK[input.level] > RANK[open.level];
    if (open.level === input.level && open.title === input.title && open.message === input.message && open.tool === tool) {
      return false;
    }
    // A problem that got worse shows again, even if it was dismissed.
    this.db
      .prepare(
        `UPDATE alerts SET level = ?, title = ?, message = ?, tool = ?, updated_at = datetime('now')${worse ? ', dismissed_at = NULL' : ''} WHERE id = ?`,
      )
      .run(input.level, input.title, input.message, tool, open.id);
    if (worse) {
      this.activity.record(null, `${input.title}. ${input.message}`);
      void this.send(input);
    }
    return worse;
  }

  isOpen(key: string): boolean {
    return this.db.prepare('SELECT 1 FROM alerts WHERE key = ? AND resolved_at IS NULL').get(key) !== undefined;
  }

  clear(key: string): void {
    this.db.prepare("UPDATE alerts SET resolved_at = datetime('now') WHERE key = ? AND resolved_at IS NULL").run(key);
  }

  /**
   * Makes the open alerts whose key starts with [prefix] match what a check
   * found: raises the ones in [current], clears the rest.
   */
  sync(prefix: string, current: AlertInput[]): void {
    for (const alert of current) this.raise(alert);
    const keep = new Set(current.map((a) => a.key));
    const open = this.db
      .prepare("SELECT key FROM alerts WHERE resolved_at IS NULL AND substr(key, 1, length(?)) = ?")
      .all(prefix, prefix) as { key: string }[];
    for (const { key } of open) if (!keep.has(key)) this.clear(key);
  }

  /** Hides an alert from the tray until the problem gets worse or comes back. */
  dismiss(id: number): void {
    const res = this.db
      .prepare("UPDATE alerts SET dismissed_at = datetime('now') WHERE id = ? AND resolved_at IS NULL")
      .run(id);
    if (res.changes === 0) throw notFound('Alert not found.');
  }

  // ---- email and ntfy ---------------------------------------------------------

  channels(): AlertChannels {
    const raw = getSetting(this.db, CHANNELS_KEY);
    if (!raw) return DEFAULT_CHANNELS;
    try {
      return { ...DEFAULT_CHANNELS, ...(JSON.parse(raw) as Partial<AlertChannels>) };
    } catch {
      return DEFAULT_CHANNELS;
    }
  }

  channelsView(): AlertChannelsView {
    const { minLevel, email, ntfy } = this.channels();
    return {
      minLevel,
      email: email && { ...omit(email, 'password'), hasPassword: email.password !== '' },
      ntfy: ntfy && { ...omit(ntfy, 'token'), hasToken: ntfy.token !== '' },
    };
  }

  /**
   * Saves the settings. A password or token left out keeps the saved one, so the
   * UI never needs to know it.
   */
  setChannels(next: {
    minLevel: AlertLevel;
    email: (Omit<EmailSettings, 'password'> & { password?: string }) | null;
    ntfy: (Omit<NtfySettings, 'token'> & { token?: string }) | null;
  }, actor: SessionUser): AlertChannelsView {
    const current = this.channels();
    const email = next.email && { ...next.email, password: next.email.password ?? current.email?.password ?? '' };
    const ntfy = next.ntfy && { ...next.ntfy, token: next.ntfy.token ?? current.ntfy?.token ?? '' };
    if (email && email.security === 'none' && email.username) {
      throw badRequest('insecure_email', 'Sending a password without encryption is not allowed. Choose TLS or STARTTLS.');
    }
    setSetting(this.db, CHANNELS_KEY, JSON.stringify({ minLevel: next.minLevel, email, ntfy }));
    this.activity.record(actor, 'Changed how alerts are sent');
    return this.channelsView();
  }

  /** Sends a test through one channel; throws with what went wrong. */
  async test(channel: 'email' | 'ntfy'): Promise<void> {
    const settings = this.channels();
    const message = {
      level: 'info' as const,
      title: 'HornbillOS test alert',
      message: 'Alerts from your server will arrive like this.',
      link: this.link(),
    };
    if (channel === 'email') {
      if (!settings.email) throw badRequest('not_set_up', 'Email is not set up.');
      await sendEmail(settings.email, message);
    } else {
      if (!settings.ntfy) throw badRequest('not_set_up', 'ntfy is not set up.');
      await sendNtfy(settings.ntfy, message);
    }
  }

  private async send(alert: AlertInput): Promise<void> {
    const settings = this.channels();
    if (RANK[alert.level] < RANK[settings.minLevel]) return;
    const message = { level: alert.level, title: alert.title, message: alert.message, link: this.link() };
    const sends: Promise<void>[] = [];
    if (settings.email) sends.push(sendEmail(settings.email, message));
    if (settings.ntfy) sends.push(sendNtfy(settings.ntfy, message));
    for (const result of await Promise.allSettled(sends)) {
      if (result.status === 'rejected') this.log.warn({ err: result.reason }, 'Could not send an alert');
    }
  }
}

function omit<T extends object, K extends keyof T>(obj: T, key: K): Omit<T, K> {
  const { [key]: _, ...rest } = obj;
  return rest;
}
