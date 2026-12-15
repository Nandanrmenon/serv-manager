import { BIN, MOUNT_OPTIONS, PERSONAL_ROOT, STORAGE_LABEL, STORAGE_ROOT } from '../constants.ts';
import { eligibleDisks, listBlockDevices, poolMounted, requirePool, wipe } from '../disks.ts';
import { ActionError, type Sys } from '../sys.ts';
import { bool, DISK_PATH, onlyKeys, str, strList } from '../validate.ts';
import { action } from './types.ts';

// ---- parsers (exported for tests) -------------------------------------------

export interface PoolDevice {
  devid: number;
  path: string | null;
  size: number;
  errors: number;
}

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

export function parseShow(text: string): { uuid: string | null; devices: PoolDevice[]; missing: boolean } {
  const devices = [...text.matchAll(/devid\s+(\d+)\s+size\s+(\d+)\s+used\s+\d+\s+path\s+(\S+)/g)].map((m) => ({
    devid: Number(m[1]),
    size: Number(m[2]),
    path: m[3]!.startsWith('<') ? null : m[3]!, // "<missing disk>"
    errors: 0,
  }));
  return {
    uuid: /uuid:\s+([0-9a-f-]{36})/.exec(text)?.[1] ?? null,
    devices,
    missing: /missing/i.test(text),
  };
}

/** Sums the error counters per device from `btrfs device stats`. */
export function parseDeviceStats(text: string): Map<string, number> {
  const totals = new Map<string, number>();
  for (const m of text.matchAll(/^\[([^\]]+)\]\.\w+\s+(\d+)/gm)) {
    totals.set(m[1]!, (totals.get(m[1]!) ?? 0) + Number(m[2]));
  }
  return totals;
}

export function parseBalance(text: string): { running: boolean; percent: number | null } {
  if (/No balance found/i.test(text)) return { running: false, percent: null };
  const m = /(\d+) out of about (\d+) chunks balanced/.exec(text);
  const running = /is running|is paused/i.test(text);
  if (!m) return { running, percent: null };
  const total = Number(m[2]);
  return { running, percent: total > 0 ? Math.min(100, Math.round((Number(m[1]) / total) * 100)) : null };
}

export function parseScrub(text: string): { lastRun: string | null; status: string | null; errorsFound: boolean } {
  return {
    lastRun: /Scrub started:\s+(.+)$/m.exec(text)?.[1]?.trim() ?? null,
    status: /^Status:\s+(\w+)/m.exec(text)?.[1] ?? null,
    errorsFound: /Error summary:/.test(text) && !/Error summary:\s+no errors found/.test(text),
  };
}

// ---- actions ----------------------------------------------------------------

async function poolStatus(sys: Sys) {
  if (!(await poolMounted(sys))) {
    // A pool that exists but is not mounted usually means a drive is missing.
    const known = (await listBlockDevices(sys)).some(function hasLabel(d): boolean {
      return d.label === STORAGE_LABEL || (d.children ?? []).some(hasLabel);
    });
    return { state: known ? 'unavailable' : 'none' } as const;
  }

  const btrfs = (args: string[]) => sys.run(BIN.btrfs, args, { allowFail: true }).then((r) => r.stdout);
  const [usageText, showText, statsText, balanceText, scrubText] = await Promise.all([
    btrfs(['filesystem', 'usage', '-b', STORAGE_ROOT]),
    btrfs(['filesystem', 'show', '--raw', STORAGE_ROOT]),
    btrfs(['device', 'stats', STORAGE_ROOT]),
    btrfs(['balance', 'status', STORAGE_ROOT]),
    btrfs(['scrub', 'status', STORAGE_ROOT]),
  ]);

  const usage = parseUsage(usageText);
  const show = parseShow(showText);
  const errors = parseDeviceStats(statsText);
  const devices = show.devices.map((d) => ({ ...d, errors: d.path ? (errors.get(d.path) ?? 0) : 0 }));

  return {
    state: 'ready',
    uuid: show.uuid,
    mountPoint: STORAGE_ROOT,
    ...usage,
    missingDevices: usage.missingDevices || show.missing,
    devices,
    balance: parseBalance(balanceText),
    scrub: parseScrub(scrubText),
  } as const;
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
    await requirePool(sys);
    const before = await poolStatus(sys);
    if (before.state !== 'ready') throw new ActionError('no_storage', 'Storage is not available');
    if (before.missingDevices) {
      throw new ActionError('degraded', 'A storage drive is missing; fix that before adding another');
    }
    if (before.balance.running) throw new ActionError('busy', 'Storage is still reorganising; try again later');

    const [disk] = await eligibleDisks(sys, [device], eraseExisting);
    await wipe(sys, disk!);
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
