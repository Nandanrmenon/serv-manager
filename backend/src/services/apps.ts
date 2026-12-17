import type { FastifyBaseLogger } from 'fastify';
import type { SessionUser } from '../auth/sessions.ts';
import type { CatalogApp } from '../apps/catalog.ts';
import type { Db } from '../db/database.ts';
import type { Helper } from '../helper/client.ts';
import type { ActivityLog } from './activity.ts';
import { AppError, badRequest, conflict, notFound } from './errors.ts';
import type { FolderService } from './folders.ts';
import type { Job, JobHandle, JobRunner } from './jobs.ts';
import type { SettingsService } from './settings.ts';

export type RunState = 'running' | 'stopped' | 'partial' | 'missing';

/** Values as the UI sends them: ports as numbers, folders as folder ids. */
export type SettingValues = Record<string, number>;

export interface InstalledApp {
  status: 'installing' | 'ready' | 'broken';
  run: RunState;
  version: string | null;
  settings: SettingValues;
  /** The folders the app uses, by setting key: id and current name. */
  folders: Record<string, { id: number; name: string } | null>;
  /** The port the app's own page is on, if it has one. */
  webPort: number | null;
  error: string | null;
  /** The catalog has a different (newer) version than the one installed. */
  updateAvailable: boolean;
  /** The version before the last update can be brought back. */
  canUndo: boolean;
  /** An administrator stopped it; not running is expected. */
  stoppedOnPurpose: boolean;
}

export interface AppView extends CatalogApp {
  installed: InstalledApp | null;
}

export interface AppsOverview {
  apps: AppView[];
  storageReady: boolean;
  /** Docker is installed (it is added with the first Docker app). */
  docker: boolean;
}

interface AppRow {
  id: string;
  settings: string;
  status: InstalledApp['status'];
  version: string | null;
  error: string | null;
  stopped: number;
}

interface HelperStatus {
  docker: boolean;
  apps: Record<string, { state: RunState; version: string | null; canUndo: boolean }>;
}

/**
 * Ports apps may never take: the panel, sharing and discovery, DNS, SSH.
 * (Ports below 1024 are refused anyway.)
 */
const RESERVED_PORTS = new Set([3702, 5353, 5357, 8080]);

const MINUTE = 60_000;
const JOB_KIND = 'apps';

export interface AppTiming {
  /** Wait after starting before the first health check. */
  settleMs: number;
  pollMs: number;
  /** Give up waiting for the app to be running after this long. */
  healthTimeoutMs: number;
}

const DEFAULT_TIMING: AppTiming = { settleMs: 10_000, pollMs: 3_000, healthTimeoutMs: 3 * MINUTE };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The App Store. Installing, changing, updating and removing apps are
 * background jobs, one at a time. Apps never update by themselves: an
 * installed app keeps its version until an administrator chooses Update, and
 * an update that does not come up is undone automatically.
 */
export class AppService {
  private readonly db: Db;
  private readonly helper: Helper;
  private readonly jobs: JobRunner;
  private readonly folders: FolderService;
  private readonly settings: SettingsService;
  private readonly activity: ActivityLog;
  private readonly catalog: Map<string, CatalogApp>;
  private readonly log: FastifyBaseLogger;
  private readonly timing: AppTiming;
  private readonly apiPort: number;

  constructor(
    deps: {
      db: Db;
      helper: Helper;
      jobs: JobRunner;
      folders: FolderService;
      settings: SettingsService;
      activity: ActivityLog;
      catalog: Map<string, CatalogApp>;
      apiPort: number;
    },
    log: FastifyBaseLogger,
    timing: Partial<AppTiming> = {},
  ) {
    this.db = deps.db;
    this.helper = deps.helper;
    this.jobs = deps.jobs;
    this.folders = deps.folders;
    this.settings = deps.settings;
    this.activity = deps.activity;
    this.catalog = deps.catalog;
    this.apiPort = deps.apiPort;
    this.log = log;
    this.timing = { ...DEFAULT_TIMING, ...timing };

    // Work cannot survive a restart of the API.
    this.db
      .prepare("UPDATE apps SET status = 'broken', error = 'Interrupted because HornbillOS restarted. Try again.' WHERE status = 'installing'")
      .run();
    this.folders.appsUsingFolder = (folderId) => this.appsUsingFolder(folderId);
    this.folders.onFolderRenamed = (folderId) => this.folderRenamed(folderId);
  }

  // ---- reading -------------------------------------------------------------

  private rows(): AppRow[] {
    return this.db.prepare('SELECT id, settings, status, version, error, stopped FROM apps ORDER BY id').all() as unknown as AppRow[];
  }

  private row(id: string): AppRow | null {
    return (this.db.prepare('SELECT id, settings, status, version, error, stopped FROM apps WHERE id = ?').get(id) as AppRow | undefined) ?? null;
  }

  private app(id: string): CatalogApp {
    return this.catalog.get(id) ?? (() => {
      throw notFound('There is no app with that name.');
    })();
  }

  /** An app is being installed, changed, updated or removed. */
  busy(): boolean {
    return this.jobs.active([JOB_KIND]) !== null;
  }

  /** Starting an app, for whatever reason, means it should be running again. */
  private async startApp(id: string): Promise<void> {
    await this.helper.call('apps.start', { id }, 20 * MINUTE);
    this.db.prepare('UPDATE apps SET stopped = 0 WHERE id = ?').run(id);
  }

  private installedRow(id: string): AppRow {
    return this.row(id) ?? (() => {
      throw notFound(`${this.app(id).name} is not installed.`);
    })();
  }

  private folderNames(): Map<number, string> {
    const rows = this.db.prepare("SELECT id, name FROM folders WHERE kind = 'shared'").all() as { id: number; name: string }[];
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private webPort(app: CatalogApp, settings: SettingValues): number | null {
    if (!app.web) return null;
    return app.web.fixedPort ?? (app.web.portSetting ? (settings[app.web.portSetting] ?? null) : null);
  }

  async list(): Promise<AppsOverview> {
    const rows = this.rows();
    const [storageReady, status] = await Promise.all([
      this.folders.storageReady().catch(() => false),
      this.helper
        .call<HelperStatus>('apps.status', { ids: rows.map((r) => r.id) })
        .catch((err: unknown): HelperStatus => {
          this.log.warn({ err }, 'Could not read app status');
          return { docker: false, apps: {} };
        }),
    ]);
    const names = this.folderNames();
    const byId = new Map(rows.map((r) => [r.id, r]));
    const apps = [...this.catalog.values()].map((app): AppView => {
      const row = byId.get(app.id);
      if (!row) return { ...app, installed: null };
      const settings = JSON.parse(row.settings) as SettingValues;
      const live = status.apps[app.id];
      const folders: InstalledApp['folders'] = {};
      for (const s of app.settings) {
        if (s.type === 'folder') {
          const id = settings[s.key];
          folders[s.key] = id !== undefined && names.has(id) ? { id, name: names.get(id)! } : null;
        }
      }
      const version = live?.version ?? row.version;
      return {
        ...app,
        installed: {
          status: row.status,
          run: live?.state ?? 'missing',
          version,
          settings,
          folders,
          webPort: this.webPort(app, settings),
          error: row.error,
          updateAvailable: row.status !== 'installing' && app.version !== null && version !== null && version !== app.version,
          canUndo: live?.canUndo ?? false,
          stoppedOnPurpose: row.stopped === 1,
        },
      };
    });
    return { apps, storageReady, docker: status.docker };
  }

  async view(id: string): Promise<AppView> {
    return (await this.list()).apps.find((a) => a.id === id)!;
  }

  /** Names of installed apps that use a folder (it cannot be deleted while they do). */
  appsUsingFolder(folderId: number): string[] {
    return this.rows()
      .filter((row) => {
        const app = this.catalog.get(row.id);
        const values = JSON.parse(row.settings) as SettingValues;
        return app?.settings.some((s) => s.type === 'folder' && values[s.key] === folderId);
      })
      .map((row) => this.catalog.get(row.id)!.name);
  }

  // ---- settings ------------------------------------------------------------

  /** Ports used by installed apps other than [except]. */
  private portsInUse(except: string): Map<number, string> {
    const used = new Map<number, string>();
    for (const row of this.rows()) {
      if (row.id === except) continue;
      const app = this.catalog.get(row.id);
      if (!app) continue;
      const values = JSON.parse(row.settings) as SettingValues;
      for (const port of app.fixedPorts) used.set(port, app.name);
      if (app.web?.fixedPort) used.set(app.web.fixedPort, app.name);
      for (const s of app.settings) if (s.type === 'port' && values[s.key] !== undefined) used.set(values[s.key]!, app.name);
    }
    return used;
  }

  /** Fills in defaults and checks every value; returns what to store. */
  private resolveSettings(app: CatalogApp, given: Record<string, unknown>): SettingValues {
    const known = new Set(app.settings.filter((s) => s.type !== 'secret').map((s) => s.key));
    for (const key of Object.keys(given)) {
      if (!known.has(key)) throw badRequest('invalid_setting', `${app.name} has no setting "${key}".`);
    }
    const used = this.portsInUse(app.id);
    for (const port of [...app.fixedPorts, ...(app.web?.fixedPort ? [app.web.fixedPort] : [])]) {
      if (used.has(port)) throw conflict('port_in_use', `${app.name} needs port ${port}, which ${used.get(port)} already uses.`);
    }

    const names = this.folderNames();
    const values: SettingValues = {};
    const mine = new Set<number>();
    for (const s of app.settings) {
      if (s.type === 'secret') continue;
      const raw = given[s.key];
      if (s.type === 'port') {
        const port = raw === undefined ? s.default : raw;
        if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) {
          throw badRequest('invalid_setting', `${s.label}: choose a number from 1024 to 65535.`);
        }
        if (RESERVED_PORTS.has(port) || port === this.apiPort) {
          throw badRequest('invalid_setting', `${s.label}: port ${port} is used by HornbillOS. Choose another.`);
        }
        if (used.has(port)) throw conflict('port_in_use', `${s.label}: port ${port} is already used by ${used.get(port)}.`);
        if (mine.has(port) || app.fixedPorts.includes(port)) throw badRequest('invalid_setting', `${s.label}: port ${port} is used twice.`);
        mine.add(port);
        values[s.key] = port;
      } else {
        let id = raw;
        if (id === undefined && s.default) {
          id = [...names].find(([, name]) => name.toLowerCase() === s.default!.toLowerCase())?.[0];
        }
        if (typeof id !== 'number' || !names.has(id)) {
          throw badRequest('invalid_setting', `${s.label}: choose one of your folders.`);
        }
        values[s.key] = id;
      }
    }
    return values;
  }

  /** Values as the helper takes them: folders by id and current name. */
  private helperSettings(app: CatalogApp, values: SettingValues): Record<string, unknown> {
    const names = this.folderNames();
    const out: Record<string, unknown> = {};
    for (const s of app.settings) {
      if (s.type === 'port') out[s.key] = values[s.key];
      if (s.type === 'folder') {
        const id = values[s.key]!;
        const name = names.get(id);
        if (!name) throw conflict('folder_missing', `The folder ${app.name} used no longer exists. Choose another in its settings.`);
        out[s.key] = { id, name };
      }
    }
    return out;
  }

  private async requireStorageFor(app: CatalogApp): Promise<void> {
    if (app.needsStorage && !(await this.folders.storageReady())) {
      throw conflict('no_storage', `${app.name} keeps its data on your storage drives. Set up storage first.`);
    }
  }

  // ---- steps -----------------------------------------------------------------

  private async configure(app: CatalogApp, values: SettingValues, update = false): Promise<string | null> {
    const { timezone } = await this.settings.get();
    const result = await this.helper.call<{ version?: string | null }>(
      'apps.configure',
      { id: app.id, settings: this.helperSettings(app, values), timezone, update },
      2 * MINUTE,
    );
    return result.version ?? null;
  }

  /** Waits until the app has been running steadily; throws if it does not come up. */
  private async waitHealthy(app: CatalogApp, job: JobHandle, progress: number): Promise<void> {
    job.update(progress, `Starting ${app.name}…`);
    await sleep(this.timing.settleMs);
    const deadline = Date.now() + this.timing.healthTimeoutMs;
    let good = 0;
    let last: RunState = 'missing';
    while (Date.now() < deadline) {
      const status = await this.helper.call<HelperStatus>('apps.status', { ids: [app.id] });
      last = status.apps[app.id]?.state ?? 'missing';
      good = last === 'running' ? good + 1 : 0;
      if (good >= 2) return;
      await sleep(this.timing.pollMs);
    }
    throw new AppError(
      500,
      'not_running',
      last === 'partial'
        ? `Part of ${app.name} keeps stopping. Its log may say why.`
        : `${app.name} did not start. Its log may say why.`,
    );
  }

  private setStatus(id: string, status: AppRow['status'], error: string | null, version?: string | null): void {
    if (version === undefined) {
      this.db.prepare("UPDATE apps SET status = ?, error = ?, updated_at = datetime('now') WHERE id = ?").run(status, error, id);
    } else {
      this.db
        .prepare("UPDATE apps SET status = ?, error = ?, version = ?, updated_at = datetime('now') WHERE id = ?")
        .run(status, error, version, id);
    }
  }

  private startJob(title: string, actor: SessionUser, work: (job: JobHandle) => Promise<void>): Job {
    return this.jobs.start(JOB_KIND, title, actor.id, work);
  }

  private static message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  // ---- changing ----------------------------------------------------------------

  async install(id: string, given: Record<string, unknown>, actor: SessionUser): Promise<Job> {
    const app = this.app(id);
    const existing = this.row(id);
    if (existing && existing.status !== 'broken') throw conflict('installed', `${app.name} is already installed.`);
    await this.requireStorageFor(app);
    const values = this.resolveSettings(app, given);
    this.helperSettings(app, values);

    if (this.jobs.active([JOB_KIND])) throw conflict('busy', 'Another app is being changed. Please wait for it to finish.');
    if (existing) {
      this.db.prepare("UPDATE apps SET settings = ?, status = 'installing', error = NULL WHERE id = ?").run(JSON.stringify(values), id);
    } else {
      this.db.prepare("INSERT INTO apps (id, settings, status) VALUES (?, ?, 'installing')").run(id, JSON.stringify(values));
    }
    const job = this.startJob(`Installing ${app.name}`, actor, async (job) => {
      try {
        job.update(5, app.type === 'docker-compose' ? 'Getting ready (the first app also installs Docker)…' : 'Getting ready…');
        await this.helper.call('apps.prepare', { id }, 30 * MINUTE);
        job.update(25, 'Setting up…');
        const version = await this.configure(app, values);
        job.update(35, `Downloading ${app.name}. This can take a while…`);
        await this.helper.call('apps.pull', { id }, 65 * MINUTE);
        await this.startApp(id);
        await this.waitHealthy(app, job, 85);
        this.setStatus(id, 'ready', null, version ?? app.version);
        this.activity.record(actor, `Installed ${app.name}${app.version ? ` ${app.version}` : ''}`);
      } catch (err) {
        this.setStatus(id, 'broken', `Installing did not finish: ${AppService.message(err)}`);
        throw err;
      }
    });
    return job;
  }

  /** New settings. The installed version stays the same. */
  async reconfigure(id: string, given: Record<string, unknown>, actor: SessionUser): Promise<Job> {
    const app = this.app(id);
    const row = this.installedRow(id);
    if (row.status === 'installing') throw conflict('busy', `${app.name} is still being installed.`);
    const current = JSON.parse(row.settings) as SettingValues;
    const values = this.resolveSettings(app, { ...current, ...given });
    await this.requireStorageFor(app);
    this.helperSettings(app, values);

    return this.startJob(`Changing ${app.name}`, actor, async (job) => {
      try {
        job.update(20, 'Saving settings…');
        await this.configure(app, values);
        this.db.prepare('UPDATE apps SET settings = ? WHERE id = ?').run(JSON.stringify(values), id);
        await this.startApp(id);
        await this.waitHealthy(app, job, 60);
        this.setStatus(id, 'ready', null);
        this.activity.record(actor, `Changed the settings of ${app.name}`);
      } catch (err) {
        this.setStatus(id, 'broken', `The new settings did not work: ${AppService.message(err)}`);
        throw err;
      }
    });
  }

  /**
   * Moves an app to the catalog's version. Its data is snapshotted first; if
   * the new version does not come up, the old one is put back automatically.
   */
  async update(id: string, actor: SessionUser): Promise<Job> {
    const app = this.app(id);
    const row = this.installedRow(id);
    if (app.type !== 'docker-compose' || app.version === null) throw badRequest('no_versions', `${app.name} is updated by Ubuntu.`);
    if (row.status === 'installing') throw conflict('busy', `${app.name} is still being installed.`);
    const status = await this.helper.call<HelperStatus>('apps.status', { ids: [id] });
    const from = status.apps[id]?.version ?? row.version;
    if (from === app.version) throw conflict('up_to_date', `${app.name} is already at version ${app.version}.`);
    await this.requireStorageFor(app);
    const values = JSON.parse(row.settings) as SettingValues;
    this.helperSettings(app, values);

    return this.startJob(`Updating ${app.name} to ${app.version}`, actor, async (job) => {
      job.update(5, 'Keeping a copy of its data, in case the update goes wrong…');
      await this.helper.call('apps.snapshot', { id }, 15 * MINUTE);
      try {
        job.update(20, 'Setting up the new version…');
        const version = await this.configure(app, values, true);
        job.update(30, `Downloading ${app.name} ${app.version}. This can take a while…`);
        await this.helper.call('apps.pull', { id }, 65 * MINUTE);
        await this.startApp(id);
        await this.waitHealthy(app, job, 85);
        this.setStatus(id, 'ready', null, version ?? app.version);
        this.activity.record(actor, `Updated ${app.name} from ${from ?? 'an earlier version'} to ${app.version}`);
      } catch (err) {
        this.log.warn({ err, app: id }, 'Update failed; putting the previous version back');
        job.update(90, `The update did not work. Putting ${from ?? 'the previous version'} back…`);
        try {
          const back = await this.helper.call<{ version: string | null }>('apps.rollback', { id }, 30 * MINUTE);
          await this.waitHealthy(app, job, 95);
          this.setStatus(id, 'ready', null, back.version);
          this.activity.record(actor, `Updating ${app.name} to ${app.version} failed; it was put back to ${back.version ?? 'its previous version'}`);
          throw new AppError(
            500,
            'update_failed',
            `${app.name} ${app.version} did not start (${AppService.message(err)}). ${app.name} ${back.version ?? ''} was put back, with its data as it was before.`,
          );
        } catch (rollbackErr) {
          if (rollbackErr instanceof AppError && rollbackErr.code === 'update_failed') throw rollbackErr;
          this.setStatus(id, 'broken', `The update failed and the previous version could not be started: ${AppService.message(rollbackErr)}`);
          throw rollbackErr;
        }
      }
    });
  }

  /** Puts back the version (and data) from before the last update. */
  async undoUpdate(id: string, actor: SessionUser): Promise<Job> {
    const app = this.app(id);
    this.installedRow(id);
    await this.requireStorageFor(app);
    return this.startJob(`Going back to the previous ${app.name}`, actor, async (job) => {
      job.update(20, 'Putting the previous version and its data back…');
      try {
        const back = await this.helper.call<{ version: string | null }>('apps.rollback', { id }, 30 * MINUTE);
        await this.waitHealthy(app, job, 80);
        this.setStatus(id, 'ready', null, back.version);
        this.activity.record(actor, `Put ${app.name} back to ${back.version ?? 'its previous version'}`);
      } catch (err) {
        this.setStatus(id, 'broken', `Going back did not work: ${AppService.message(err)}`);
        throw err;
      }
    });
  }

  async setRunning(id: string, running: boolean, actor: SessionUser): Promise<AppView> {
    const app = this.app(id);
    const row = this.installedRow(id);
    if (row.status === 'installing') throw conflict('busy', `${app.name} is still being installed.`);
    if (running) await this.requireStorageFor(app);
    if (running) await this.startApp(id);
    else {
      await this.helper.call('apps.stop', { id }, 20 * MINUTE);
      this.db.prepare('UPDATE apps SET stopped = 1 WHERE id = ?').run(id);
    }
    this.activity.record(actor, `${running ? 'Started' : 'Stopped'} ${app.name}`);
    return this.view(id);
  }

  async remove(id: string, deleteData: boolean, actor: SessionUser): Promise<Job> {
    const app = this.app(id);
    this.installedRow(id);
    return this.startJob(`Removing ${app.name}`, actor, async (job) => {
      job.update(20, `Removing ${app.name}…`);
      await this.helper.call('apps.remove', { id, deleteData }, 30 * MINUTE);
      this.db.prepare('DELETE FROM apps WHERE id = ?').run(id);
      this.activity.record(actor, `Removed ${app.name}${deleteData ? ' and its data' : ''}`);
    });
  }

  async appLog(id: string): Promise<string> {
    this.installedRow(id);
    return (await this.helper.call<{ text: string }>('apps.log', { id }, 30_000)).text;
  }

  /** A folder an app uses was renamed: point the app at the new path (same version). */
  private folderRenamed(folderId: number): void {
    for (const row of this.rows()) {
      const app = this.catalog.get(row.id);
      const values = JSON.parse(row.settings) as SettingValues;
      if (!app || row.status === 'installing') continue;
      if (!app.settings.some((s) => s.type === 'folder' && values[s.key] === folderId)) continue;
      void (async () => {
        try {
          await this.configure(app, values);
          await this.startApp(app.id);
        } catch (err) {
          this.log.warn({ err, app: app.id }, 'Could not move an app to a renamed folder');
          this.setStatus(app.id, 'broken', `A folder it uses was renamed and ${app.name} could not be updated: ${AppService.message(err)}`);
        }
      })();
    }
  }
}
