import fs from 'node:fs/promises';
import os from 'node:os';
import type { HelperClient } from '../helper/client.ts';
import { PRODUCT_VERSION } from '../version.ts';
import type { Disk, DiskKind, Partition, SystemInfo, SystemProvider, SystemStats, VolumeUsage } from './types.ts';

interface CpuSample {
  idle: number;
  total: number;
}

interface NetSample {
  at: number;
  rx: number;
  tx: number;
}

/** Interfaces that are not real network links (containers, bridges, loopback). */
const VIRTUAL_NIC = /^(lo|docker\d*|veth|br-|virbr|vnet|tailscale|zt|wg)/;

/** Filesystems shown on the dashboard. The storage module will add to this later. */
const WATCHED_VOLUMES: { label: string; mountPoint: string }[] = [
  { label: 'System', mountPoint: '/' },
  { label: 'Storage', mountPoint: '/srv/storage' },
];

export class LinuxSystem implements SystemProvider {
  readonly mode = 'real' as const;
  private readonly helper: HelperClient;
  private lastCpu: CpuSample | null = null;
  private lastNet: NetSample | null = null;

  constructor(helper: HelperClient) {
    this.helper = helper;
  }

  async info(): Promise<SystemInfo> {
    const cpus = os.cpus();
    return {
      hostname: os.hostname(),
      os: await readOsName(),
      kernel: os.release(),
      cpuModel: cpus[0]?.model.trim() ?? 'Unknown CPU',
      cpuCores: cpus.length,
      memoryTotal: os.totalmem(),
      bootTime: new Date(Date.now() - os.uptime() * 1000).toISOString(),
      productVersion: PRODUCT_VERSION,
    };
  }

  async stats(): Promise<SystemStats> {
    const [cpuPercent, memory, network, volumes] = await Promise.all([
      this.sampleCpu(),
      readMemory(),
      this.sampleNetwork(),
      readVolumes(),
    ]);
    const [l1, l5, l15] = os.loadavg() as [number, number, number];
    return {
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(os.uptime()),
      cpuPercent,
      loadAverage: [round2(l1), round2(l5), round2(l15)],
      memory,
      network,
      volumes,
    };
  }

  async disks(): Promise<Disk[]> {
    const tree = await this.helper.call<LsblkOutput>('disks.list');
    return parseLsblk(tree);
  }

  /** CPU usage since the previous call, from /proc/stat. */
  private async sampleCpu(): Promise<number> {
    const text = await fs.readFile('/proc/stat', 'utf8');
    const fields = text.split('\n', 1)[0]!.trim().split(/\s+/).slice(1).map(Number);
    // user nice system idle iowait irq softirq steal
    const idle = (fields[3] ?? 0) + (fields[4] ?? 0);
    const total = fields.slice(0, 8).reduce((a, b) => a + b, 0);
    const previous = this.lastCpu;
    this.lastCpu = { idle, total };
    if (!previous || total === previous.total) return 0;
    const busy = 1 - (idle - previous.idle) / (total - previous.total);
    return Math.round(Math.max(0, Math.min(1, busy)) * 1000) / 10;
  }

  /** Bytes per second since the previous call, from /proc/net/dev. */
  private async sampleNetwork(): Promise<SystemStats['network']> {
    const text = await fs.readFile('/proc/net/dev', 'utf8');
    let rx = 0;
    let tx = 0;
    for (const line of text.split('\n').slice(2)) {
      const [name, data] = line.split(':');
      if (!name || !data || VIRTUAL_NIC.test(name.trim())) continue;
      const cols = data.trim().split(/\s+/).map(Number);
      rx += cols[0] ?? 0;
      tx += cols[8] ?? 0;
    }
    const now = Date.now();
    const previous = this.lastNet;
    this.lastNet = { at: now, rx, tx };
    if (!previous) return { rxPerSecond: 0, txPerSecond: 0 };
    const seconds = (now - previous.at) / 1000 || 1;
    return {
      rxPerSecond: Math.max(0, Math.round((rx - previous.rx) / seconds)),
      txPerSecond: Math.max(0, Math.round((tx - previous.tx) / seconds)),
    };
  }
}

async function readOsName(): Promise<string> {
  try {
    const text = await fs.readFile('/etc/os-release', 'utf8');
    const match = /^PRETTY_NAME="?([^"\n]*)"?/m.exec(text);
    return match?.[1] ?? 'Linux';
  } catch {
    return 'Linux';
  }
}

async function readMemory(): Promise<SystemStats['memory']> {
  const text = await fs.readFile('/proc/meminfo', 'utf8');
  const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0) * 1024;
  const total = kb('MemTotal');
  const available = kb('MemAvailable');
  return { total, used: total - available, available };
}

async function readVolumes(): Promise<VolumeUsage[]> {
  const result: VolumeUsage[] = [];
  for (const volume of WATCHED_VOLUMES) {
    try {
      const st = await fs.statfs(volume.mountPoint);
      const total = st.blocks * st.bsize;
      const used = total - st.bfree * st.bsize;
      // Skip a storage path that is just a folder on the system disk (not mounted yet).
      if (volume.mountPoint !== '/' && !(await isMountPoint(volume.mountPoint))) continue;
      result.push({ ...volume, total, used });
    } catch {
      // Not present on this machine.
    }
  }
  return result;
}

async function isMountPoint(dir: string): Promise<boolean> {
  const mounts = await fs.readFile('/proc/self/mounts', 'utf8');
  return mounts.split('\n').some((line) => line.split(' ')[1] === dir);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ---- lsblk parsing -------------------------------------------------------

/** Shape of `lsblk --json --bytes --output ...` as requested by the helper. */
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
  mountpoints: (string | null)[];
  children?: LsblkDevice[];
}

export interface LsblkOutput {
  blockdevices: LsblkDevice[];
}

const SYSTEM_MOUNTS = new Set(['/', '/boot', '/boot/efi']);

function hasSystemMount(dev: LsblkDevice): boolean {
  if (dev.mountpoints.some((m) => m !== null && SYSTEM_MOUNTS.has(m))) return true;
  return (dev.children ?? []).some(hasSystemMount);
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

export function parseLsblk(output: LsblkOutput): Disk[] {
  return output.blockdevices
    .filter((dev) => dev.type === 'disk' && !/^(zram|loop|sr)/.test(dev.name))
    .map((dev) => ({
      name: dev.name,
      path: dev.path,
      model: dev.model?.trim() || 'Unknown disk',
      serial: dev.serial?.trim() ?? '',
      size: dev.size,
      kind: diskKind(dev),
      isSystem: hasSystemMount(dev),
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
    }));
}
