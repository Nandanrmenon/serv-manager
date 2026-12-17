import { PRODUCT_VERSION } from '../version.ts';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { loadCatalog, type CatalogApp } from '../apps/catalog.ts';
import { STORAGE_LABEL, type LsblkDevice } from '../storage/disks.ts';
import type { SmartReport } from '../storage/health.ts';
import type { ErrorCounts, FolderLocation, PoolStatus } from '../storage/types.ts';
import { HelperError, type Helper } from './client.ts';

const GB = 1000 ** 3;
const TB = 1000 ** 4;

interface MockDisk {
  name: string;
  model: string;
  serial: string;
  size: number;
  rota: boolean;
  tran: string;
  system?: boolean;
  /** A filesystem left over from an old computer. */
  oldData?: { fstype: string; label: string };
  /** false: unplugged (or dead): gone from the drive list. */
  connected?: boolean;
  /** Still labelled as storage after being replaced while unplugged. */
  stale?: boolean;
  /** SMART values that differ from a healthy drive's. */
  smart?: Partial<SmartReport>;
  /** btrfs error counters, while the drive is in the pool. */
  errors?: Partial<ErrorCounts>;
}

interface Timed {
  startedAt: number;
  durationMs: number;
}

interface MockPool {
  uuid: string;
  /** Pool drives by devid. A drive that goes missing stays listed. */
  devices: { devid: number; disk: string }[];
  nextDevid: number;
  profile: 'single' | 'raid1' | 'mixed';
  metadata: 'dup' | 'raid1';
  mounted: boolean;
  degraded: boolean;
  balance: (Timed & { to: 'single' | 'raid1' }) | null;
  replace: (Timed & { devid: number; disk: string }) | null;
  replaceFinished: boolean;
  removal: (Timed & { devid: number }) | null;
  scrub: Timed | null;
  lastScrub: Date | null;
}

/**
 * Starting points for trying out recovery in demo mode (HORNBILL_MOCK_SCENARIO):
 *  degraded – a mirror whose second drive has gone missing
 *  failing  – a mirror whose second drive is wearing out
 */
export type MockScenario = 'degraded' | 'failing';

/** ICU still uses some old zone names; Ubuntu lists the current ones. */
const RENAMED: Record<string, string> = {
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Asia/Rangoon': 'Asia/Yangon',
  'Europe/Kiev': 'Europe/Kyiv',
  'America/Godthab': 'America/Nuuk',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
};
const TIMEZONES = ['UTC', ...Intl.supportedValuesOf('timeZone').map((tz) => RENAMED[tz] ?? tz)].sort();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fail = (code: string, message: string): never => {
  throw new HelperError(message, code);
};

/**
 * Plays the part of hornbillos-helper on machines without one (Windows, macOS
 * and tests). State lives in memory and resets when the API restarts. Long
 * operations take a few seconds so progress screens can be seen.
 */
export interface SharingApply {
  enabled: boolean;
  hostname: string;
  shares: { id: number; name: string; guest: boolean; timeMachine: boolean }[];
  personal: boolean;
}

export class MockHelper implements Helper {
  readonly speed: number;
  hostname = 'hornbill';

  /** The last sharing configuration applied (null: never). */
  sharing: (SharingApply & { running: boolean }) | null = null;
  timezone = 'UTC';
  disks: MockDisk[] = [
    { name: 'nvme0n1', model: 'Samsung SSD 980 250GB', serial: 'S64DNX0R123456', size: 250 * GB, rota: false, tran: 'nvme', system: true },
    { name: 'sda', model: 'WDC WD40EFZX-68AWUN0', serial: 'WD-WX12A3456789', size: 4 * TB, rota: true, tran: 'sata' },
    { name: 'sdb', model: 'ST4000VN006-3CW104', serial: 'ZW6123ABC', size: 4 * TB, rota: true, tran: 'sata' },
    { name: 'sdc', model: 'WDC WD20EZRZ-00Z5HB0', serial: 'WD-WCC4M1234567', size: 2 * TB, rota: true, tran: 'usb', oldData: { fstype: 'ntfs', label: 'Old backup' } },
    { name: 'sdd', model: 'WDC WD60EFPX-68C5ZN0', serial: 'WD-WX92D61ABCDE', size: 6 * TB, rota: true, tran: 'sata' },
  ];
  pool: MockPool | null = null;
  /** username -> account */
  users = new Map<string, { uid: number; managed: boolean; enabled: boolean }>();
  /** path -> folder (bytes is a made-up size so the demo has something to show) */
  folders = new Map<string, { id: number; bytes: number }>();
  groups = new Map<string, string[]>();
  /** The server owner's username (a Linux login with sudo). */
  owner: string | null = null;
  loginPasswordChanges = 0;
  private nextUid = 1001;

  /** The App Store catalog the mock pretends to install from. */
  readonly catalog: Map<string, CatalogApp>;
  /** Docker has been installed (by the first Docker app). */
  docker = false;
  /** Installed apps. previous: the version kept by the last update's snapshot. */
  apps = new Map<string, { version: string | null; running: boolean; previous: string | null }>();
  /** "id@version" that start but keep crashing, to try out a failed update. */
  brokenVersions = new Set<string>();

  /** speed < 1 makes the fake delays shorter (tests use 0). */
  constructor(options: { speed?: number; catalogDir?: string; scenario?: MockScenario } = {}) {
    this.speed = options.speed ?? 1;
    this.catalog = loadCatalog(options.catalogDir ?? path.join(import.meta.dirname, '../../../catalog'));
    if (options.scenario) this.startWith(options.scenario);
  }

  private startWith(scenario: MockScenario) {
    this.pool = {
      uuid: randomUUID(),
      devices: [
        { devid: 1, disk: 'sda' },
        { devid: 2, disk: 'sdb' },
      ],
      nextDevid: 3,
      profile: 'raid1',
      metadata: 'raid1',
      mounted: scenario !== 'degraded',
      degraded: false,
      balance: null,
      replace: null,
      replaceFinished: false,
      removal: null,
      scrub: null,
      lastScrub: new Date(Date.now() - 12 * 86_400_000),
    };
    const sdb = this.disk('sdb');
    if (scenario === 'degraded') sdb.connected = false;
    if (scenario === 'failing') {
      sdb.smart = { reallocated: 61, pending: 24, uncorrectable: 24 };
      sdb.errors = { read: 12, corruption: 3 };
    }
  }

  /** Tests: something keeps storage open, so it cannot be reopened. */
  storageBusy = false;

  /** Plugs a drive back in (tests). */
  reconnect(name: string): void {
    this.disk(name).connected = true;
  }

  private disk(name: string): MockDisk {
    return this.disks.find((d) => d.name === name)!;
  }

  private present(name: string): boolean {
    return this.disk(name).connected !== false;
  }

  private missing(pool: MockPool): boolean {
    return pool.devices.some((d) => !this.present(d.disk));
  }

  /** How far a timed operation is, from 0 to 1. */
  private progress(t: Timed): number {
    return Math.min(1, (Date.now() - t.startedAt) / t.durationMs);
  }

  private timed(ms: number): Timed {
    return { startedAt: Date.now(), durationMs: Math.max(1, ms * this.speed) };
  }

  /** Moves running operations along; finished ones take effect. */
  private tick(pool: MockPool) {
    if (pool.balance && this.progress(pool.balance) >= 1) {
      pool.profile = pool.balance.to;
      pool.metadata = pool.balance.to === 'raid1' ? 'raid1' : 'dup';
      pool.balance = null;
    }
    if (pool.replace && this.progress(pool.replace) >= 1) {
      const entry = pool.devices.find((d) => d.devid === pool.replace!.devid)!;
      // The old drive keeps its SMART history; btrfs's counters belonged to the pool.
      const old = this.disk(entry.disk);
      delete old.errors;
      // btrfs wipes a drive it copied from, but cannot reach one that is unplugged.
      if (!this.present(old.name)) old.stale = true;
      entry.disk = pool.replace.disk;
      pool.replace = null;
      pool.replaceFinished = true;
    }
    if (pool.removal && this.progress(pool.removal) >= 1) {
      const devid = pool.removal.devid;
      const gone = pool.devices.find((d) => d.devid === devid)!;
      delete this.disk(gone.disk).errors;
      pool.devices = pool.devices.filter((d) => d.devid !== devid);
      pool.removal = null;
    }
    if (pool.scrub && this.progress(pool.scrub) >= 1) {
      pool.scrub = null;
      pool.lastScrub = new Date();
    }
  }

  /** The mounted pool, refusing while another change is running (as the helper does). */
  private idlePool(): MockPool {
    const pool = this.requirePool();
    this.tick(pool);
    if (pool.balance || pool.replace || pool.removal) fail('busy', 'Storage is still busy with an earlier change; try again when it finishes');
    return pool;
  }

  private catalogApp(id: string): CatalogApp {
    return this.catalog.get(id) ?? fail('not_found', `There is no app called "${id}"`);
  }

  private installedApp(id: string) {
    return this.apps.get(id) ?? fail('not_installed', `${id} is not installed`);
  }

  update: {
    state: 'idle' | 'running' | 'done' | 'failed';
    from: string | null;
    to: string | null;
    message: string | null;
    finishedAt: string | null;
  } = { state: 'idle', from: null, to: null, message: null, finishedAt: null };
  /** Ubuntu installed a kernel update (demo: shown until "Restart"). */
  restartNeeded = true;

  private wait(ms: number) {
    return this.speed > 0 ? sleep(ms * this.speed) : Promise.resolve();
  }

  async call<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
    const handler = (this.handlers as Record<string, (p: any) => unknown>)[action];
    if (!handler) fail('unknown_action', `Action "${action}" is not allowed`);
    return (await handler!(params)) as T;
  }

  private path(loc: FolderLocation): string {
    return loc.kind === 'shared' ? `/srv/storage/${loc.name}` : `/srv/storage/Personal/${loc.username}`;
  }

  private requirePool(): MockPool {
    return this.pool?.mounted ? this.pool : fail('no_storage', 'Storage is not set up or not available right now');
  }

  private inPool(name: string): boolean {
    return this.pool?.devices.some((d) => d.disk === name) ?? false;
  }

  private eligible(path: string, eraseExisting: boolean): MockDisk {
    const disk =
      this.disks.find((d) => `/dev/${d.name}` === path && d.connected !== false) ??
      fail('not_found', `${path} is not a disk on this server`);
    if (disk.system) fail('system_disk', `${path} holds the operating system and cannot be used`);
    if (this.inPool(disk.name)) fail('in_use', `${path} is already part of your storage`);
    if ((disk.oldData || disk.stale) && !eraseExisting) fail('has_data', `${path} has data on it; erasing it must be confirmed`);
    return disk;
  }

  private requireUser(username: string) {
    return this.users.get(username) ?? fail('not_managed', `${username} is not a HornbillOS user`);
  }

  private readonly handlers = {
    'disks.list': () => ({
      blockdevices: this.disks
        .filter((d) => d.connected !== false)
        .map((d): LsblkDevice => {
          const base = {
            name: d.name, path: `/dev/${d.name}`, type: 'disk', size: d.size, model: d.model, serial: d.serial,
            rota: d.rota, tran: d.tran, fstype: null, label: null, uuid: null, mountpoints: [null],
          } satisfies LsblkDevice;
          if (d.system) {
            return {
              ...base,
              children: [
                { ...base, name: `${d.name}p1`, path: `/dev/${d.name}p1`, type: 'part', size: 1.1 * GB, fstype: 'vfat', mountpoints: ['/boot/efi'] },
                { ...base, name: `${d.name}p2`, path: `/dev/${d.name}p2`, type: 'part', size: d.size - 1.1 * GB, fstype: 'ext4', mountpoints: ['/'] },
              ],
            };
          }
          if (this.inPool(d.name)) {
            const pool = this.pool!;
            const first = pool.mounted && pool.devices.find((e) => this.present(e.disk))?.disk === d.name;
            return { ...base, fstype: 'btrfs', label: STORAGE_LABEL, uuid: pool.uuid, mountpoints: [first ? '/srv/storage' : null] };
          }
          if (d.stale) return { ...base, fstype: 'btrfs', label: STORAGE_LABEL, uuid: this.pool?.uuid ?? null };
          if (d.oldData) {
            return {
              ...base,
              children: [{ ...base, name: `${d.name}1`, path: `/dev/${d.name}1`, type: 'part', fstype: d.oldData.fstype, label: d.oldData.label }],
            };
          }
          return base;
        }),
    }),

    'disks.health': () => ({
      drives: this.disks
        .filter((d) => d.connected !== false)
        .map((d): SmartReport => {
          const nvme = d.tran === 'nvme';
          const usb = d.tran === 'usb';
          return {
            path: `/dev/${d.name}`,
            supported: !usb,
            asleep: false,
            passed: usb ? null : true,
            temperature: usb ? null : nvme ? 41 : 35 + (d.name.charCodeAt(2) % 4),
            powerOnHours: usb ? null : nvme ? 6_120 : 21_400 + d.name.charCodeAt(2) * 97,
            reallocated: nvme || usb ? null : 0,
            pending: nvme || usb ? null : 0,
            uncorrectable: nvme || usb ? null : 0,
            crcErrors: nvme || usb ? null : 0,
            percentUsed: nvme ? 7 : null,
            availableSpare: nvme ? 100 : null,
            spareThreshold: nvme ? 10 : null,
            mediaErrors: nvme ? 0 : null,
            criticalWarning: nvme ? 0 : null,
            ...d.smart,
          };
        }),
    }),

    'storage.status': (): PoolStatus => {
      const pool = this.pool;
      if (!pool) return { state: 'none' };
      const missing = this.missing(pool);
      if (!pool.mounted) {
        const found = pool.devices.filter((d) => this.present(d.disk)).length;
        return { state: 'unavailable', missingDevices: missing, devicesFound: found, totalDevices: pool.devices.length };
      }
      this.tick(pool);
      const size = (name: string) => this.disk(name).size;
      const raw = pool.devices.reduce((sum, d) => sum + size(d.disk), 0);
      const mirrored = pool.profile !== 'single';
      const largest = Math.max(...pool.devices.map((d) => size(d.disk)));
      const total = Math.round((mirrored ? Math.min(raw / 2, raw - largest) : raw) * 0.995);
      const used = [...this.folders.values()].reduce((sum, f) => sum + f.bytes, 0) + 1.2 * GB;
      const perDrive = (mirrored ? used * 2 : used) / pool.devices.length;
      const zero: ErrorCounts = { write: 0, read: 0, flush: 0, corruption: 0, generation: 0 };
      return {
        state: 'ready',
        uuid: pool.uuid,
        mountPoint: '/srv/storage',
        total,
        used,
        free: total - used,
        dataProfile: pool.balance ? 'mixed' : pool.profile,
        metadataProfile: pool.metadata,
        missingDevices: missing,
        degraded: pool.degraded && this.missing(pool),
        restartNeeded: pool.degraded && !this.missing(pool),
        devices: pool.devices.map(({ devid, disk }) => {
          const here = this.present(disk);
          const errorCounts = { ...zero, ...(here ? this.disk(disk).errors : {}) };
          const leaving = pool.removal?.devid === devid ? 1 - this.progress(pool.removal) : 1;
          return {
            devid,
            path: here ? `/dev/${disk}` : null,
            size: here ? size(disk) : 0,
            used: here ? Math.round(perDrive * leaving) : 0,
            errors: Object.values(errorCounts).reduce((a, b) => a + b, 0),
            errorCounts,
          };
        }),
        balance: pool.balance
          ? { running: true, percent: Math.round(this.progress(pool.balance) * 100) }
          : { running: false, percent: null },
        scrub: {
          lastRun: pool.lastScrub?.toUTCString() ?? null,
          status: pool.scrub ? 'running' : pool.lastScrub ? 'finished' : null,
          running: pool.scrub !== null,
          errorsFound: false,
        },
        replace: pool.replace
          ? { running: true, percent: Math.floor(this.progress(pool.replace) * 100), finished: false }
          : { running: false, percent: pool.replaceFinished ? 100 : null, finished: pool.replaceFinished },
        removal: pool.removal
          ? { running: true, failed: false, devid: pool.removal.devid }
          : { running: false, failed: false, devid: null },
      };
    },

    'storage.create': async (p: { devices: string[]; eraseExisting?: boolean; layout?: 'mirror' | 'all' }) => {
      if (this.pool) fail('storage_exists', 'Storage is already set up on this server');
      const disks = p.devices.map((path) => this.eligible(path, p.eraseExisting ?? false));
      await this.wait(3000);
      for (const d of disks) {
        delete d.oldData;
        delete d.stale;
      }
      const mirrored = disks.length >= 2 && (p.layout ?? 'mirror') === 'mirror';
      this.pool = {
        uuid: randomUUID(),
        devices: disks.map((d, i) => ({ devid: i + 1, disk: d.name })),
        nextDevid: disks.length + 1,
        profile: mirrored ? 'raid1' : 'single',
        metadata: disks.length >= 2 ? 'raid1' : 'dup',
        mounted: true,
        degraded: false,
        balance: null,
        replace: null,
        replaceFinished: false,
        removal: null,
        scrub: null,
        lastScrub: null,
      };
      return { uuid: this.pool.uuid, profile: this.pool.profile };
    },

    'storage.addDisk': async (p: { device: string; eraseExisting?: boolean; layout?: 'mirror' | 'all' }) => {
      const pool = this.idlePool();
      if (this.missing(pool)) fail('degraded', 'A storage drive is missing; replace it instead of adding another');
      if (pool.degraded) fail('restart_needed', 'Restart the server to finish the drive replacement before adding or removing drives');
      const disk = this.eligible(p.device, p.eraseExisting ?? false);
      await this.wait(1500);
      delete disk.oldData;
      delete disk.stale;
      pool.devices.push({ devid: pool.nextDevid++, disk: disk.name });
      pool.metadata = 'raid1';
      const converting = pool.profile !== 'raid1' && (p.layout ?? 'mirror') === 'mirror';
      if (converting) pool.balance = { ...this.timed(20_000), to: 'raid1' };
      return { converting };
    },

    'storage.mountDegraded': async () => {
      const pool = this.pool ?? fail('no_storage', 'No HornbillOS storage was found on the connected drives');
      if (pool.mounted) return { degraded: false, staleDrives: [] };
      const missing = this.missing(pool);
      if (!pool.devices.some((d) => this.present(d.disk))) fail('no_storage', 'None of the storage drives are connected');
      await this.wait(1500);
      pool.mounted = true;
      pool.degraded = missing;
      // Whatever is written now goes to one drive only, until the mirror is whole again.
      if (missing && pool.profile === 'raid1') pool.profile = 'mixed';
      const staleDrives = this.disks.filter((d) => d.stale && d.connected !== false).map((d) => `/dev/${d.name}`);
      return { degraded: missing, staleDrives };
    },

    'storage.replace': async (p: { devid: number; device: string; eraseExisting?: boolean }) => {
      const pool = this.idlePool();
      const entry =
        pool.devices.find((d) => d.devid === p.devid) ?? fail('not_found', `Drive ${p.devid} is not part of your storage`);
      const disk = this.eligible(p.device, p.eraseExisting ?? false);
      if (this.present(entry.disk) && disk.size < this.disk(entry.disk).size) {
        fail('too_small', `${p.device} is smaller than the drive it would replace`);
      }
      await this.wait(800);
      delete disk.oldData;
      delete disk.stale;
      pool.replace = { ...this.timed(25_000), devid: p.devid, disk: disk.name };
      pool.replaceFinished = false;
      return { started: true };
    },

    'storage.finishReplace': (p: { devid: number }) => {
      const pool = this.idlePool();
      pool.replaceFinished = false;
      const entry = pool.devices.find((d) => d.devid === p.devid);
      if (entry) delete this.disk(entry.disk).errors;
      return { dataProfile: pool.profile, metadataProfile: pool.metadata };
    },

    'storage.reopen': async () => {
      const pool = this.idlePool();
      if (!pool.degraded || this.missing(pool)) return { reopened: false, restartNeeded: false };
      await this.wait(2000);
      if (this.storageBusy) return { reopened: false, restartNeeded: true };
      pool.degraded = false;
      return { reopened: true, restartNeeded: false };
    },

    'storage.convert': (p: { layout: 'mirror' | 'single'; soft?: boolean }) => {
      const pool = this.idlePool();
      if (p.layout === 'mirror' && this.missing(pool)) fail('degraded', 'A storage drive is missing; replace or remove it first');
      if (p.layout === 'mirror' && pool.devices.length < 2) fail('one_drive', 'Keeping copies needs at least two drives');
      pool.balance = { ...this.timed(p.layout === 'mirror' ? 15_000 : 8_000), to: p.layout === 'mirror' ? 'raid1' : 'single' };
      return { started: true };
    },

    'storage.removeDisk': (p: { devid: number }) => {
      const pool = this.idlePool();
      if (!pool.devices.some((d) => d.devid === p.devid)) fail('not_found', `Drive ${p.devid} is not part of your storage`);
      if (pool.degraded && !this.missing(pool)) {
        fail('restart_needed', 'Restart the server to finish the drive replacement before adding or removing drives');
      }
      const left = pool.devices.length - 1;
      if (left < 1) fail('last_drive', 'The last storage drive cannot be removed');
      if (left === 1 && (pool.profile !== 'single' || pool.metadata === 'raid1')) {
        fail('convert_first', 'Stop keeping copies before going down to one drive');
      }
      pool.removal = { ...this.timed(20_000), devid: p.devid };
      return { started: true };
    },

    'storage.scrub': () => {
      const pool = this.requirePool();
      this.tick(pool);
      pool.scrub ??= this.timed(15_000);
      return { started: true };
    },

    'users.ensure': (p: { username: string; fullName: string }) => {
      if (['root', 'daemon', 'bin', 'sys', 'nobody'].includes(p.username)) fail('system_user', `"${p.username}" is reserved by the system`);
      const existing = this.users.get(p.username);
      if (existing) return { uid: existing.uid, managed: existing.managed };
      const account = { uid: this.nextUid++, managed: true, enabled: true };
      this.users.set(p.username, account);
      return { uid: account.uid, managed: true };
    },

    'users.setSharePassword': (p: { username: string }) => {
      this.requireUser(p.username);
      return { ok: true };
    },

    'users.makeOwner': (p: { username: string }) => {
      this.requireUser(p.username);
      if (this.owner !== null && this.owner !== p.username) fail('exists', 'This server already has an owner account');
      this.owner = p.username;
      return { ok: true, home: `/home/${p.username}` };
    },

    'users.setLoginPassword': (p: { username: string }) => {
      if (this.owner !== p.username) fail('not_owner', `${p.username} cannot log in to the server`);
      this.loginPasswordChanges++;
      return { ok: true };
    },

    'users.setEnabled': (p: { username: string; enabled: boolean }) => {
      if (!p.enabled && this.owner === p.username) fail('owner', "The server owner's account cannot be turned off");
      this.requireUser(p.username).enabled = p.enabled;
      return { ok: true };
    },

    'users.remove': (p: { username: string }) => {
      if (this.owner === p.username) fail('owner', "The server owner's account cannot be removed");
      const account = this.requireUser(p.username);
      this.users.delete(p.username);
      for (const members of this.groups.values()) {
        const i = members.indexOf(p.username);
        if (i >= 0) members.splice(i, 1);
      }
      return { deletedAccount: account.managed };
    },

    'folders.create': async (p: { id: number; location: FolderLocation }) => {
      this.requirePool();
      const path = this.path(p.location);
      if ([...this.folders.keys()].some((k) => k.toLowerCase() === path.toLowerCase())) {
        fail('exists', 'A folder with that name already exists');
      }
      await this.wait(300);
      const demoBytes = p.location.kind === 'shared' ? Math.round(Math.random() * 400) * GB : Math.round(Math.random() * 40) * GB;
      this.folders.set(path, { id: p.id, bytes: demoBytes });
      this.groups.set(`hbf${p.id}-edit`, []);
      this.groups.set(`hbf${p.id}-view`, []);
      return { path };
    },

    'folders.setMembers': (p: { id: number; edit: string[]; view: string[]; guest?: boolean }) => {
      for (const u of [...p.edit, ...p.view]) this.requireUser(u);
      if (!this.groups.has(`hbf${p.id}-edit`)) fail('not_found', 'That folder does not exist');
      this.groups.set(`hbf${p.id}-edit`, [...p.edit]);
      this.groups.set(`hbf${p.id}-view`, [...p.view, ...(p.guest ? ['hornbill-guest'] : [])]);
      return { ok: true };
    },

    'folders.move': (p: { from: FolderLocation; to: FolderLocation }) => {
      this.requirePool();
      const from = this.path(p.from);
      const to = this.path(p.to);
      const folder = this.folders.get(from) ?? fail('not_found', 'That folder does not exist');
      if (from.toLowerCase() !== to.toLowerCase() && [...this.folders.keys()].some((k) => k.toLowerCase() === to.toLowerCase())) {
        fail('exists', 'A folder with that name already exists');
      }
      this.folders.delete(from);
      this.folders.set(to, folder);
      return { path: to };
    },

    'folders.delete': async (p: { id: number; location: FolderLocation }) => {
      this.requirePool();
      await this.wait(500);
      this.folders.delete(this.path(p.location));
      this.groups.delete(`hbf${p.id}-edit`);
      this.groups.delete(`hbf${p.id}-view`);
      return { ok: true };
    },

    'folders.size': async (p: { location: FolderLocation }) => {
      const folder = this.folders.get(this.path(p.location)) ?? fail('not_found', 'That folder does not exist');
      await this.wait(400);
      return { bytes: folder.bytes };
    },

    'sharing.apply': (p: SharingApply) => {
      const on = p.enabled && (this.pool?.mounted ?? false);
      this.sharing = { ...p, running: on, shares: on ? p.shares : [], personal: on && p.personal };
      return { running: on };
    },

    'sharing.status': () => {
      const running = this.sharing?.running ?? false;
      // A couple of devices, so the "connected now" list has something to show.
      const shares = this.sharing?.shares.map((s) => s.name) ?? [];
      const connections = running
        ? [
            { username: [...this.users.keys()][0] ?? 'alex', machine: '192.168.1.34', shares: ['My files', ...shares.slice(0, 1)] },
            { username: [...this.users.keys()][1] ?? 'sam', machine: '192.168.1.52', shares: shares.slice(1, 2) },
          ].filter((c) => c.shares.length > 0)
        : [];
      return { installed: true, running, connections };
    },

    'apps.status': (p: { ids: string[] }) => ({
      docker: this.docker,
      apps: Object.fromEntries(
        p.ids.map((id) => {
          const app = this.apps.get(id);
          if (!app) return [id, { state: 'missing', version: null, canUndo: false }];
          const broken = this.brokenVersions.has(`${id}@${app.version}`);
          const state = !app.running ? 'stopped' : broken ? 'partial' : 'running';
          return [id, { state, version: app.version, canUndo: app.previous !== null }];
        }),
      ),
    }),

    'apps.prepare': async (p: { id: string }) => {
      const app = this.catalogApp(p.id);
      if (app.type !== 'docker-compose') return { installedDocker: false };
      this.requirePool();
      const installedDocker = !this.docker;
      if (installedDocker) await this.wait(3000);
      this.docker = true;
      return { installedDocker };
    },

    'apps.configure': (p: { id: string; settings: Record<string, unknown>; update?: boolean }) => {
      const app = this.catalogApp(p.id);
      if (app.type === 'docker-compose') this.requirePool();
      for (const value of Object.values(p.settings)) {
        if (typeof value === 'object' && value !== null) {
          const name = (value as { name: string }).name;
          if (!this.folders.has(`/srv/storage/${name}`)) fail('not_found', `The folder "${name}" does not exist`);
        }
      }
      const existing = this.apps.get(p.id);
      if (!existing) this.apps.set(p.id, { version: app.version, running: false, previous: null });
      else if (p.update) existing.version = app.version;
      return { version: this.apps.get(p.id)!.version };
    },

    'apps.pull': async (p: { id: string }) => {
      this.catalogApp(p.id);
      await this.wait(4000);
      return { ok: true };
    },

    'apps.start': async (p: { id: string }) => {
      if (this.catalogApp(p.id).type === 'docker-compose') this.requirePool();
      await this.wait(800);
      this.installedApp(p.id).running = true;
      return { ok: true };
    },

    'apps.stop': async (p: { id: string }) => {
      await this.wait(500);
      this.installedApp(p.id).running = false;
      return { ok: true };
    },

    'apps.snapshot': async (p: { id: string }) => {
      this.requirePool();
      const app = this.installedApp(p.id);
      await this.wait(800);
      app.running = false;
      app.previous = app.version;
      return { version: app.version };
    },

    'apps.rollback': async (p: { id: string }) => {
      this.requirePool();
      const app = this.installedApp(p.id);
      if (app.previous === null) fail('not_found', 'There is no earlier version to go back to');
      await this.wait(1500);
      app.version = app.previous;
      app.previous = null;
      app.running = true;
      return { version: app.version };
    },

    'apps.remove': async (p: { id: string; deleteData?: boolean }) => {
      this.catalogApp(p.id);
      await this.wait(1500);
      this.apps.delete(p.id);
      return { deletedData: p.deleteData ?? false };
    },

    'apps.log': (p: { id: string }) => {
      const app = this.installedApp(p.id);
      const now = new Date().toISOString();
      return {
        text: [
          `${now} ${p.id}  | Starting ${this.catalogApp(p.id).name} ${app.version ?? ''}`,
          `${now} ${p.id}  | Listening for connections`,
          `${now} ${p.id}  | (Demo mode: this is a sample log.)`,
        ].join('\n'),
      };
    },

    'system.settings': () => ({ hostname: this.hostname, timezone: this.timezone }),

    'system.timezones': () => ({ timezones: TIMEZONES }),

    'system.setHostname': (p: { hostname: string }) => {
      if (!/^[a-z0-9](?:[a-z0-9-]{0,13}[a-z0-9])?$/.test(p.hostname)) fail('invalid_params', 'Invalid server name');
      this.hostname = p.hostname;
      return { hostname: p.hostname };
    },

    'system.setTimezone': (p: { timezone: string }) => {
      if (!TIMEZONES.includes(p.timezone)) {
        fail('invalid_params', `Unknown time zone "${p.timezone}"`);
      }
      this.timezone = p.timezone;
      return { timezone: p.timezone };
    },

    // Updates: the demo pretends to install, taking a few seconds.
    'system.updateStatus': () => ({ ...this.update }),

    'system.update': (p: { version: string }) => {
      if (this.update.state === 'running') fail('busy', 'An update is already being installed');
      const from = this.update.state === 'done' && this.update.to ? this.update.to : PRODUCT_VERSION;
      this.update = { state: 'running', from, to: p.version, message: null, finishedAt: null };
      void this.wait(8000).then(() => {
        this.update = { ...this.update, state: 'done', message: null, finishedAt: new Date().toISOString() };
      });
      return {};
    },

    'system.restartNeeded': () => ({ needed: this.restartNeeded, packages: this.restartNeeded ? ['linux-image-generic'] : [] }),

    'system.restart': () => {
      // Demo mode: nothing restarts; the notice goes away as if it had.
      this.restartNeeded = false;
      return {};
    },
  };
}
