import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { loadCatalog, type CatalogApp } from '../apps/catalog.ts';
import { STORAGE_LABEL, type LsblkDevice } from '../storage/disks.ts';
import type { FolderLocation, PoolStatus } from '../storage/types.ts';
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
}

interface MockPool {
  uuid: string;
  devices: string[];
  profile: 'single' | 'raid1';
  balance: { startedAt: number; durationMs: number } | null;
}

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
  constructor(options: { speed?: number; catalogDir?: string } = {}) {
    this.speed = options.speed ?? 1;
    this.catalog = loadCatalog(options.catalogDir ?? path.join(import.meta.dirname, '../../../catalog'));
  }

  private catalogApp(id: string): CatalogApp {
    return this.catalog.get(id) ?? fail('not_found', `There is no app called "${id}"`);
  }

  private installedApp(id: string) {
    return this.apps.get(id) ?? fail('not_installed', `${id} is not installed`);
  }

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
    return this.pool ?? fail('no_storage', 'Storage is not set up or not available right now');
  }

  private eligible(path: string, eraseExisting: boolean): MockDisk {
    const disk = this.disks.find((d) => `/dev/${d.name}` === path) ?? fail('not_found', `${path} is not a disk on this server`);
    if (disk.system) fail('system_disk', `${path} holds the operating system and cannot be used`);
    if (this.pool?.devices.includes(disk.name)) fail('in_use', `${path} is already part of your storage`);
    if (disk.oldData && !eraseExisting) fail('has_data', `${path} has data on it; erasing it must be confirmed`);
    return disk;
  }

  private requireUser(username: string) {
    return this.users.get(username) ?? fail('not_managed', `${username} is not a HornbillOS user`);
  }

  private balanceState(pool: MockPool) {
    if (!pool.balance) return { running: false, percent: null };
    const done = (Date.now() - pool.balance.startedAt) / pool.balance.durationMs;
    if (done >= 1) {
      pool.balance = null;
      pool.profile = 'raid1';
      return { running: false, percent: null };
    }
    return { running: true, percent: Math.round(done * 100) };
  }

  private readonly handlers = {
    'disks.list': () => ({
      blockdevices: this.disks.map((d): LsblkDevice => {
        const inPool = this.pool?.devices.includes(d.name) ?? false;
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
        if (inPool) {
          const first = this.pool!.devices[0] === d.name;
          return { ...base, fstype: 'btrfs', label: STORAGE_LABEL, uuid: this.pool!.uuid, mountpoints: [first ? '/srv/storage' : null] };
        }
        if (d.oldData) {
          return {
            ...base,
            children: [{ ...base, name: `${d.name}1`, path: `/dev/${d.name}1`, type: 'part', fstype: d.oldData.fstype, label: d.oldData.label }],
          };
        }
        return base;
      }),
    }),

    'storage.status': (): PoolStatus => {
      const pool = this.pool;
      if (!pool) return { state: 'none' };
      const raw = pool.devices.reduce((sum, name) => sum + this.disks.find((d) => d.name === name)!.size, 0);
      const balance = this.balanceState(pool);
      const total = Math.round((pool.profile === 'raid1' ? raw / 2 : raw) * 0.995);
      const used = [...this.folders.values()].reduce((sum, f) => sum + f.bytes, 0) + 1.2 * GB;
      return {
        state: 'ready',
        uuid: pool.uuid,
        mountPoint: '/srv/storage',
        total,
        used,
        free: total - used,
        dataProfile: balance.running ? 'mixed' : pool.profile,
        metadataProfile: pool.devices.length >= 2 ? 'raid1' : 'dup',
        missingDevices: false,
        devices: pool.devices.map((name, i) => ({
          devid: i + 1, path: `/dev/${name}`, size: this.disks.find((d) => d.name === name)!.size, errors: 0,
        })),
        balance,
        scrub: { lastRun: null, status: null, errorsFound: false },
      };
    },

    'storage.create': async (p: { devices: string[]; eraseExisting?: boolean; layout?: 'mirror' | 'all' }) => {
      if (this.pool) fail('storage_exists', 'Storage is already set up on this server');
      const disks = p.devices.map((path) => this.eligible(path, p.eraseExisting ?? false));
      await this.wait(3000);
      for (const d of disks) delete d.oldData;
      const mirrored = disks.length >= 2 && (p.layout ?? 'mirror') === 'mirror';
      this.pool = { uuid: randomUUID(), devices: disks.map((d) => d.name), profile: mirrored ? 'raid1' : 'single', balance: null };
      return { uuid: this.pool.uuid, profile: this.pool.profile };
    },

    'storage.addDisk': async (p: { device: string; eraseExisting?: boolean; layout?: 'mirror' | 'all' }) => {
      const pool = this.requirePool();
      if (this.balanceState(pool).running) fail('busy', 'Storage is still reorganising; try again later');
      const disk = this.eligible(p.device, p.eraseExisting ?? false);
      await this.wait(1500);
      delete disk.oldData;
      pool.devices.push(disk.name);
      const converting = pool.profile !== 'raid1' && (p.layout ?? 'mirror') === 'mirror';
      if (converting) pool.balance = { startedAt: Date.now(), durationMs: Math.max(1, 20_000 * this.speed) };
      return { converting };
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
      const on = p.enabled && this.pool !== null;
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
  };
}
