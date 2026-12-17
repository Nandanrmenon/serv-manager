/** What the helper's storage.status returns. */
export type PoolStatus =
  | { state: 'none' }
  /** The pool exists on disk but is not mounted, usually because a drive is missing. */
  | { state: 'unavailable'; missingDevices: boolean; devicesFound: number; totalDevices: number }
  | ReadyPool;

/** btrfs's per-drive error counters. */
export interface ErrorCounts {
  write: number;
  read: number;
  flush: number;
  /** Data that did not match its checksum. */
  corruption: number;
  /** Writes the drive said it made but did not. */
  generation: number;
}

export interface PoolDevice {
  devid: number;
  /** Null when the drive is missing. */
  path: string | null;
  size: number;
  /** Bytes of the pool on this drive. */
  used: number;
  errors: number;
  errorCounts: ErrorCounts;
}

export interface ReadyPool {
  state: 'ready';
  uuid: string | null;
  mountPoint: string;
  /** Usable bytes after mirroring. */
  total: number;
  used: number;
  free: number;
  /** "single", "dup", "raid1", or "mixed" while converting. */
  dataProfile: string;
  /** btrfs's own bookkeeping: "dup" on one drive, "raid1" on more. */
  metadataProfile: string;
  missingDevices: boolean;
  /** Opened without one of its drives. */
  degraded: boolean;
  /** Opened without a drive that has since been replaced; adding or removing drives waits for a restart. */
  restartNeeded: boolean;
  devices: PoolDevice[];
  balance: { running: boolean; percent: number | null };
  scrub: { lastRun: string | null; status: string | null; running: boolean; errorsFound: boolean };
  replace: { running: boolean; percent: number | null; finished: boolean };
  removal: { running: boolean; failed: boolean; devid: number | null };
}

export type FolderLocation = { kind: 'shared'; name: string } | { kind: 'personal'; username: string };

/** mirror: every file kept on two drives. all: files spread over the drives, using all the space. */
export type Layout = 'mirror' | 'all';
