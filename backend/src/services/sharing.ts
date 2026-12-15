import type { FastifyBaseLogger } from 'fastify';
import type { SessionUser } from '../auth/sessions.ts';
import { getSetting, setSetting, type Db } from '../db/database.ts';
import type { Helper } from '../helper/client.ts';
import type { ActivityLog } from './activity.ts';
import type { FolderService } from './folders.ts';
import type { SettingsService } from './settings.ts';

export interface Connection {
  username: string;
  machine: string;
  shares: string[];
}

/** How people reach the server: by name, and by address as a fallback. */
export interface ConnectInfo {
  enabled: boolean;
  hostname: string;
  addresses: string[];
}

export interface SharingStatus extends ConnectInfo {
  /** Samba is installed on the server. */
  installed: boolean;
  /** Samba is running (sharing is on and storage is set up). */
  running: boolean;
  connections: Connection[];
  /** The last attempt to apply the settings failed; in plain words. */
  problem: string | null;
}

const ENABLED = 'sharing.enabled';

/**
 * Network sharing (SMB). The Samba configuration is derived from the folders
 * and rewritten, through the helper, whenever something that affects it
 * changes. Changes close together are applied once.
 */
export class SharingService {
  private readonly db: Db;
  private readonly helper: Helper;
  private readonly folders: FolderService;
  private readonly settings: SettingsService;
  private readonly activity: ActivityLog;
  private readonly log: FastifyBaseLogger;
  private readonly addresses: () => string[];
  private readonly delayMs: number;

  private timer: NodeJS.Timeout | null = null;
  private queue: Promise<void> = Promise.resolve();
  private waiting: (() => void)[] = [];
  private problem: string | null = null;

  constructor(
    deps: {
      db: Db;
      helper: Helper;
      folders: FolderService;
      settings: SettingsService;
      activity: ActivityLog;
      addresses: () => string[];
    },
    log: FastifyBaseLogger,
    delayMs = 500,
  ) {
    this.db = deps.db;
    this.helper = deps.helper;
    this.folders = deps.folders;
    this.settings = deps.settings;
    this.activity = deps.activity;
    this.addresses = deps.addresses;
    this.log = log;
    this.delayMs = delayMs;
    this.folders.onSharesChanged = () => this.schedule();
  }

  /** On unless an administrator switched it off. */
  enabled(): boolean {
    return getSetting(this.db, ENABLED) !== '0';
  }

  /** Applies the configuration soon; several calls close together apply it once. */
  schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      const done = this.waiting;
      this.waiting = [];
      this.queue = this.queue
        .then(() => this.apply())
        .finally(() => done.forEach((resolve) => resolve()));
    }, this.delayMs);
    this.timer.unref?.();
  }

  /** Resolves once everything scheduled so far has been applied (for tests and shutdown). */
  idle(): Promise<void> {
    if (!this.timer) return this.queue;
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  private async apply(): Promise<void> {
    try {
      const { hostname } = await this.settings.get();
      const { shares, personal } = this.folders.networkShares();
      await this.helper.call('sharing.apply', { enabled: this.enabled(), hostname, shares, personal }, 60_000);
      this.problem = null;
    } catch (err) {
      this.problem = `Network sharing could not be updated: ${err instanceof Error ? err.message : String(err)}`;
      this.log.warn({ err }, 'Could not apply sharing settings');
    }
  }

  async setEnabled(enabled: boolean, actor: SessionUser): Promise<SharingStatus> {
    if (enabled !== this.enabled()) {
      setSetting(this.db, ENABLED, enabled ? '1' : '0');
      this.activity.record(actor, enabled ? 'Turned on network sharing' : 'Turned off network sharing');
    }
    this.schedule();
    await this.idle();
    return this.status();
  }

  async connectInfo(): Promise<ConnectInfo> {
    const { hostname } = await this.settings.get();
    return { enabled: this.enabled(), hostname, addresses: this.addresses() };
  }

  async status(): Promise<SharingStatus> {
    const [info, state] = await Promise.all([
      this.connectInfo(),
      this.helper.call<{ installed: boolean; running: boolean; connections: Connection[] }>('sharing.status'),
    ]);
    return { ...info, ...state, problem: this.problem };
  }
}
