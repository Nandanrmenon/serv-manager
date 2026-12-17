import type { DiskKind } from './disks.ts';
import type { ErrorCounts } from './types.ts';

/** What the helper's disks.health returns per drive (see helper/src/actions/health.ts). */
export interface SmartReport {
  path: string;
  supported: boolean;
  asleep: boolean;
  passed: boolean | null;
  temperature: number | null;
  powerOnHours: number | null;
  reallocated: number | null;
  pending: number | null;
  uncorrectable: number | null;
  crcErrors: number | null;
  percentUsed: number | null;
  availableSpare: number | null;
  spareThreshold: number | null;
  mediaErrors: number | null;
  criticalWarning: number | null;
}

/**
 *  good    – nothing to worry about
 *  watch   – early signs of wear or a loose cable; keep an eye on it
 *  failing – replace it soon
 *  unknown – the drive does not report its health (USB adapters, virtual drives)
 */
export type HealthStatus = 'good' | 'watch' | 'failing' | 'unknown';

export interface DriveHealth {
  status: HealthStatus;
  /** Plain-language reasons, worst first. Empty when good. */
  reasons: string[];
  /** Asleep when last asked; the rest is from the last time it was awake. */
  asleep: boolean;
  temperature: number | null;
  powerOnHours: number | null;
  /** Share of its rated life used (SSDs). */
  wear: number | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Turns SMART values and btrfs's error counters into one verdict. Thresholds
 * follow what large drive fleets have seen predict failure: any unreadable
 * sector is serious, a few swapped-out sectors are worth watching.
 */
export function assessHealth(
  smart: SmartReport | undefined,
  errors: ErrorCounts | undefined,
  kind: DiskKind,
  mirrored: boolean,
): DriveHealth {
  const failing: string[] = [];
  const watch: string[] = [];
  const s = smart?.supported ? smart : undefined;

  if (s) {
    if (s.passed === false) failing.push('The drive’s own health check failed.');
    const unreadable = Math.max(s.pending ?? 0, s.uncorrectable ?? 0);
    if (unreadable > 0) failing.push(`${plural(unreadable, 'part')} of the drive can no longer be read.`);
    if ((s.reallocated ?? 0) >= 100) {
      failing.push(`${s.reallocated} worn-out parts of the drive have been replaced with spares.`);
    } else if ((s.reallocated ?? 0) > 0) {
      watch.push(`${plural(s.reallocated!, 'worn-out part')} of the drive ${s.reallocated === 1 ? 'has' : 'have'} been replaced with spares.`);
    }
    if ((s.criticalWarning ?? 0) !== 0) failing.push('The drive reports a critical warning.');
    if (s.availableSpare !== null && s.spareThreshold !== null && s.spareThreshold > 0 && s.availableSpare <= s.spareThreshold) {
      failing.push('The drive has run out of spare space to replace worn-out parts.');
    }
    if ((s.percentUsed ?? 0) >= 100) failing.push('The drive has reached the end of its rated life.');
    else if ((s.percentUsed ?? 0) >= 90) watch.push(`The drive has used ${s.percentUsed}% of its rated life.`);
    if ((s.mediaErrors ?? 0) > 0) watch.push(`The drive has had ${plural(s.mediaErrors!, 'error')} reading its data.`);
    if ((s.crcErrors ?? 0) > 0) {
      watch.push('Data was garbled between the drive and the computer. Check that its cable is firmly connected.');
    }
    const hot = kind === 'nvme' ? 75 : 55;
    if ((s.temperature ?? 0) >= hot) watch.push(`The drive is running hot (${s.temperature} °C). Check that air can reach it.`);
  }

  if (errors) {
    const io = errors.read + errors.write + errors.flush;
    if (errors.corruption > 0) {
      watch.push(
        `The drive returned damaged data ${plural(errors.corruption, 'time')}.` +
          (mirrored ? ' HornbillOS repaired it from the copy on the other drive.' : ''),
      );
    }
    if (io > 0) watch.push(`The drive failed to read or write ${plural(io, 'time')}. Check its cable; replace it if this keeps happening.`);
    if (errors.generation > 0) watch.push('The drive lost some writes, for example after a power cut.');
  }

  const status: HealthStatus =
    failing.length > 0 ? 'failing' : watch.length > 0 ? 'watch' : s ? 'good' : 'unknown';
  const reasons = [...failing, ...watch];
  if (status === 'unknown') {
    reasons.push(
      kind === 'virtual'
        ? 'Virtual drives do not report their health.'
        : kind === 'usb'
          ? 'This drive’s USB adapter does not pass on its health.'
          : 'This drive does not report its health.',
    );
  }
  return {
    status,
    reasons,
    asleep: smart?.asleep ?? false,
    temperature: s?.temperature ?? null,
    powerOnHours: s?.powerOnHours ?? null,
    wear: s?.percentUsed ?? null,
  };
}
