import type { Disk, SystemInfo, SystemProvider, SystemStats } from './types.ts';
import { PRODUCT_VERSION } from '../version.ts';

const GiB = 1024 ** 3;
const TB = 1000 ** 4;

/** Moves a value randomly but smoothly, so mock charts look alive. */
function wander(value: number, step: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value + (Math.random() - 0.5) * 2 * step));
}

/**
 * Fake machine for building the UI on Windows/macOS. It looks like a small
 * home server: one SSD for the system and two hard drives for storage.
 */
export class MockSystem implements SystemProvider {
  readonly mode = 'mock' as const;
  private readonly bootTime = new Date(Date.now() - 3 * 86_400_000 - 5 * 3_600_000);
  private cpu = 12;
  private memUsed = 3.1 * GiB;
  private rx = 400_000;
  private tx = 80_000;

  async info(): Promise<SystemInfo> {
    return {
      hostname: 'hornbill',
      os: 'HornbillOS (Ubuntu 24.04 LTS) [mock]',
      kernel: '6.8.0-49-generic',
      cpuModel: 'Intel(R) N100',
      cpuCores: 4,
      memoryTotal: 16 * GiB,
      bootTime: this.bootTime.toISOString(),
      productVersion: PRODUCT_VERSION,
    };
  }

  async stats(): Promise<SystemStats> {
    this.cpu = wander(this.cpu, 6, 1, 95);
    this.memUsed = wander(this.memUsed, 0.15 * GiB, 2 * GiB, 12 * GiB);
    this.rx = wander(this.rx, 250_000, 40_000, 12_000_000);
    this.tx = wander(this.tx, 60_000, 8_000, 3_000_000);
    const total = 16 * GiB;
    return {
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor((Date.now() - this.bootTime.getTime()) / 1000),
      cpuPercent: Math.round(this.cpu * 10) / 10,
      loadAverage: [
        +(this.cpu / 25).toFixed(2),
        +(this.cpu / 30).toFixed(2),
        +(this.cpu / 35).toFixed(2),
      ],
      memory: { total, used: Math.round(this.memUsed), available: Math.round(total - this.memUsed) },
      network: { rxPerSecond: Math.round(this.rx), txPerSecond: Math.round(this.tx) },
      volumes: [
        { label: 'System', mountPoint: '/', total: 240 * GiB, used: Math.round(18.4 * GiB) },
        { label: 'Storage', mountPoint: '/srv/storage', total: 4 * TB, used: 1.37 * TB },
      ],
    };
  }

  async disks(): Promise<Disk[]> {
    return [
      {
        name: 'nvme0n1',
        path: '/dev/nvme0n1',
        model: 'Samsung SSD 980 250GB',
        serial: 'S64DNX0R123456',
        size: 250_059_350_016,
        kind: 'nvme',
        isSystem: true,
        partitions: [
          { name: 'nvme0n1p1', path: '/dev/nvme0n1p1', size: 1_127_219_200, fsType: 'vfat', label: null, mountPoint: '/boot/efi' },
          { name: 'nvme0n1p2', path: '/dev/nvme0n1p2', size: 248_929_976_320, fsType: 'ext4', label: null, mountPoint: '/' },
        ],
      },
      {
        name: 'sda',
        path: '/dev/sda',
        model: 'WDC WD40EFZX-68AWUN0',
        serial: 'WD-WX12A3456789',
        size: 4_000_787_030_016,
        kind: 'hdd',
        isSystem: false,
        partitions: [
          { name: 'sda1', path: '/dev/sda1', size: 4_000_785_964_544, fsType: 'btrfs', label: 'hornbill-storage', mountPoint: '/srv/storage' },
        ],
      },
      {
        name: 'sdb',
        path: '/dev/sdb',
        model: 'ST4000VN006-3CW104',
        serial: 'ZW6123ABC',
        size: 4_000_787_030_016,
        kind: 'hdd',
        isSystem: false,
        partitions: [],
      },
    ];
  }
}
