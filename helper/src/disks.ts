import { BIN, STORAGE_LABEL, STORAGE_ROOT } from './constants.ts';
import { ActionError, type Sys } from './sys.ts';

export interface BlockDevice {
  name: string;
  path: string;
  type: string;
  size: number;
  model: string | null;
  serial: string | null;
  rota: boolean;
  tran: string | null;
  fstype: string | null;
  label: string | null;
  uuid: string | null;
  mountpoints: (string | null)[];
  children?: BlockDevice[];
}

const COLUMNS = 'NAME,PATH,TYPE,SIZE,MODEL,SERIAL,ROTA,TRAN,FSTYPE,LABEL,UUID,MOUNTPOINTS';

export async function listBlockDevices(sys: Sys): Promise<BlockDevice[]> {
  const { stdout } = await sys.run(BIN.lsblk, ['--json', '--bytes', '--tree', '--output', COLUMNS]);
  try {
    return (JSON.parse(stdout) as { blockdevices: BlockDevice[] }).blockdevices;
  } catch {
    throw new ActionError('command_failed', 'lsblk returned invalid JSON');
  }
}

/** Every device in a tree: the disk, its partitions, and anything stacked on them. */
function walk(dev: BlockDevice): BlockDevice[] {
  return [dev, ...(dev.children ?? []).flatMap(walk)];
}

const SYSTEM_MOUNTS = new Set(['/', '/boot', '/boot/efi', '/usr', '/var', '/home', '[SWAP]']);

/** True if the OS runs from this disk: it holds /, /boot, swap or similar. */
export function isSystemDisk(dev: BlockDevice): boolean {
  return walk(dev).some((d) => d.mountpoints.some((m) => m !== null && SYSTEM_MOUNTS.has(m)));
}

export function isMounted(dev: BlockDevice): boolean {
  return walk(dev).some((d) => d.mountpoints.some((m) => m !== null));
}

export function isPoolMember(dev: BlockDevice): boolean {
  return walk(dev).some((d) => d.label === STORAGE_LABEL);
}

/** No partitions and no filesystem signature: safe to use without asking. */
export function isBlank(dev: BlockDevice): boolean {
  return !dev.fstype && (dev.children ?? []).length === 0;
}

/**
 * Looks up the requested disks and refuses any that must never be formatted.
 * The API checks the same things, but the helper does not trust it.
 */
export async function eligibleDisks(sys: Sys, paths: string[], eraseExisting: boolean): Promise<BlockDevice[]> {
  const devices = await listBlockDevices(sys);
  const members = await mountedMembers(sys);
  return paths.map((path) => {
    const dev = devices.find((d) => d.path === path);
    if (!dev || dev.type !== 'disk') throw new ActionError('not_found', `${path} is not a disk on this server`);
    if (isSystemDisk(dev)) throw new ActionError('system_disk', `${path} holds the operating system and cannot be used`);
    // The mounted pool's own list decides (lsblk's labels can lag behind a
    // drive btrfs has just written to). A labelled drive the running pool does
    // not use was replaced and then plugged back in, and may be reused.
    if (members ? members.has(dev.path) : isPoolMember(dev)) {
      throw new ActionError('in_use', `${path} is already part of your storage`);
    }
    if (isMounted(dev)) throw new ActionError('in_use', `${path} is in use (mounted)`);
    if (!isBlank(dev) && !eraseExisting) {
      throw new ActionError('has_data', `${path} has data on it; erasing it must be confirmed`);
    }
    return dev;
  });
}

/** Removes partition tables and filesystem signatures so mkfs/btrfs see a clean disk. */
export async function wipe(sys: Sys, dev: BlockDevice): Promise<void> {
  const parts = (dev.children ?? []).map((c) => c.path);
  for (const part of parts) await sys.run(BIN.wipefs, ['--all', part]);
  await sys.run(BIN.wipefs, ['--all', dev.path]);
  await sys.run(BIN.udevadm, ['settle'], { allowFail: true });
  // An old storage drive stays registered with the kernel after its signature
  // is gone, and the kernel then refuses to add it to the pool. (Not an error
  // for a drive that was never registered.)
  await sys.run(BIN.btrfs, ['device', 'scan', '--forget', dev.path], { allowFail: true });
}

/** True when the storage pool is mounted at /srv/storage. */
export async function poolMounted(sys: Sys): Promise<boolean> {
  const res = await sys.run(BIN.findmnt, ['--noheadings', '--output', 'FSTYPE', '--mountpoint', STORAGE_ROOT], {
    allowFail: true,
  });
  return res.code === 0 && res.stdout.trim() === 'btrfs';
}

export async function requirePool(sys: Sys): Promise<void> {
  if (!(await poolMounted(sys))) {
    throw new ActionError('no_storage', 'Storage is not set up or not available right now');
  }
}

/** Drives the mounted pool is using right now; null when it is not mounted. */
async function mountedMembers(sys: Sys): Promise<Set<string> | null> {
  if (!(await poolMounted(sys))) return null;
  const { stdout } = await sys.run(BIN.btrfs, ['filesystem', 'show', '--raw', STORAGE_ROOT], { allowFail: true });
  return new Set([...stdout.matchAll(/devid\s+\d+\s+size\s+\d+\s+used\s+\d+\s+path\s+(\/dev\/\S+)/g)].map((m) => m[1]!));
}
