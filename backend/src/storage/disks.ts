/** Shape of `lsblk --json --bytes --tree` as returned by the helper's disks.list. */
export interface LsblkDevice {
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
  uuid?: string | null;
  mountpoints: (string | null)[];
  children?: LsblkDevice[];
}

export interface LsblkOutput {
  blockdevices: LsblkDevice[];
}

export type DiskKind = 'hdd' | 'ssd' | 'nvme' | 'usb' | 'virtual' | 'unknown';

/**
 * What a drive is to the user:
 *  system  – HornbillOS runs from it; never offered for storage
 *  storage – already part of the storage pool
 *  empty   – blank; can be added without asking
 *  hasData – has partitions or a filesystem; adding it erases that data
 */
export type DiskRole = 'system' | 'storage' | 'empty' | 'hasData';

export interface Disk {
  /** Kernel name, e.g. "sda". */
  name: string;
  path: string;
  model: string;
  serial: string;
  size: number;
  kind: DiskKind;
  role: DiskRole;
  /** Mounted somewhere other than storage (e.g. a USB stick in use). Cannot be added. */
  inUse: boolean;
  partitions: Partition[];
}

export interface Partition {
  name: string;
  path: string;
  size: number;
  fsType: string | null;
  label: string | null;
  mountPoint: string | null;
}

export const STORAGE_LABEL = 'hornbill-storage';
const SYSTEM_MOUNTS = new Set(['/', '/boot', '/boot/efi', '/usr', '/var', '/home', '[SWAP]']);

function walk(dev: LsblkDevice): LsblkDevice[] {
  return [dev, ...(dev.children ?? []).flatMap(walk)];
}

function diskKind(dev: LsblkDevice): DiskKind {
  const model = (dev.model ?? '').toLowerCase();
  if (/qemu|vbox|virtual|vmware|msft/.test(model)) return 'virtual';
  if (dev.tran === 'nvme' || dev.name.startsWith('nvme')) return 'nvme';
  if (dev.tran === 'usb') return 'usb';
  return dev.rota ? 'hdd' : 'ssd';
}

function firstMount(dev: LsblkDevice): string | null {
  return dev.mountpoints.find((m): m is string => m !== null) ?? null;
}

function diskRole(dev: LsblkDevice): DiskRole {
  const all = walk(dev);
  if (all.some((d) => d.mountpoints.some((m) => m !== null && SYSTEM_MOUNTS.has(m)))) return 'system';
  if (all.some((d) => d.label === STORAGE_LABEL)) return 'storage';
  if (!dev.fstype && (dev.children ?? []).length === 0) return 'empty';
  return 'hasData';
}

export function parseLsblk(output: LsblkOutput): Disk[] {
  return output.blockdevices
    .filter((dev) => dev.type === 'disk' && !/^(zram|loop|sr)/.test(dev.name))
    .map((dev) => {
      const role = diskRole(dev);
      return {
        name: dev.name,
        path: dev.path,
        model: dev.model?.trim() || 'Unknown disk',
        serial: dev.serial?.trim() ?? '',
        size: dev.size,
        kind: diskKind(dev),
        role,
        inUse: role !== 'storage' && walk(dev).some((d) => d.mountpoints.some((m) => m !== null)),
        partitions: (dev.children ?? [])
          .filter((child) => child.type === 'part')
          .map(
            (part): Partition => ({
              name: part.name,
              path: part.path,
              size: part.size,
              fsType: part.fstype,
              label: part.label,
              // An LVM/crypt partition is mounted through its child volume.
              mountPoint: firstMount(part) ?? (part.children?.map(firstMount).find((m) => m !== null) ?? null),
            }),
          ),
      };
    });
}
