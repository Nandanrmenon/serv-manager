/** What the helper's storage.status returns. */
export type PoolStatus =
  | { state: 'none' }
  /** The pool exists on disk but is not mounted, usually because a drive is missing. */
  | { state: 'unavailable' }
  | ReadyPool;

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
  devices: { devid: number; path: string | null; size: number; errors: number }[];
  balance: { running: boolean; percent: number | null };
  scrub: { lastRun: string | null; status: string | null; errorsFound: boolean };
}

export type FolderLocation = { kind: 'shared'; name: string } | { kind: 'personal'; username: string };

/** mirror: every file kept on two drives. all: files spread over the drives, using all the space. */
export type Layout = 'mirror' | 'all';
