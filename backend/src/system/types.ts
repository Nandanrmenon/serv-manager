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

export interface SystemProvider {
  readonly mode: 'mock' | 'real';
  info(): Promise<SystemInfo>;
  stats(): Promise<SystemStats>;
  /** The server's IPv4 addresses on the local network, for "connect by address". */
  addresses(): string[];
}
