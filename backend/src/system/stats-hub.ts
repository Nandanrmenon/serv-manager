import type { FastifyBaseLogger } from 'fastify';
import type { SystemProvider, SystemStats } from './types.ts';

type Listener = (stats: SystemStats) => void;

/**
 * Samples system stats on one timer and shares each sample with every open
 * dashboard. Sampling only runs while someone is listening. Rates (CPU %,
 * network speed) are deltas between samples, so there must be one sampler.
 */
export class StatsHub {
  private readonly listeners = new Set<Listener>();
  private timer: NodeJS.Timeout | null = null;
  private latest: SystemStats | null = null;
  private readonly system: SystemProvider;
  private readonly log: FastifyBaseLogger;
  private readonly intervalMs: number;

  constructor(system: SystemProvider, log: FastifyBaseLogger, intervalMs = 2000) {
    this.system = system;
    this.log = log;
    this.intervalMs = intervalMs;
  }

  /** The newest sample, taking one now if none is recent. */
  async current(): Promise<SystemStats> {
    if (this.latest && Date.now() - Date.parse(this.latest.timestamp) < this.intervalMs * 2) {
      return this.latest;
    }
    return this.sample();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    if (this.latest) listener(this.latest);
    if (!this.timer) {
      void this.sample();
      this.timer = setInterval(() => void this.sample(), this.intervalMs);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    };
  }

  private async sample(): Promise<SystemStats> {
    try {
      const stats = await this.system.stats();
      this.latest = stats;
      for (const listener of this.listeners) listener(stats);
      return stats;
    } catch (err) {
      this.log.error({ err }, 'Failed to sample system stats');
      throw err;
    }
  }
}
