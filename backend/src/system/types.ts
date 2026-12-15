/** Static facts about the machine; cheap to fetch, rarely changes. */
export interface SystemInfo {
  hostname: string;
  os: string;
  kernel: string;
  cpuModel: string;
  cpuCores: number;
  memoryTotal: number;
  bootTime: string;
  productVersion: string;
}

/** A live sample, pushed to the dashboard every few seconds. */
export interface SystemStats {
  timestamp: string;
  uptimeSeconds: number;
  /** 0–100, averaged over all cores since the previous sample. */
  cpuPercent: number;
  loadAverage: [number, number, number];
  memory: { total: number; used: number; available: number };
  /** Bytes per second, summed over physical interfaces. */
  network: { rxPerSecond: number; txPerSecond: number };
  /** Usage of the filesystems that matter to the user (system + storage). */
  volumes: VolumeUsage[];
}

export interface VolumeUsage {
  label: string;
  mountPoint: string;
  total: number;
  used: number;
}

export type DiskKind = 'hdd' | 'ssd' | 'nvme' | 'usb' | 'virtual' | 'unknown';

export interface Disk {
  /** Kernel name, e.g. "sda". */
  name: string;
  path: string;
  model: string;
  serial: string;
  size: number;
  kind: DiskKind;
  /** The disk the OS is installed on; never offered for storage. */
  isSystem: boolean;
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

export interface SystemProvider {
  readonly mode: 'mock' | 'real';
  info(): Promise<SystemInfo>;
  stats(): Promise<SystemStats>;
  disks(): Promise<Disk[]>;
}
