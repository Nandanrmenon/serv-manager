import type { MockHelper } from '../helper/mock.ts';
import type { PoolStatus } from '../storage/types.ts';
import type { SystemInfo, SystemProvider, SystemStats, VolumeUsage } from './types.ts';
import { PRODUCT_VERSION } from '../version.ts';

const GiB = 1024 ** 3;

/** Moves a value randomly but smoothly, so mock charts look alive. */
function wander(value: number, step: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value + (Math.random() - 0.5) * 2 * step));
}

/**
 * Fake machine for building the UI on Windows/macOS. It looks like a small
 * home server; drives and storage come from the MockHelper.
 */
export class MockSystem implements SystemProvider {
  readonly mode = 'mock' as const;
  private readonly bootTime = new Date(Date.now() - 3 * 86_400_000 - 5 * 3_600_000);
  private cpu = 12;
  private memUsed = 3.1 * GiB;
  private rx = 400_000;
  private tx = 80_000;
  private readonly helper: MockHelper;

  constructor(helper: MockHelper) {
    this.helper = helper;
  }

  addresses(): string[] {
    return ['192.168.1.20'];
  }

  async info(): Promise<SystemInfo> {
    return {
      hostname: this.helper.hostname,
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
      volumes: await this.volumes(),
    };
  }

  private async volumes(): Promise<VolumeUsage[]> {
    const volumes: VolumeUsage[] = [{ label: 'System', mountPoint: '/', total: 240 * GiB, used: Math.round(18.4 * GiB) }];
    const pool = await this.helper.call<PoolStatus>('storage.status');
    if (pool.state === 'ready') {
      volumes.push({ label: 'Storage', mountPoint: pool.mountPoint, total: pool.total, used: pool.used });
    }
    return volumes;
  }
}
