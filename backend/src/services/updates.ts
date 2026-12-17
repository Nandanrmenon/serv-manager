import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyBaseLogger } from 'fastify';
import type { SessionUser } from '../auth/sessions.ts';
import { getSetting, setSetting, type Db } from '../db/database.ts';
import type { Helper } from '../helper/client.ts';
import { PRODUCT_VERSION } from '../version.ts';
import type { ActivityLog } from './activity.ts';
import type { AlertService } from './alerts.ts';
import { AppError, badRequest, conflict } from './errors.ts';

/** hornbillos-update.json: what a release offers. Signed with the release key. */
export interface UpdateManifest {
  version: string;
  /** File name of the bundle next to the manifest, e.g. hornbillos-0.2.0.tar.gz. */
  bundle: string;
  sha256: string;
  size: number;
  /** Release notes, plain text. */
  notes: string;
  published: string;
}

/** What the helper reports about the last update it ran (it outlives this process). */
export interface InstallStatus {
  state: 'idle' | 'running' | 'done' | 'failed';
  from: string | null;
  to: string | null;
  /** What happened, in plain words. */
  message: string | null;
  finishedAt: string | null;
}

export interface UpdateState {
  current: string;
  /** This server has the key that checks updates; without it, updates are off. */
  configured: boolean;
  available: Omit<UpdateManifest, 'bundle' | 'sha256'> | null;
  lastCheck: string | null;
  checkError: string | null;
  /** downloading happens here; running/done/failed come from the helper. */
  install: InstallStatus | { state: 'downloading'; to: string; percent: number | null };
  /** Ubuntu installed updates that need a restart (it installs security fixes by itself). */
  restart: { needed: boolean; packages: string[] };
}

export const MANIFEST = 'hornbillos-update.json';
export const BUNDLE_NAME = /^hornbillos-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.tar\.gz$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const HOUR = 3_600_000;

/** Semantic version order: 1.2.10 > 1.2.9, and 1.0.0 > 1.0.0-beta.1. */
export function compareVersions(a: string, b: string): number {
  const [coreA = '', preA] = a.split(/-(.*)/s);
  const [coreB = '', preB] = b.split(/-(.*)/s);
  const pa = coreA.split('.').map(Number);
  const pb = coreB.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  if (preA === preB) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  return preA.localeCompare(preB, 'en', { numeric: true });
}

/** Checks the signature and the fields; throws with a sentence on any problem. */
export function verifyManifest(raw: Buffer, signature: string, publicKey: crypto.KeyObject): UpdateManifest {
  const sig = Buffer.from(signature.trim(), 'base64');
  if (sig.length !== 64 || !crypto.verify(null, raw, publicKey, sig)) {
    throw badRequest('bad_signature', 'The update is not signed by HornbillOS, so it was not used.');
  }
  let m: Partial<UpdateManifest>;
  try {
    m = JSON.parse(raw.toString('utf8')) as Partial<UpdateManifest>;
  } catch {
    throw badRequest('bad_manifest', 'The update description could not be read.');
  }
  if (
    typeof m.version !== 'string' || !VERSION.test(m.version) ||
    typeof m.bundle !== 'string' || !BUNDLE_NAME.test(m.bundle) ||
    typeof m.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(m.sha256) ||
    typeof m.size !== 'number' || !Number.isInteger(m.size) || m.size <= 0 || m.size > 2 ** 31
  ) {
    throw badRequest('bad_manifest', 'The update description is not valid.');
  }
  return {
    version: m.version,
    bundle: m.bundle,
    sha256: m.sha256,
    size: m.size,
    notes: typeof m.notes === 'string' ? m.notes.slice(0, 20_000) : '',
    published: typeof m.published === 'string' ? m.published : '',
  };
}

/**
 * HornbillOS updates: checked twice a day, installed only when an administrator
 * chooses. This process downloads and checks the update; the root helper checks
 * it again and installs it in a separate system job (it restarts this process),
 * keeping the previous version and putting it back if the new one does not start.
 */
export class UpdateService {
  private readonly db: Db;
  private readonly helper: Helper;
  private readonly activity: ActivityLog;
  private readonly log: FastifyBaseLogger;
  private readonly baseUrl: string;
  private readonly keyFile: string;
  private readonly inbox: string;
  private readonly mock: boolean;
  private alerts: AlertService | null = null;

  private manifest: UpdateManifest | null = null;
  private checkError: string | null = null;
  private downloading: { to: string; percent: number | null } | null = null;
  private restart = { needed: false, packages: [] as string[] };
  private timers: NodeJS.Timeout[] = [];

  constructor(
    deps: { db: Db; helper: Helper; activity: ActivityLog; dataDir: string; updateUrl: string; keyFile: string; mock: boolean },
    log: FastifyBaseLogger,
  ) {
    this.db = deps.db;
    this.helper = deps.helper;
    this.activity = deps.activity;
    this.log = log;
    this.baseUrl = deps.updateUrl.endsWith('/') ? deps.updateUrl : `${deps.updateUrl}/`;
    this.keyFile = deps.keyFile;
    this.inbox = path.join(deps.dataDir, 'updates');
    this.mock = deps.mock;
    const saved = getSetting(this.db, 'updates.available');
    if (saved) {
      try {
        this.manifest = JSON.parse(saved) as UpdateManifest;
      } catch {
        this.manifest = null;
      }
    }
  }

  /** Alerts are made after this service; they are told about each other here. */
  useAlerts(alerts: AlertService): void {
    this.alerts = alerts;
  }

  /** Reports how the last update went, then checks now and every 12 hours. */
  start(): void {
    void this.reportFinished();
    const check = () => void this.check().catch(() => undefined);
    this.timers.push(setTimeout(check, 2 * 60_000).unref(), setInterval(check, 12 * HOUR).unref());
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  private publicKey(): crypto.KeyObject | null {
    try {
      return crypto.createPublicKey(fs.readFileSync(this.keyFile));
    } catch {
      return null;
    }
  }

  /** The version running now. In demo mode a finished pretend update counts. */
  private current(status: InstallStatus): string {
    return this.mock && status.state === 'done' && status.to ? status.to : PRODUCT_VERSION;
  }

  async state(): Promise<UpdateState> {
    const [status, restart] = await Promise.all([this.installStatus(), this.restartStatus()]);
    const current = this.current(status);
    const available = this.manifest && compareVersions(this.manifest.version, current) > 0 ? this.manifest : null;
    return {
      current,
      configured: this.mock || this.publicKey() !== null,
      available: available && {
        version: available.version,
        size: available.size,
        notes: available.notes,
        published: available.published,
      },
      lastCheck: getSetting(this.db, 'updates.lastCheck'),
      checkError: this.checkError,
      install: this.downloading ? { state: 'downloading', ...this.downloading } : status,
      restart,
    };
  }

  private async installStatus(): Promise<InstallStatus> {
    try {
      return await this.helper.call<InstallStatus>('system.updateStatus');
    } catch (err) {
      this.log.warn({ err }, 'Could not read the update status');
      return { state: 'idle', from: null, to: null, message: null, finishedAt: null };
    }
  }

  /** Whether Ubuntu needs a restart; remembered for the alerts. */
  async restartStatus(): Promise<{ needed: boolean; packages: string[] }> {
    try {
      this.restart = await this.helper.call<{ needed: boolean; packages: string[] }>('system.restartNeeded');
    } catch (err) {
      this.log.warn({ err }, 'Could not tell whether a restart is needed');
    }
    return this.restart;
  }

  /** The update on offer, if it is newer than this version. */
  availableVersion(): string | null {
    return this.manifest && compareVersions(this.manifest.version, PRODUCT_VERSION) > 0 ? this.manifest.version : null;
  }

  /** Asks the release page what the latest version is. */
  async check(): Promise<UpdateState> {
    try {
      const manifest = this.mock ? demoManifest() : await this.fetchManifest();
      this.manifest = manifest;
      this.checkError = null;
      setSetting(this.db, 'updates.available', JSON.stringify(manifest));
    } catch (err) {
      this.checkError = err instanceof AppError ? err.message : 'Could not check for updates. Is the server online?';
      this.log.warn({ err }, 'Update check failed');
    }
    setSetting(this.db, 'updates.lastCheck', new Date().toISOString());
    return this.state();
  }

  private async fetchManifest(): Promise<UpdateManifest> {
    const key = this.publicKey();
    if (!key) throw badRequest('not_configured', 'Updates are not set up on this server (no release key).');
    const [raw, sig] = await Promise.all([this.fetch(MANIFEST), this.fetch(`${MANIFEST}.sig`)]);
    return verifyManifest(raw, sig.toString('utf8'), key);
  }

  private async fetch(name: string): Promise<Buffer> {
    let res: Response;
    try {
      res = await fetch(new URL(name, this.baseUrl), { signal: AbortSignal.timeout(30_000), redirect: 'follow' });
    } catch {
      throw badRequest('offline', 'Could not reach the update server. Is the server online?');
    }
    if (res.status === 404) throw badRequest('no_release', 'No HornbillOS release has been published yet.');
    if (!res.ok) throw badRequest('update_server', `The update server answered ${res.status}.`);
    return Buffer.from(await res.arrayBuffer());
  }

  /** Downloads and checks the update, then hands it to the helper to install. */
  async install(actor: SessionUser): Promise<UpdateState> {
    const state = await this.state();
    if (state.install.state === 'running' || this.downloading) throw conflict('busy', 'An update is already being installed.');
    if (!state.available || !this.manifest) throw badRequest('no_update', 'HornbillOS is up to date.');
    const manifest = this.manifest;
    this.downloading = { to: manifest.version, percent: 0 };
    this.activity.record(actor, `Started updating HornbillOS to ${manifest.version}`);
    // The download continues after this request returns; the UI follows state().
    void this.download(manifest).catch((err: unknown) => {
      this.downloading = null;
      const message = err instanceof AppError ? err.message : 'The update could not be downloaded.';
      this.log.warn({ err }, 'Update download failed');
      this.activity.record(null, `HornbillOS was not updated: ${message}`);
      this.alerts?.raise({ key: 'update.failed', level: 'warning', title: 'HornbillOS was not updated', message, tool: 'settings' });
    });
    return this.state();
  }

  private async download(manifest: UpdateManifest): Promise<void> {
    if (!this.mock) {
      fs.mkdirSync(this.inbox, { recursive: true, mode: 0o750 });
      // Only the update being installed is kept.
      for (const name of fs.readdirSync(this.inbox)) fs.rmSync(path.join(this.inbox, name), { force: true });
      const [raw, sig] = await Promise.all([this.fetch(MANIFEST), this.fetch(`${MANIFEST}.sig`)]);
      const key = this.publicKey();
      if (!key) throw badRequest('not_configured', 'Updates are not set up on this server (no release key).');
      // The same signed description that was checked, or a newer one: install what it names.
      const signed = verifyManifest(raw, sig.toString('utf8'), key);
      if (signed.version !== manifest.version) throw badRequest('changed', 'A newer update was published meanwhile. Check again.');
      await this.fetchBundle(signed);
      fs.writeFileSync(path.join(this.inbox, MANIFEST), raw);
      fs.writeFileSync(path.join(this.inbox, `${MANIFEST}.sig`), sig);
    }
    this.downloading = null;
    await this.helper.call('system.update', { version: manifest.version }, 120_000);
  }

  private async fetchBundle(m: UpdateManifest): Promise<void> {
    let res: Response;
    try {
      res = await fetch(new URL(m.bundle, this.baseUrl), { signal: AbortSignal.timeout(30 * 60_000), redirect: 'follow' });
    } catch {
      throw badRequest('offline', 'Could not reach the update server. Is the server online?');
    }
    if (!res.ok || !res.body) throw badRequest('update_server', `The update could not be downloaded (${res.status}).`);
    const file = path.join(this.inbox, m.bundle);
    const hash = crypto.createHash('sha256');
    let received = 0;
    const counter = new TransformCounter((chunk) => {
      received += chunk.length;
      if (received > m.size) throw badRequest('bad_download', 'The download is bigger than the update should be.');
      hash.update(chunk);
      this.downloading = { to: m.version, percent: Math.floor((received / m.size) * 100) };
    });
    await pipeline(Readable.fromWeb(res.body as never), counter, fs.createWriteStream(`${file}.part`, { mode: 0o640 }));
    if (received !== m.size || hash.digest('hex') !== m.sha256) {
      fs.rmSync(`${file}.part`, { force: true });
      throw badRequest('bad_download', 'The download was damaged. Try again.');
    }
    fs.renameSync(`${file}.part`, file);
  }

  /** After a restart: say in the activity log and alerts how the last update went. */
  async reportFinished(): Promise<void> {
    const status = await this.installStatus();
    if ((status.state !== 'done' && status.state !== 'failed') || !status.finishedAt) return;
    if (getSetting(this.db, 'updates.reported') === status.finishedAt) return;
    setSetting(this.db, 'updates.reported', status.finishedAt);
    if (status.state === 'done') {
      this.activity.record(null, `HornbillOS was updated to ${status.to}`);
      this.alerts?.clear('update.failed');
    } else {
      const message = status.message ?? `The update to ${status.to} did not work, and ${status.from} was put back.`;
      this.activity.record(null, message);
      this.alerts?.raise({ key: 'update.failed', level: 'warning', title: 'HornbillOS was not updated', message, tool: 'settings' });
    }
  }
}

/** A pass-through stream that sees each chunk (and may throw to stop). */
class TransformCounter extends Transform {
  private readonly onChunk: (chunk: Buffer) => void;
  constructor(onChunk: (chunk: Buffer) => void) {
    super();
    this.onChunk = onChunk;
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, done: (err?: Error | null, data?: Buffer) => void): void {
    try {
      this.onChunk(chunk);
      done(null, chunk);
    } catch (err) {
      done(err as Error);
    }
  }
}

/** Demo mode: a pretend newer release, so the Updates screen can be worked on. */
function demoManifest(): UpdateManifest {
  const [major = 0, minor = 0] = PRODUCT_VERSION.split('.').map(Number);
  return {
    version: `${major}.${minor + 1}.0`,
    bundle: `hornbillos-${major}.${minor + 1}.0.tar.gz`,
    sha256: '0'.repeat(64),
    size: 48_000_000,
    notes: 'Alerts in the taskbar, by email and on your phone.\nHornbillOS updates from Settings.\nFixes for storage recovery.',
    published: new Date().toISOString(),
  };
}
