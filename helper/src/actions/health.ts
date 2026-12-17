import { BIN } from '../constants.ts';
import { listBlockDevices } from '../disks.ts';
import type { Sys } from '../sys.ts';
import { DISK_PATH, onlyKeys } from '../validate.ts';
import { action } from './types.ts';

/**
 * What a drive says about itself (SMART), in a form that does not depend on
 * the kind of drive. The API turns it into "good", "watch" or "failing".
 */
export interface SmartReport {
  path: string;
  /** The drive answered SMART questions (USB adapters and virtual drives often cannot). */
  supported: boolean;
  /** Spun down; not woken just to ask. */
  asleep: boolean;
  /** The drive's own overall verdict. */
  passed: boolean | null;
  temperature: number | null;
  powerOnHours: number | null;
  // Hard drives and SATA SSDs (attribute raw values).
  /** Sectors that failed and were swapped for spares (5). */
  reallocated: number | null;
  /** Sectors that could not be read and wait to be swapped (197). */
  pending: number | null;
  /** Sectors that could not be read at all (198). */
  uncorrectable: number | null;
  /** Transfer errors between drive and computer, usually a cable (199). */
  crcErrors: number | null;
  // NVMe.
  /** How much of its rated life the drive has used (can pass 100). */
  percentUsed: number | null;
  availableSpare: number | null;
  spareThreshold: number | null;
  mediaErrors: number | null;
  /** NVMe critical warning bits; 0 when fine. */
  criticalWarning: number | null;
}

type Json = Record<string, any>;

function attribute(json: Json, id: number): number | null {
  const row = (json.ata_smart_attributes?.table as Json[] | undefined)?.find((a) => a.id === id);
  const raw = row?.raw?.value;
  // Some drives pack extra data into the high bytes; the count is the low 16 bits.
  return typeof raw === 'number' ? (id === 194 ? raw & 0xff : raw) : null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Reads `smartctl --json` output (any exit status). */
export function parseSmart(path: string, json: Json): SmartReport {
  const messages: string[] = (json.smartctl?.messages ?? []).map((m: Json) => String(m.string ?? ''));
  const asleep = messages.some((m) => /STANDBY|SLEEP/i.test(m));
  const nvme = json.nvme_smart_health_information_log as Json | undefined;
  const exit = Number(json.smartctl?.exit_status ?? 0);
  // Bits 0-1: the command line was wrong or the drive could not be opened.
  const supported = !asleep && (exit & 0b11) === 0 && json.smart_support?.available !== false;
  return {
    path,
    supported,
    asleep,
    passed: typeof json.smart_status?.passed === 'boolean' ? json.smart_status.passed : null,
    temperature: num(json.temperature?.current) ?? num(nvme?.temperature),
    powerOnHours: num(json.power_on_time?.hours) ?? num(nvme?.power_on_hours),
    reallocated: attribute(json, 5),
    pending: attribute(json, 197),
    uncorrectable: attribute(json, 198),
    crcErrors: attribute(json, 199),
    percentUsed: num(nvme?.percentage_used),
    availableSpare: num(nvme?.available_spare),
    spareThreshold: num(nvme?.available_spare_threshold),
    mediaErrors: num(nvme?.media_errors),
    criticalWarning: num(nvme?.critical_warning),
  };
}

/** Asks every drive for its SMART health, without waking drives that are asleep. */
export const disksHealth = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, []);
  },
  async run(_params, sys: Sys) {
    const disks = (await listBlockDevices(sys)).filter((d) => d.type === 'disk' && DISK_PATH.test(d.path));
    const reports = await Promise.all(
      disks.map(async (d) => {
        const res = await sys.run(BIN.smartctl, ['--json=c', '--all', '--nocheck=standby', d.path], {
          allowFail: true,
          timeoutMs: 30_000,
        });
        try {
          return parseSmart(d.path, JSON.parse(res.stdout) as Json);
        } catch {
          return parseSmart(d.path, { smartctl: { exit_status: 2 } });
        }
      }),
    );
    return { drives: reports };
  },
});
