import type { SessionUser } from '../auth/sessions.ts';
import type { Helper } from '../helper/client.ts';
import { parseLsblk, type Disk, type LsblkOutput } from '../storage/disks.ts';
import { assessHealth, type DriveHealth, type SmartReport } from '../storage/health.ts';
import type { Layout, PoolDevice, PoolStatus, ReadyPool } from '../storage/types.ts';
import type { ActivityLog } from './activity.ts';
import { AppError, badRequest, conflict, notFound } from './errors.ts';
import type { FolderService } from './folders.ts';
import type { Job, JobRunner } from './jobs.ts';
import type { UserService } from './users.ts';

export interface StorageOverview {
  pool: PoolStatus;
  /** Every drive, with what its own health report and btrfs's error counts say. */
  disks: (Disk & { health: DriveHealth })[];
  /** A storage job in progress, so a reopened page can show its progress. */
  job: Job | null;
}

/** Only one of these runs at a time: each changes the drives. */
const JOB_KINDS = ['storage.setup', 'storage.addDisk', 'storage.replace', 'storage.remove', 'storage.mirror'];
/** How long a drive health report is kept before asking the drives again. */
const HEALTH_TTL_MS = 10 * 60_000;
const formatTB = (bytes: number) =>
  bytes >= 1e12 ? `${(bytes / 1e12).toFixed(bytes >= 1e13 ? 0 : 1)} TB` : `${Math.round(bytes / 1e9)} GB`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Everything the Storage page does: drives, the pool, and the jobs that change them. */
export class StorageService {
  private readonly helper: Helper;
  private readonly jobs: JobRunner;
  private readonly folders: FolderService;
  private readonly users: UserService;
  private readonly activity: ActivityLog;
  private readonly pollMs: number;
  private readonly log: { warn(obj: object, msg: string): void };
  private lastResume = 0;
  private lastOpen = 0;
  private smartCache: { at: number; reports: Map<string, SmartReport> } | null = null;

  constructor(
    deps: {
      helper: Helper;
      jobs: JobRunner;
      folders: FolderService;
      users: UserService;
      activity: ActivityLog;
      log?: { warn(obj: object, msg: string): void };
    },
    pollMs = 2000,
  ) {
    this.log = deps.log ?? { warn() {} };
    this.helper = deps.helper;
    this.jobs = deps.jobs;
    this.folders = deps.folders;
    this.users = deps.users;
    this.activity = deps.activity;
    this.pollMs = pollMs;
  }

  async disks(): Promise<Disk[]> {
    return parseLsblk(await this.helper.call<LsblkOutput>('disks.list'));
  }

  private status(): Promise<PoolStatus> {
    return this.helper.call<PoolStatus>('storage.status');
  }

  async overview(refreshHealth = false): Promise<StorageOverview> {
    let pool = await this.status();
    if (pool.state === 'unavailable') pool = (await this.openDegraded(pool)) ?? pool;
    if (pool.state === 'ready' && pool.scrub.lastRun) {
      // btrfs prints "Mon Dec 14 03:00:01 2026" in the server's time zone.
      const at = Date.parse(pool.scrub.lastRun);
      pool = { ...pool, scrub: { ...pool.scrub, lastRun: Number.isNaN(at) ? null : new Date(at).toISOString() } };
    }
    const [disks, smart] = await Promise.all([this.disks(), this.smart(refreshHealth)]);
    this.resumeIfNeeded(pool);

    const members = memberMap(pool);
    const mirrored = pool.state === 'ready' && pool.dataProfile !== 'single';
    return {
      pool,
      disks: withPoolRoles(disks, pool).map((disk) => {
        const member = members.get(disk.path);
        return { ...disk, health: assessHealth(smart.get(disk.path), member?.errorCounts, disk.kind, mirrored) };
      }),
      job: this.jobs.active(JOB_KINDS),
    };
  }

  /** SMART reports, asked for at most every ten minutes. Sleeping drives keep their last report. */
  private async smart(refresh: boolean): Promise<Map<string, SmartReport>> {
    const cached = this.smartCache;
    if (cached && !refresh && Date.now() - cached.at < HEALTH_TTL_MS) return cached.reports;
    try {
      const { drives } = await this.helper.call<{ drives: SmartReport[] }>('disks.health', {}, 90_000);
      const reports = new Map<string, SmartReport>();
      for (const report of drives) {
        const before = cached?.reports.get(report.path);
        reports.set(report.path, report.asleep && before ? { ...before, asleep: true } : report);
      }
      this.smartCache = { at: Date.now(), reports };
      return reports;
    } catch (err) {
      this.log.warn({ err }, 'Could not read drive health');
      return cached?.reports ?? new Map();
    }
  }

  /**
   * A pool that did not open at boot is usually missing a drive. A mirror keeps
   * working on the drive that is left, so open it rather than leave the server
   * without its files. Tried at most once a minute.
   */
  private async openDegraded(pool: Extract<PoolStatus, { state: 'unavailable' }>): Promise<PoolStatus | null> {
    if (pool.devicesFound === 0 || Date.now() - this.lastOpen < 60_000) return null;
    this.lastOpen = Date.now();
    try {
      const { degraded, staleDrives = [] } = await this.helper.call<{ degraded: boolean; staleDrives?: string[] }>(
        'storage.mountDegraded',
        {},
        300_000,
      );
      const connected = pool.devicesFound - staleDrives.length;
      this.activity.record(
        null,
        degraded
          ? `A storage drive is missing. Storage was opened from the ${connected === 1 ? 'drive' : 'drives'} still connected.`
          : 'Storage was opened.',
      );
      for (const path of staleDrives) {
        this.activity.record(
          null,
          `${await this.modelOf(path)} holds an old copy of storage from before it was replaced or removed, so it was left out. It can be erased and used again.`,
        );
      }
      return await this.status();
    } catch (err) {
      this.log.warn({ err }, 'Could not open storage with a drive missing');
      return null;
    }
  }

  /** Run once when the API starts, so storage and apps come back without anyone opening the page. */
  async checkOnStartup(): Promise<void> {
    try {
      const pool = await this.status();
      if (pool.state === 'unavailable') await this.openDegraded(pool);
    } catch (err) {
      this.log.warn({ err }, 'Startup storage check failed');
    }
  }

  /**
   * If the drives were set up but the folders were not all created (the server
   * restarted, or a step failed), finish the job. Safe to call any time.
   */
  async resumeSetup(): Promise<Job | null> {
    return this.resumeIfNeeded(await this.status());
  }

  private resumeIfNeeded(pool: PoolStatus): Job | null {
    if (pool.state !== 'ready' || !this.folders.defaultsPending() || this.jobs.active(JOB_KINDS)) return null;
    // If it keeps failing, retry at most once a minute rather than on every page load.
    if (Date.now() - this.lastResume < 60_000) return null;
    this.lastResume = Date.now();
    return this.jobs.start('storage.setup', 'Finishing storage setup', null, async (job) => {
      job.update(50, 'Creating your folders…');
      await this.users.reconcileAccounts();
      await this.folders.createDefaults();
      job.update(100, 'Storage is ready.');
    });
  }

  /** Checks a choice of drives against what is really there, before starting work. */
  private async check(paths: string[], eraseConfirmed: boolean): Promise<Disk[]> {
    if (paths.length === 0) throw badRequest('no_disks', 'Choose at least one drive.');
    if (new Set(paths).size !== paths.length) throw badRequest('duplicate', 'A drive was chosen twice.');
    const [all, pool] = await Promise.all([this.disks(), this.status()]);
    const disks = withPoolRoles(all, pool);
    return paths.map((path) => {
      const disk = disks.find((d) => d.path === path);
      if (!disk) throw badRequest('not_found', `${path} is no longer connected.`);
      if (disk.role === 'system') throw badRequest('system_disk', 'The drive HornbillOS runs from cannot be used for storage.');
      if (disk.role === 'storage') throw conflict('in_use', `${disk.model} is already part of your storage.`);
      if (disk.inUse) throw conflict('in_use', `${disk.model} is in use right now. Disconnect it from other uses first.`);
      if (disk.role === 'hasData' && !eraseConfirmed) {
        throw badRequest('confirm_erase', `${disk.model} has data on it. Confirm that it may be erased.`);
      }
      return disk;
    });
  }

  /** First-time setup: format the chosen drives as one pool and create the default folders. */
  async setup(paths: string[], eraseConfirmed: boolean, layout: Layout, actor: SessionUser): Promise<Job> {
    const pool = await this.helper.call<PoolStatus>('storage.status');
    if (pool.state !== 'none') throw conflict('storage_exists', 'Storage is already set up.');
    const disks = await this.check(paths, eraseConfirmed);
    const erased = disks.filter((d) => d.role === 'hasData');
    const mirrored = disks.length >= 2 && layout === 'mirror';

    return this.jobs.start('storage.setup', 'Setting up storage', actor.id, async (job) => {
      job.update(5, 'Getting user accounts ready…');
      await this.users.reconcileAccounts();

      job.update(
        15,
        mirrored ? 'Preparing your drives as a mirrored pair…' : disks.length >= 2 ? 'Preparing your drives…' : 'Preparing your drive…',
      );
      await this.helper.call('storage.create', { devices: paths, eraseExisting: erased.length > 0, layout }, 300_000);
      this.folders.forgetAll();

      job.update(70, 'Creating your folders…');
      await this.folders.createDefaults();

      this.activity.record(
        actor,
        `Set up storage on ${disks.map((d) => d.model).join(' and ')}` +
          (mirrored ? ' (mirrored)' : disks.length >= 2 ? ' (using all the space)' : '') +
          (erased.length > 0 ? `; erased ${erased.map((d) => d.model).join(', ')}` : ''),
      );
      job.update(100, 'Storage is ready.');
    });
  }

  /** Adds a drive. With "mirror", an unmirrored pool starts keeping copies, which takes a while. */
  async addDisk(path: string, eraseConfirmed: boolean, layout: Layout, actor: SessionUser): Promise<Job> {
    const pool = await this.idlePool();
    if (pool.missingDevices) {
      throw conflict('degraded', 'A storage drive is missing. Use the new drive to replace it instead.');
    }
    if (pool.restartNeeded) throw restartFirst();
    const [disk] = await this.check([path], eraseConfirmed);
    if (layout === 'mirror' && pool.dataProfile !== 'raid1') {
      // Copies need room for every file twice; refuse now rather than fail half-way.
      const sizes = [...pool.devices.map((d) => d.size), disk!.size];
      const total = sizes.reduce((a, b) => a + b, 0);
      const room = Math.min(total / 2, total - Math.max(...sizes));
      if (pool.used > room * 0.9) {
        throw conflict(
          'too_full',
          'Your files would not fit on the drives twice. Choose "Use all the space", or add a bigger drive.',
        );
      }
    }

    return this.jobs.start('storage.addDisk', `Adding ${disk!.model}`, actor.id, async (job) => {
      job.update(10, 'Adding the drive…');
      const { converting } = await this.helper.call<{ converting: boolean }>(
        'storage.addDisk',
        { device: path, eraseExisting: disk!.role === 'hasData', layout },
        300_000,
      );
      this.activity.record(actor, `Added ${disk!.model} to storage${disk!.role === 'hasData' ? ' (erased its old data)' : ''}`);
      if (!converting) {
        job.update(100, 'The drive was added.');
        return;
      }

      // Copying everything onto the new drive so each file exists twice.
      job.update(20, 'Mirroring your files onto the new drive…');
      for (;;) {
        await sleep(this.pollMs);
        const status = await this.helper.call<PoolStatus>('storage.status');
        if (status.state !== 'ready') throw new Error('Storage became unavailable while mirroring');
        if (!status.balance.running) break;
        const pct = status.balance.percent ?? 0;
        job.update(20 + pct * 0.8, `Mirroring your files onto the new drive… ${pct}%`);
      }
      this.activity.record(actor, 'Your files are now mirrored across two drives');
      job.update(100, 'Done. Your files are now kept on two drives.');
    });
  }

  // ---- recovery -------------------------------------------------------------

  /** The pool, ready and not in the middle of another change. */
  private async idlePool(): Promise<ReadyPool> {
    const pool = await this.status();
    if (pool.state !== 'ready') throw conflict('no_storage', 'Storage is not available.');
    if (this.jobs.active(JOB_KINDS) || pool.balance.running || pool.replace.running || pool.removal.running) {
      throw conflict('busy', 'Storage is busy with another change. Try again when it finishes.');
    }
    return pool;
  }

  /** Polls storage.status until done() says so, reporting progress in between. */
  private async waitFor(done: (pool: ReadyPool) => boolean, progress: (pool: ReadyPool) => void): Promise<ReadyPool> {
    for (;;) {
      await sleep(this.pollMs);
      const pool = await this.status();
      if (pool.state !== 'ready') throw new AppError(500, 'unavailable', 'Storage became unavailable. Check that its drives are connected.');
      if (done(pool)) return pool;
      progress(pool);
    }
  }

  /**
   * Storage opened without a drive is opened normally once that drive is
   * replaced; apps and file sharing pause for a moment.
   */
  private async reopen(job: { update(progress: number, message: string): void }): Promise<{ restartNeeded: boolean }> {
    const pool = await this.status();
    if (pool.state !== 'ready' || !pool.restartNeeded) return { restartNeeded: false };
    job.update(99, 'Opening storage normally again (apps pause for a moment)…');
    return this.helper.call<{ restartNeeded: boolean }>('storage.reopen', {}, 600_000);
  }

  private async modelOf(path: string | null): Promise<string> {
    if (!path) return 'the missing drive';
    return (await this.disks()).find((d) => d.path === path)?.model ?? path;
  }

  /**
   * Swaps a missing or failing drive for a new one. Everything is copied onto
   * the new drive from the mirror (or from the old drive, where it still can be).
   */
  async replace(devid: number, path: string, eraseConfirmed: boolean, actor: SessionUser): Promise<Job> {
    const pool = await this.idlePool();
    const old = pool.devices.find((d) => d.devid === devid) ?? (() => { throw notFound('That drive is not part of your storage.'); })();
    if (pool.dataProfile === 'single' && !old.path) {
      throw conflict('not_mirrored', 'Your files were not mirrored, so the missing drive’s files cannot be rebuilt. Reconnect it if you can.');
    }
    const [disk] = await this.check([path], eraseConfirmed);
    if (old.size > 0 && disk!.size < old.size) {
      throw badRequest('too_small', `${disk!.model} is smaller than the drive it would replace. Choose one of at least ${formatTB(old.size)}.`);
    }
    const oldName = await this.modelOf(old.path);

    return this.jobs.start('storage.replace', `Replacing ${oldName}`, actor.id, async (job) => {
      job.update(3, 'Preparing the new drive…');
      await this.helper.call('storage.replace', { devid, device: path, eraseExisting: disk!.role === 'hasData' }, 300_000);
      this.activity.record(actor, `Started replacing ${oldName} with ${disk!.model}`);

      job.update(5, `Copying your files onto ${disk!.model}…`);
      // `btrfs replace start` returns before the kernel starts copying, so at
      // first the status may still say "Never started" or describe an earlier
      // replace. Wait until this one is seen running, or has already finished.
      let seenRunning = false;
      let polls = 0;
      const after = await this.waitFor(
        (p) => {
          if (p.replace.running) {
            seenRunning = true;
            return false;
          }
          const swapped = p.devices.some((d) => d.devid === devid && d.path === path) && !p.devices.some((d) => d.devid === 0);
          return swapped || seenRunning || ++polls > 15;
        },
        (p) => job.update(5 + (p.replace.percent ?? 0) * 0.85, `Copying your files onto ${disk!.model}… ${p.replace.percent ?? 0}%`),
      );
      if (after.devices.find((d) => d.devid === devid)?.path !== path) {
        throw new AppError(500, 'replace_failed', 'The replacement stopped before it finished. Check the new drive and try again.');
      }

      job.update(91, 'Finishing up…');
      const { dataProfile } = await this.helper.call<{ dataProfile: string }>('storage.finishReplace', { devid }, 120_000);
      if (dataProfile === 'mixed') {
        // Files saved while a drive was missing exist only once; copy them too.
        await this.helper.call('storage.convert', { layout: 'mirror', soft: true });
        await this.waitFor(
          (p) => !p.balance.running,
          (p) => job.update(92 + (p.balance.percent ?? 0) * 0.07, 'Making copies of files saved while the drive was missing…'),
        );
      }
      const { restartNeeded } = await this.reopen(job);
      this.activity.record(actor, `Replaced ${oldName} with ${disk!.model}`);
      job.update(100, restartNeeded
        ? 'Done. Your files are protected again. Restart the server before adding or removing drives.'
        : 'Done. Your files are protected again.');
    });
  }

  /** Takes a drive out of storage, moving its share of the files onto the others. */
  async remove(devid: number, actor: SessionUser): Promise<Job> {
    const pool = await this.idlePool();
    const dev = pool.devices.find((d) => d.devid === devid) ?? (() => { throw notFound('That drive is not part of your storage.'); })();
    const rest = pool.devices.filter((d) => d.devid !== devid);
    if (rest.length === 0) throw conflict('last_drive', 'This is your only storage drive, so it cannot be removed.');
    if (pool.restartNeeded) throw restartFirst();
    if (rest.some((d) => !d.path)) throw conflict('degraded', 'Another storage drive is missing. Replace that one first.');
    if (!dev.path && pool.dataProfile === 'single') {
      throw conflict('not_mirrored', 'Your files were not mirrored, so the missing drive’s files are not on the other drives.');
    }
    const sizes = rest.map((d) => d.size);
    const total = sizes.reduce((a, b) => a + b, 0);
    const mirrorAfter = pool.dataProfile !== 'single' && rest.length >= 2;
    const room = mirrorAfter ? Math.min(total / 2, total - Math.max(...sizes)) : total;
    if (pool.used > room * 0.9) {
      throw conflict('too_full', 'Your files would not fit on the remaining drives. Free up space or add a drive first.');
    }
    const toOne = rest.length === 1 && (pool.dataProfile !== 'single' || pool.metadataProfile === 'raid1');
    const name = await this.modelOf(dev.path);

    return this.jobs.start('storage.remove', `Removing ${name}`, actor.id, async (job) => {
      let start = 5;
      if (toOne) {
        job.update(3, 'Changing storage to keep one copy, so everything fits on one drive…');
        await this.helper.call('storage.convert', { layout: 'single', soft: true });
        await this.waitFor(
          (p) => !p.balance.running,
          (p) => job.update(3 + (p.balance.percent ?? 0) * 0.4, `Changing storage to keep one copy… ${p.balance.percent ?? 0}%`),
        );
        start = 45;
      }
      const before = await this.status();
      const used = before.state === 'ready' ? (before.devices.find((d) => d.devid === devid)?.used ?? 0) : 0;
      job.update(start, dev.path ? `Moving files off ${name}…` : 'Taking the missing drive out of storage…');
      await this.helper.call('storage.removeDisk', { devid });
      this.activity.record(actor, `Started removing ${name} from storage`);
      const after = await this.waitFor(
        (p) => !p.removal.running,
        (p) => {
          const left = p.devices.find((d) => d.devid === devid)?.used ?? 0;
          const pct = used > 0 ? Math.round((1 - left / used) * 100) : null;
          job.update(pct === null ? null : start + pct * ((95 - start) / 100), dev.path ? `Moving files off ${name}…${pct === null ? '' : ` ${pct}%`}` : 'Taking the missing drive out of storage…');
        },
      );
      if (after.devices.some((d) => d.devid === devid)) {
        throw new AppError(500, 'remove_failed', `${name} could not be removed. Your files are still on it; check the server logs.`);
      }
      await this.reopen(job);
      this.activity.record(actor, `Removed ${name} from storage` + (toOne ? '; files are no longer kept twice' : ''));
      const gone = `${name[0]!.toUpperCase()}${name.slice(1)} was removed.`;
      job.update(100, toOne ? `${gone} Your files are on one drive now, without a copy.` : gone);
    });
  }

  /** Makes copies of whatever is not mirrored yet (after running without a drive, or an interrupted change). */
  async restoreMirror(actor: SessionUser): Promise<Job> {
    const pool = await this.idlePool();
    if (pool.missingDevices) throw conflict('degraded', 'A storage drive is missing. Replace it first.');
    if (pool.devices.length < 2) throw conflict('one_drive', 'Keeping copies needs two drives.');
    return this.jobs.start('storage.mirror', 'Making copies of your files', actor.id, async (job) => {
      job.update(2, 'Making copies of your files…');
      await this.helper.call('storage.convert', { layout: 'mirror', soft: true });
      await this.waitFor(
        (p) => !p.balance.running,
        (p) => job.update(2 + (p.balance.percent ?? 0) * 0.97, `Making copies of your files… ${p.balance.percent ?? 0}%`),
      );
      this.activity.record(actor, 'Every file is kept on two drives again');
      job.update(100, 'Done. Every file is kept on two drives.');
    });
  }

  /** Starts the storage check: reads every file and repairs damaged ones from their copy. */
  async scrub(actor: SessionUser): Promise<void> {
    const pool = await this.status();
    if (pool.state !== 'ready') throw conflict('no_storage', 'Storage is not available.');
    if (pool.scrub.running) throw conflict('busy', 'A storage check is already running.');
    await this.helper.call('storage.scrub');
    this.activity.record(actor, 'Started a storage check');
  }
}

/** The running pool's drives, by path. */
function memberMap(pool: PoolStatus): Map<string, PoolDevice> {
  return new Map(pool.state === 'ready' ? pool.devices.filter((d) => d.path).map((d) => [d.path!, d]) : []);
}

/**
 * Drive roles as the running pool sees them. lsblk's labels can lag behind
 * (udev does not notice btrfs writing a new member's superblock), and a drive
 * labelled as storage that the pool does not use was replaced and then
 * plugged back in: it holds old data and may be erased.
 */
function withPoolRoles(disks: Disk[], pool: PoolStatus): Disk[] {
  if (pool.state !== 'ready') return disks;
  const members = memberMap(pool);
  return disks.map((d) => {
    if (members.has(d.path)) return d.role === 'storage' ? d : { ...d, role: 'storage' as const, inUse: false };
    return d.role === 'storage' ? { ...d, role: 'hasData' as const } : d;
  });
}

function restartFirst(): AppError {
  return conflict(
    'restart_needed',
    'Restart the server first. Storage is still open the way it was while a drive was missing, and adding or removing drives has to wait until it opens normally.',
  );
}
