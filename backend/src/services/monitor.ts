import type { FastifyBaseLogger } from 'fastify';
import type { SystemProvider } from '../system/types.ts';
import type { AlertInput, AlertService } from './alerts.ts';
import type { AppService } from './apps.ts';
import type { StorageService } from './storage.ts';
import type { UpdateService } from './updates.ts';

const MINUTE = 60_000;
const formatSize = (bytes: number) =>
  bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1)} TB` : `${Math.max(0, Math.round(bytes / 1e9))} GB`;

/** Full enough to mention, and full enough that things start to fail. */
const SPACE_WARNING = 0.9;
const SPACE_CRITICAL = 0.97;

function spaceAlert(key: string, what: string, total: number, used: number, tool: string): AlertInput | null {
  if (total <= 0) return null;
  const share = used / total;
  if (share < SPACE_WARNING) return null;
  const free = formatSize(total - used);
  return share >= SPACE_CRITICAL
    ? {
        key,
        level: 'critical',
        title: `${what} is almost full`,
        message: `Only ${free} is left. Saving files and updating apps will soon fail. Delete files you no longer need, or add a drive.`,
        tool,
      }
    : {
        key,
        level: 'warning',
        title: `${what} is getting full`,
        message: `${Math.round(share * 100)}% is used and ${free} is left.`,
        tool,
      };
}

/**
 * Looks at the server every few minutes and keeps the alerts in step: drives,
 * space, the storage check, apps, and updates. A check that cannot run (say the
 * helper is restarting) leaves its alerts as they were.
 */
export class Monitor {
  private readonly alerts: AlertService;
  private readonly storage: StorageService;
  private readonly apps: AppService;
  private readonly updates: UpdateService;
  private readonly system: SystemProvider;
  private readonly log: FastifyBaseLogger;
  private readonly intervalMs: number;
  private timers: NodeJS.Timeout[] = [];
  private running = false;
  /** Apps seen stopped at the last check: an app must be down twice in a row to count. */
  private stoppedBefore = new Set<string>();

  constructor(
    deps: { alerts: AlertService; storage: StorageService; apps: AppService; updates: UpdateService; system: SystemProvider },
    log: FastifyBaseLogger,
    intervalMs = 5 * MINUTE,
  ) {
    this.alerts = deps.alerts;
    this.storage = deps.storage;
    this.apps = deps.apps;
    this.updates = deps.updates;
    this.system = deps.system;
    this.log = log;
    this.intervalMs = intervalMs;
  }

  start(): void {
    const tick = () => void this.checkAll();
    // Give storage and apps a moment to come up after a boot.
    this.timers.push(setTimeout(tick, MINUTE).unref(), setInterval(tick, this.intervalMs).unref());
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  async checkAll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await Promise.all([
        this.guard('storage', () => this.checkStorage()),
        this.guard('system drive', () => this.checkSystemDrive()),
        this.guard('apps', () => this.checkApps()),
        this.guard('updates', () => this.checkUpdates()),
      ]);
    } finally {
      this.running = false;
    }
  }

  private async guard(what: string, check: () => Promise<void>): Promise<void> {
    try {
      await check();
    } catch (err) {
      this.log.warn({ err }, `Could not check ${what} for alerts`);
    }
  }

  async checkStorage(): Promise<void> {
    const { pool, disks } = await this.storage.overview();
    const found: AlertInput[] = [];

    if (pool.state === 'unavailable') {
      found.push({
        key: 'storage.closed',
        level: 'critical',
        title: 'Storage is not open',
        message: pool.missingDevices
          ? 'A storage drive is missing, and your files cannot be reached. Check that every drive is connected.'
          : 'Your files cannot be reached. Open Storage to see what is wrong.',
        tool: 'storage',
      });
    } else if (pool.state === 'ready') {
      if (pool.missingDevices || pool.degraded) {
        found.push({
          key: 'storage.missing',
          level: 'critical',
          title: 'A storage drive is missing',
          message: 'Your files are still there, but they are no longer kept on two drives. Reconnect the drive, or replace it in Storage.',
          tool: 'storage',
        });
      }
      if (pool.scrub.errorsFound) {
        found.push({
          key: 'storage.scrub',
          level: 'warning',
          title: 'The storage check found damage',
          message: 'Some data did not match its checksum. Copies on the other drive were used where they existed. Open Storage for details.',
          tool: 'storage',
        });
      }
      const space = spaceAlert('storage.space', 'Storage', pool.total, pool.used, 'storage');
      if (space) found.push(space);
    }

    for (const disk of disks) {
      const { status, reasons } = disk.health;
      if (status !== 'failing' && status !== 'watch') continue;
      if (disk.role === 'system' && status === 'watch') continue;
      const name = disk.model || disk.name;
      found.push({
        key: `storage.drive:${disk.serial || disk.path}`,
        level: status === 'failing' ? 'critical' : 'warning',
        title: status === 'failing' ? `${name} is failing` : `Keep an eye on ${name}`,
        message:
          (reasons[0] ? `${reasons[0].replace(/\.$/, '')}. ` : '') +
          (status === 'failing' ? 'Replace it soon, before it stops working.' : 'It shows early signs of wear or a loose cable.'),
        tool: 'storage',
      });
    }
    this.alerts.sync('storage.', found);
  }

  async checkSystemDrive(): Promise<void> {
    const stats = await this.system.stats();
    const root = stats.volumes.find((v) => v.mountPoint === '/');
    const alert = root && spaceAlert('system.space', 'The system drive', root.total, root.used, 'dashboard');
    this.alerts.sync('system.space', alert ? [alert] : []);
  }

  async checkApps(): Promise<void> {
    // While an app is installed, changed or updated, being stopped is expected.
    if (this.apps.busy()) return;
    const { apps } = await this.apps.list();
    const found: AlertInput[] = [];
    const stoppedNow = new Set<string>();
    let updates = 0;
    for (const app of apps) {
      const installed = app.installed;
      if (!installed || installed.status === 'installing') continue;
      if (installed.updateAvailable) updates++;
      if (installed.status === 'broken') {
        found.push({
          key: `apps.app:${app.id}`,
          level: 'warning',
          title: `${app.name} needs attention`,
          message: installed.error ?? 'The last change to it did not work.',
          tool: 'apps',
        });
      } else if (installed.run !== 'running' && !installed.stoppedOnPurpose) {
        stoppedNow.add(app.id);
        const key = `apps.app:${app.id}`;
        if (this.stoppedBefore.has(app.id) || this.alerts.isOpen(key)) {
          found.push({
            key,
            level: 'warning',
            title: `${app.name} stopped`,
            message:
              installed.run === 'partial'
                ? `Part of ${app.name} is not running. Restarting it from Apps usually helps; its log shows why.`
                : `${app.name} is not running, but nobody stopped it. Start it again from Apps; its log shows why it stopped.`,
            tool: 'apps',
          });
        }
      }
    }
    this.stoppedBefore = stoppedNow;
    if (updates > 0) {
      found.push({
        key: 'apps.updates',
        level: 'info',
        title: updates === 1 ? 'An app update is available' : `${updates} app updates are available`,
        message: 'Apps only update when you choose. Open Apps to see what changed.',
        tool: 'apps',
      });
    }
    this.alerts.sync('apps.', found);
  }

  async checkUpdates(): Promise<void> {
    const found: AlertInput[] = [];
    const version = this.updates.availableVersion();
    if (version) {
      found.push({
        key: 'updates.hornbillos',
        level: 'info',
        title: `HornbillOS ${version} is available`,
        message: 'It installs only when you choose, and the current version is kept in case something goes wrong.',
        tool: 'settings',
      });
    }
    const restart = await this.updates.restartStatus();
    if (restart.needed) {
      found.push({
        key: 'updates.restart',
        level: 'info',
        title: 'Restart to finish Ubuntu updates',
        message: 'Ubuntu installed security fixes that take effect after a restart. Restart when nobody is using the server.',
        tool: 'settings',
      });
    }
    this.alerts.sync('updates.', found);
  }
}
