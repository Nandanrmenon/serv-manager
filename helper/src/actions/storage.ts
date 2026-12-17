import {
  BIN,
  DEGRADED_RULE,
  MOUNT_OPTIONS,
  PERSONAL_ROOT,
  REMOVE_UNIT,
  SCRUB_UNIT,
  STORAGE_LABEL,
  STORAGE_ROOT,
} from '../constants.ts';
import { eligibleDisks, listBlockDevices, poolMounted, requirePool, wipe } from '../disks.ts';
import { ActionError, type Sys } from '../sys.ts';
import { bool, DISK_PATH, int, onlyKeys, str, strList } from '../validate.ts';
import { action } from './types.ts';

// ---- parsers (exported for tests) -------------------------------------------

export interface PoolDevice {
  devid: number;
  /** Null when the drive is missing. */
  path: string | null;
  size: number;
  /** Bytes of the pool kept on this drive. */
  used: number;
  /** All error counters added up. */
  errors: number;
  errorCounts: ErrorCounts;
}

/** btrfs's per-drive error counters, kept since the drive joined (or was last reset). */
export interface ErrorCounts {
  write: number;
  read: number;
  flush: number;
  /** Data that did not match its checksum: the drive returned wrong data. */
  corruption: number;
  /** Writes the drive said it made but did not. */
  generation: number;
}

const NO_ERRORS: ErrorCounts = { write: 0, read: 0, flush: 0, corruption: 0, generation: 0 };

export interface PoolUsage {
  /** Usable bytes: what the user can store, after mirroring. */
  total: number;
  used: number;
  free: number;
  /** "single", "dup", "raid1", … ; "mixed" while converting. */
  dataProfile: string;
  /** Profile of btrfs's own bookkeeping: "dup" on one disk, "raid1" on more. */
  metadataProfile: string;
  missingDevices: boolean;
}

/** mirror: every file on two drives. all: files spread over the drives, using all the space. */
export type Layout = 'mirror' | 'all';
const LAYOUTS: readonly Layout[] = ['mirror', 'all'];

function layoutParam(params: Record<string, unknown>): Layout {
  const value = params.layout ?? 'mirror';
  if (!LAYOUTS.includes(value as Layout)) throw new ActionError('invalid_params', 'layout must be "mirror" or "all"');
  return value as Layout;
}

/** Most common profile in a "btrfs filesystem usage -b" section, or "mixed" while converting. */
function profileOf(text: string, section: 'Data' | 'Metadata'): string {
  const profiles = [...text.matchAll(new RegExp(`^${section},([A-Za-z0-9]+):`, 'gm'))].map((m) => m[1]!.toLowerCase());
  return new Set(profiles).size > 1 ? 'mixed' : (profiles[0] ?? 'unknown');
}

export function parseUsage(text: string): PoolUsage {
  const num = (re: RegExp) => Number(re.exec(text)?.[1] ?? 0);
  const rawUsed = num(/^\s*Used:\s+(\d+)/m);
  const free = num(/^\s*Free \(estimated\):\s+(\d+)/m);
  const ratio = Number(/^\s*Data ratio:\s+([\d.]+)/m.exec(text)?.[1] ?? 1) || 1;
  const used = Math.round(rawUsed / ratio);
  return {
    total: used + free,
    used,
    free,
    dataProfile: profileOf(text, 'Data'),
    metadataProfile: profileOf(text, 'Metadata'),
    missingDevices: num(/^\s*Device missing:\s+(\d+)/m) > 0,
  };
}

export function parseShow(text: string): {
  uuid: string | null;
  devices: Omit<PoolDevice, 'errors' | 'errorCounts'>[];
  totalDevices: number;
  missing: boolean;
} {
  const devices = [...text.matchAll(/devid\s+(\d+)\s+size\s+(\d+)\s+used\s+(\d+)\s+path\s+(\S+)/g)].map((m) => ({
    devid: Number(m[1]),
    size: Number(m[2]),
    used: Number(m[3]),
    // Unmounted: "path <missing disk> MISSING". Mounted degraded: "path MISSING".
    path: m[4]!.startsWith('<') || m[4] === 'MISSING' ? null : m[4]!,
  }));
  return {
    uuid: /uuid:\s+([0-9a-f-]{36})/.exec(text)?.[1] ?? null,
    devices,
    totalDevices: Number(/Total devices\s+(\d+)/.exec(text)?.[1] ?? devices.length),
    missing: /missing/i.test(text),
  };
}

/** Error counters per drive, from `btrfs device stats`. */
export function parseDeviceStats(text: string): Map<string, ErrorCounts> {
  const keys: Record<string, keyof ErrorCounts> = {
    write_io_errs: 'write',
    read_io_errs: 'read',
    flush_io_errs: 'flush',
    corruption_errs: 'corruption',
    generation_errs: 'generation',
  };
  const all = new Map<string, ErrorCounts>();
  for (const m of text.matchAll(/^\[([^\]]+)\]\.(\w+)\s+(\d+)/gm)) {
    const key = keys[m[2]!];
    if (!key) continue;
    const counts = all.get(m[1]!) ?? { ...NO_ERRORS };
    counts[key] += Number(m[3]);
    all.set(m[1]!, counts);
  }
  return all;
}

const sumErrors = (c: ErrorCounts) => c.write + c.read + c.flush + c.corruption + c.generation;

/** `btrfs replace status -1`: "Never started", "12.3% done, …", or "Started on …, finished on …". */
export function parseReplace(text: string): { running: boolean; percent: number | null; finished: boolean } {
  const pct = /([\d.]+)% done/.exec(text);
  if (pct) return { running: true, percent: Math.floor(Number(pct[1])), finished: false };
  if (/finished on/i.test(text)) return { running: false, percent: 100, finished: true };
  return { running: false, percent: null, finished: false };
}

/** `systemctl show -p ActiveState,Result,Description` for the drive-removal unit. */
export function parseRemoval(text: string): { running: boolean; failed: boolean; devid: number | null } {
  const field = (name: string) => new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1]?.trim() ?? '';
  const state = field('ActiveState');
  const devid = /drive (\d+)/.exec(field('Description'))?.[1];
  return {
    running: state === 'active' || state === 'activating',
    failed: state === 'failed',
    devid: devid ? Number(devid) : null,
  };
}

export function parseBalance(text: string): { running: boolean; percent: number | null } {
  if (/No balance found/i.test(text)) return { running: false, percent: null };
  const m = /(\d+) out of about (\d+) chunks balanced/.exec(text);
  const running = /is running|is paused/i.test(text);
  if (!m) return { running, percent: null };
  const total = Number(m[2]);
  return { running, percent: total > 0 ? Math.min(100, Math.round((Number(m[1]) / total) * 100)) : null };
}

export function parseScrub(text: string): {
  lastRun: string | null;
  status: string | null;
  running: boolean;
  errorsFound: boolean;
} {
  const status = /^Status:\s+(\w+)/m.exec(text)?.[1] ?? null;
  return {
    running: status === 'running',
    lastRun: /Scrub started:\s+(.+)$/m.exec(text)?.[1]?.trim() ?? null,
    status,
    errorsFound: /Error summary:/.test(text) && !/Error summary:\s+no errors found/.test(text),
  };
}

// ---- actions ----------------------------------------------------------------

/** The pool as `btrfs filesystem show` sees it, mounted or not (found by its label). */
async function showPool(sys: Sys) {
  const { stdout } = await sys.run(BIN.btrfs, ['filesystem', 'show', '--raw', STORAGE_LABEL], { allowFail: true });
  return parseShow(stdout);
}

async function poolStatus(sys: Sys) {
  if (!(await poolMounted(sys))) {
    // A pool that exists but is not mounted usually means a drive is missing.
    const known = (await listBlockDevices(sys)).some(function hasLabel(d): boolean {
      return d.label === STORAGE_LABEL || (d.children ?? []).some(hasLabel);
    });
    if (!known) return { state: 'none' } as const;
    const show = await showPool(sys);
    return {
      state: 'unavailable',
      missingDevices: show.missing || show.devices.length < show.totalDevices,
      devicesFound: show.devices.length,
      totalDevices: show.totalDevices,
    } as const;
  }

  const btrfs = (args: string[]) => sys.run(BIN.btrfs, args, { allowFail: true }).then((r) => r.stdout);
  const [usageText, showText, statsText, balanceText, scrubText, replaceText, removalText, options] = await Promise.all([
    btrfs(['filesystem', 'usage', '-b', STORAGE_ROOT]),
    btrfs(['filesystem', 'show', '--raw', STORAGE_ROOT]),
    btrfs(['device', 'stats', STORAGE_ROOT]),
    btrfs(['balance', 'status', STORAGE_ROOT]),
    btrfs(['scrub', 'status', STORAGE_ROOT]),
    btrfs(['replace', 'status', '-1', STORAGE_ROOT]),
    sys
      .run(BIN.systemctl, ['show', REMOVE_UNIT, '-p', 'ActiveState', '-p', 'Description'], { allowFail: true })
      .then((r) => r.stdout),
    sys
      .run(BIN.findmnt, ['--noheadings', '--output', 'OPTIONS', '--mountpoint', STORAGE_ROOT], { allowFail: true })
      .then((r) => r.stdout),
  ]);

  const usage = parseUsage(usageText);
  const show = parseShow(showText);
  const openedDegraded = options.trim().split(',').includes('degraded');
  const stats = parseDeviceStats(statsText);
  const devices: PoolDevice[] = show.devices.map((d) => {
    const errorCounts = (d.path && stats.get(d.path)) || { ...NO_ERRORS };
    return { ...d, errors: sumErrors(errorCounts), errorCounts };
  });
  const missing = devices.some((d) => d.path === null);

  return {
    state: 'ready',
    uuid: show.uuid,
    mountPoint: STORAGE_ROOT,
    ...usage,
    missingDevices: usage.missingDevices || show.missing,
    /**
     * Running without one of its drives. The "degraded" mount option alone stays
     * set after the drive is replaced, until the next time storage is mounted.
     */
    degraded: openedDegraded && missing,
    /**
     * Opened without a drive that has since been replaced. Linux 6.8 can crash
     * removing a drive from a pool in that state (seen in testing), so drives
     * are only added or removed once storage has been opened normally again.
     */
    restartNeeded: openedDegraded && !missing,
    /**
     * Mounted under a temporary ID because another drive carries the same one
     * (an old storage drive). Linux then refuses to add or replace drives.
     */
    tempFsid: await hasTempFsid(sys, show.uuid),
    devices,
    balance: parseBalance(balanceText),
    scrub: parseScrub(scrubText),
    replace: parseReplace(replaceText),
    removal: parseRemoval(removalText),
  } as const;
}

function restartNeeded(): ActionError {
  return new ActionError('restart_needed', 'Restart the server to finish the drive replacement before adding or removing drives');
}

type Ready = Extract<Awaited<ReturnType<typeof poolStatus>>, { state: 'ready' }>;

/** The mounted pool, refusing while another change to the drives is still running. */
async function idlePool(sys: Sys): Promise<Ready> {
  await requirePool(sys);
  const pool = await poolStatus(sys);
  if (pool.state !== 'ready') throw new ActionError('no_storage', 'Storage is not available');
  if (pool.balance.running || pool.replace.running || pool.removal.running) {
    throw new ActionError('busy', 'Storage is still busy with an earlier change; try again when it finishes');
  }
  return pool;
}

function poolDevice(pool: Ready, devid: number): PoolDevice {
  return pool.devices.find((d) => d.devid === devid) ?? fail('not_found', `Drive ${devid} is not part of your storage`);
}

function fail(code: string, message: string): never {
  throw new ActionError(code, message);
}

export const storageStatus = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, []);
  },
  run: (_params, sys) => poolStatus(sys),
});

/** Writes the fstab line for the pool, replacing any older line for /srv/storage. */
async function writeFstab(sys: Sys, uuid: string): Promise<void> {
  const current = await sys.readFile('/etc/fstab');
  if (!(await sys.exists('/etc/fstab.hornbillos-orig'))) {
    await sys.writeFile('/etc/fstab.hornbillos-orig', current);
  }
  const kept = current
    .split('\n')
    .filter((line) => line.trim().split(/\s+/)[1] !== STORAGE_ROOT)
    .join('\n')
    .replace(/\n*$/, '\n');
  const entry = `# HornbillOS storage (managed by HornbillOS; do not edit)\nUUID=${uuid} ${STORAGE_ROOT} btrfs ${MOUNT_OPTIONS} 0 0\n`;
  await sys.writeFile('/etc/fstab', kept.replace(/# HornbillOS storage[^\n]*\n/g, '') + entry);
}

/** Formats the chosen disks as one btrfs pool and mounts it at /srv/storage. */
export const storageCreate = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['devices', 'eraseExisting', 'layout']);
    const devices = strList(params, 'devices', DISK_PATH, 'disk', 8);
    if (devices.length === 0) throw new ActionError('invalid_params', 'Choose at least one disk');
    return { devices, eraseExisting: bool(params, 'eraseExisting', false), layout: layoutParam(params) };
  },
  async run({ devices, eraseExisting, layout }, sys) {
    if ((await poolStatus(sys)).state !== 'none') {
      throw new ActionError('storage_exists', 'Storage is already set up on this server');
    }
    const disks = await eligibleDisks(sys, devices, eraseExisting);
    for (const disk of disks) await wipe(sys, disk);

    // Bookkeeping (metadata) is always kept twice: on two drives when there are
    // two, otherwise twice on the one drive. Files are mirrored only if asked.
    const several = disks.length >= 2;
    const data = several && layout === 'mirror' ? 'raid1' : 'single';
    await sys.run(
      BIN.mkfsBtrfs,
      ['-f', '-L', STORAGE_LABEL, '-d', data, '-m', several ? 'raid1' : 'dup', ...devices],
      { timeoutMs: 120_000 },
    );
    await sys.run(BIN.udevadm, ['settle'], { allowFail: true });
    const uuid = (await sys.run(BIN.blkid, ['-s', 'UUID', '-o', 'value', devices[0]!])).stdout.trim();
    if (!/^[0-9a-f-]{36}$/.test(uuid)) throw new ActionError('command_failed', 'Could not read the new storage ID');

    await sys.mkdir(STORAGE_ROOT, 0o755);
    await writeFstab(sys, uuid);
    await sys.run(BIN.systemctl, ['daemon-reload']);
    await sys.run(BIN.mount, [STORAGE_ROOT]);
    await sys.run(BIN.chmod, ['0755', STORAGE_ROOT]);
    // Personal folders sit here; only root may list it, each user can enter their own.
    await sys.mkdir(PERSONAL_ROOT, 0o711);
    await sys.run(BIN.chmod, ['0711', PERSONAL_ROOT]);
    return { uuid, profile: data };
  },
});

/**
 * Adds a disk to the pool. With layout "mirror" an unmirrored pool starts
 * converting to a mirror; with "all" the files stay as they are and the new
 * drive adds space. A mirrored pool stays mirrored either way.
 */
export const storageAddDisk = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['device', 'eraseExisting', 'layout']);
    return {
      device: str(params, 'device', DISK_PATH, 'disk'),
      eraseExisting: bool(params, 'eraseExisting', false),
      layout: layoutParam(params),
    };
  },
  async run({ device, eraseExisting, layout }, sys) {
    const before = await idlePool(sys);
    if (before.missingDevices) {
      throw new ActionError('degraded', 'A storage drive is missing; replace it instead of adding another');
    }
    if (before.restartNeeded) throw restartNeeded();

    const [disk] = await eligibleDisks(sys, [device], eraseExisting);
    await wipe(sys, disk!);
    await useOwnId(sys, before);
    await sys.run(BIN.btrfs, ['device', 'add', '-f', device, STORAGE_ROOT], { timeoutMs: 120_000 });

    // Runs in the background inside the kernel; progress shows in storage.status.
    const balance = (...filters: string[]) =>
      sys.run(BIN.btrfs, ['balance', 'start', '--bg', ...filters, STORAGE_ROOT]);
    const toMirror = layout === 'mirror' && before.dataProfile !== 'raid1';
    if (toMirror) {
      await balance('-dconvert=raid1', '-mconvert=raid1');
    } else if (before.metadataProfile !== 'raid1') {
      // Files stay where they are; only the (small) bookkeeping moves to two drives.
      await balance('-mconvert=raid1');
    }
    return { converting: toMirror };
  },
});

/**
 * Opens a pool that is missing a drive. A mirror keeps working on its remaining
 * drive; with files spread over the drives, only files on the remaining drives
 * can be read. If no drive is missing, just mounts it normally.
 *
 * A drive that was replaced (or removed) while it was unplugged still carries
 * an old copy of the pool's signature, and plugged back in it stops the pool
 * from opening. Such a drive is set aside (the kernel forgets it; nothing is
 * erased) and the pool is opened from its current drives.
 */
export const storageMountDegraded = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, []);
  },
  async run(_params, sys) {
    if (await poolMounted(sys)) return { degraded: false, staleDrives: [] as string[] };
    const show = await showPool(sys);
    if (!show.uuid) throw new ActionError('no_storage', 'No HornbillOS storage was found on the connected drives');
    const uuid = show.uuid;
    let missing = show.missing || show.devices.length < show.totalDevices;
    if (show.devices.length === 0) throw new ActionError('no_storage', 'None of the storage drives are connected');
    if (missing) await markReady(sys, uuid);
    await sys.run(BIN.mount, missing ? ['-o', 'degraded', STORAGE_ROOT] : [STORAGE_ROOT], { allowFail: true, timeoutMs: 120_000 });

    let staleDrives: string[] = [];
    if (!(await poolMounted(sys))) {
      staleDrives = await staleMembers(sys, show.devices.flatMap((d) => (d.path ? [d.path] : [])));
      if (staleDrives.length === 0) throw new ActionError('command_failed', 'The storage drives could not be opened');
      const current = show.devices.filter((d) => d.path && !staleDrives.includes(d.path));
      missing = show.missing || current.length < show.totalDevices;
      // systemd may be waiting on the old drive: tell it the pool's drives are
      // ready. That has udev scan them again, so forget the old ones after.
      await markReady(sys, uuid);
      for (const path of staleDrives) await sys.run(BIN.btrfs, ['device', 'scan', '--forget', path], { allowFail: true });
      const options = [...KERNEL_MOUNT_OPTIONS, ...(missing ? ['degraded'] : [])].join(',');
      await sys.run(BIN.mount, ['-t', 'btrfs', '-o', options, current[0]!.path!, STORAGE_ROOT], { timeoutMs: 120_000 });
    }
    if (!(await poolMounted(sys))) throw new ActionError('command_failed', 'The storage was opened but closed again at once');
    // Apps started before the storage was there; start them again on top of it.
    const docker = await sys.run(BIN.systemctl, ['is-enabled', '--quiet', 'docker.service'], { allowFail: true });
    if (docker.code === 0) await sys.run(BIN.systemctl, ['restart', 'docker.service'], { allowFail: true, timeoutMs: 180_000 });
    return { degraded: missing, staleDrives };
  },
});

/** The fstab options that mean something to the kernel, for mounting by hand. */
const KERNEL_MOUNT_OPTIONS = MOUNT_OPTIONS.split(',').filter((o) => o !== 'defaults' && o !== 'nofail' && !o.startsWith('x-systemd.'));

/**
 * systemd waits for every drive of a btrfs pool, and unmounts one opened
 * without them. Tell it the drives that are here are ready.
 */
async function markReady(sys: Sys, uuid: string): Promise<void> {
  await sys.mkdir('/run/udev/rules.d', 0o755);
  await sys.writeFile(DEGRADED_RULE, `ENV{ID_FS_UUID}=="${uuid}", ENV{SYSTEMD_READY}="1"\n`);
  await sys.run(BIN.udevadm, ['control', '--reload'], { allowFail: true });
  await sys.run(BIN.udevadm, ['trigger', '--settle', '--subsystem-match=block', `--property-match=ID_FS_UUID=${uuid}`], {
    allowFail: true,
  });
}

/** Drives whose copy of the pool's signature is older than the newest one: left behind by a replace or removal. */
async function staleMembers(sys: Sys, paths: string[]): Promise<string[]> {
  const generations = new Map<string, number>();
  for (const path of paths) {
    const { stdout } = await sys.run(BIN.btrfs, ['inspect-internal', 'dump-super', path], { allowFail: true });
    const generation = parseGeneration(stdout);
    if (generation !== null) generations.set(path, generation);
  }
  const newest = Math.max(...generations.values());
  return [...generations].filter(([, g]) => g < newest).map(([path]) => path);
}

/** The "generation" line of `btrfs inspect-internal dump-super`. */
export function parseGeneration(text: string): number | null {
  const m = /^generation\s+(\d+)$/m.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * Copies everything from a failing or missing drive onto a new one (btrfs
 * replace, which runs on in the kernel; progress shows in storage.status).
 * A drive that is still there is only read from where no other copy exists.
 */
export const storageReplace = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['devid', 'device', 'eraseExisting']);
    return {
      devid: int(params, 'devid', 1, 1000),
      device: str(params, 'device', DISK_PATH, 'disk'),
      eraseExisting: bool(params, 'eraseExisting', false),
    };
  },
  async run({ devid, device, eraseExisting }, sys) {
    const pool = await idlePool(sys);
    const old = poolDevice(pool, devid);
    const [disk] = await eligibleDisks(sys, [device], eraseExisting);
    if (old.size > 0 && disk!.size < old.size) {
      throw new ActionError('too_small', `${device} is smaller than the drive it would replace`);
    }
    await wipe(sys, disk!);
    await useOwnId(sys, pool);
    await sys.run(
      BIN.btrfs,
      ['replace', 'start', '-f', ...(old.path ? ['-r'] : []), String(devid), device, STORAGE_ROOT],
      { timeoutMs: 120_000 },
    );
    return { started: true };
  },
});

/**
 * After a replace: lets the pool use all of the new drive (it may be bigger)
 * and starts its error counters from zero.
 */
export const storageFinishReplace = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['devid']);
    return { devid: int(params, 'devid', 1, 1000) };
  },
  async run({ devid }, sys) {
    const pool = await idlePool(sys);
    const dev = poolDevice(pool, devid);
    await sys.run(BIN.btrfs, ['filesystem', 'resize', `${devid}:max`, STORAGE_ROOT], { allowFail: true });
    if (dev.path) await sys.run(BIN.btrfs, ['device', 'stats', '-z', dev.path], { allowFail: true });
    return { dataProfile: pool.dataProfile, metadataProfile: pool.metadataProfile };
  },
});

/**
 * Opens storage normally again after a missing drive was replaced: apps and
 * file sharing stop for a moment while it is unmounted and mounted. If
 * something keeps it busy, it stays as it is until the server restarts.
 */
export const storageReopen = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, []);
  },
  async run(_params, sys) {
    const pool = await idlePool(sys);
    if (!pool.restartNeeded && !pool.tempFsid) return { reopened: false, restartNeeded: false };
    await reopenStorage(sys, pool);
    const after = await poolStatus(sys);
    const still = after.state === 'ready' && (after.restartNeeded || after.tempFsid);
    return { reopened: !still, restartNeeded: still };
  },
});

/**
 * Unmounts and mounts storage, from one of its current drives, with apps and
 * file sharing stopped meanwhile. Old storage drives are set aside first. If
 * something keeps storage busy it stays open as it was.
 */
async function reopenStorage(sys: Sys, pool: Ready): Promise<void> {
  const members = pool.devices.flatMap((d) => (d.path ? [d.path] : []));
  await forgetOldDrives(sys, members);
  const stopped: string[] = [];
  for (const unit of ['docker.socket', 'docker.service', 'smbd.service']) {
    const active = await sys.run(BIN.systemctl, ['is-active', '--quiet', unit], { allowFail: true });
    if (active.code !== 0) continue;
    await sys.run(BIN.systemctl, ['stop', unit], { allowFail: true, timeoutMs: 180_000 });
    stopped.push(unit);
  }
  const unmounted = (await sys.run(BIN.umount, [STORAGE_ROOT], { allowFail: true, timeoutMs: 120_000 })).code === 0;
  if (unmounted) {
    await sys.removeFile(DEGRADED_RULE);
    await sys.run(BIN.udevadm, ['control', '--reload'], { allowFail: true });
    const mount = (extra: string[]) =>
      sys.run(BIN.mount, ['-t', 'btrfs', '-o', [...KERNEL_MOUNT_OPTIONS, ...extra].join(','), members[0]!, STORAGE_ROOT], {
        allowFail: true,
        timeoutMs: 120_000,
      });
    // Never leave storage closed: fall back to opening it without a drive.
    if ((await mount([])).code !== 0) await mount(['degraded']);
  }
  for (const unit of stopped.reverse()) {
    await sys.run(BIN.systemctl, ['start', unit], { allowFail: true, timeoutMs: 180_000 });
  }
  if (!(await poolMounted(sys))) throw new ActionError('command_failed', 'Storage could not be opened again');
}

/** Makes the kernel forget drives labelled as storage that the pool does not use (nothing is erased). */
async function forgetOldDrives(sys: Sys, members: string[]): Promise<void> {
  const all = (await listBlockDevices(sys)).flatMap(function walk(d): typeof d[] {
    return [d, ...(d.children ?? []).flatMap(walk)];
  });
  for (const d of all) {
    if (d.fstype === 'btrfs' && d.label === STORAGE_LABEL && !members.includes(d.path)) {
      await sys.run(BIN.btrfs, ['device', 'scan', '--forget', d.path], { allowFail: true });
    }
  }
}

async function hasTempFsid(sys: Sys, uuid: string | null): Promise<boolean> {
  if (!uuid) return false;
  try {
    return (await sys.readFile(`/sys/fs/btrfs/${uuid}/temp_fsid`)).trim() === '1';
  } catch {
    return false;
  }
}

/**
 * Before adding or replacing a drive: a pool mounted under a temporary ID
 * (see tempFsid) is opened again under its own, now that the new drive has
 * been erased.
 */
async function useOwnId(sys: Sys, pool: Ready): Promise<void> {
  if (!pool.tempFsid) return;
  await reopenStorage(sys, pool);
  const after = await poolStatus(sys);
  if (after.state === 'ready' && after.tempFsid) {
    throw new ActionError('old_drive', 'A drive with an old copy of storage is connected; erase or unplug it, then try again');
  }
}

/**
 * Changes how files are kept, in the background. "mirror" with soft only
 * converts what is not mirrored yet: files written while a drive was missing,
 * or an interrupted conversion. "single" prepares a pool to go down to one drive.
 */
export const storageConvert = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['layout', 'soft']);
    const layout = params.layout;
    if (layout !== 'mirror' && layout !== 'single') {
      throw new ActionError('invalid_params', 'layout must be "mirror" or "single"');
    }
    return { layout: layout as 'mirror' | 'single', soft: bool(params, 'soft', true) };
  },
  async run({ layout, soft }, sys) {
    const pool = await idlePool(sys);
    // Going to one drive is allowed with a drive missing: it is how a mirror
    // that lost a drive carries on without a replacement.
    if (layout === 'mirror' && pool.missingDevices) {
      throw new ActionError('degraded', 'A storage drive is missing; replace or remove it first');
    }
    if (layout === 'mirror' && pool.devices.length < 2) {
      throw new ActionError('one_drive', 'Keeping copies needs at least two drives');
    }
    const s = soft ? ',soft' : '';
    const filters = layout === 'mirror' ? [`-dconvert=raid1${s}`, `-mconvert=raid1${s}`] : [`-dconvert=single${s}`, `-mconvert=dup${s}`];
    await sys.run(BIN.btrfs, ['balance', 'start', '--bg', ...filters, STORAGE_ROOT]);
    return { started: true };
  },
});

/**
 * Takes a drive out of the pool, moving its share of the files onto the others
 * first. It can take hours, so it runs as its own systemd unit; progress is the
 * drive's "used" falling to zero. Works for a missing drive too, if the others
 * hold a copy of everything.
 */
export const storageRemoveDisk = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['devid']);
    return { devid: int(params, 'devid', 1, 1000) };
  },
  async run({ devid }, sys) {
    const pool = await idlePool(sys);
    poolDevice(pool, devid);
    if (pool.restartNeeded) throw restartNeeded();
    const left = pool.devices.length - 1;
    if (left < 1) throw new ActionError('last_drive', 'The last storage drive cannot be removed');
    if (left === 1 && (pool.dataProfile !== 'single' || pool.metadataProfile === 'raid1')) {
      throw new ActionError('convert_first', 'Stop keeping copies before going down to one drive');
    }
    await sys.run(BIN.systemctl, ['reset-failed', REMOVE_UNIT], { allowFail: true });
    await sys.run(BIN.systemdRun, [
      `--unit=${REMOVE_UNIT}`,
      `--description=HornbillOS: removing storage drive ${devid}`,
      '--property=Nice=10',
      '--property=IOSchedulingClass=best-effort',
      BIN.btrfs,
      'device',
      'remove',
      String(devid),
      STORAGE_ROOT,
    ]);
    return { started: true };
  },
});

/** Starts the storage check now (the same one that runs monthly). */
export const storageScrub = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, []);
  },
  async run(_params, sys) {
    await requirePool(sys);
    await sys.run(BIN.systemctl, ['start', '--no-block', SCRUB_UNIT]);
    return { started: true };
  },
});
