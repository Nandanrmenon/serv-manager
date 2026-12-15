import type { SessionUser } from '../auth/sessions.ts';
import type { Helper } from '../helper/client.ts';
import { parseLsblk, type Disk, type LsblkOutput } from '../storage/disks.ts';
import type { Layout, PoolStatus } from '../storage/types.ts';
import type { ActivityLog } from './activity.ts';
import { badRequest, conflict } from './errors.ts';
import type { FolderService } from './folders.ts';
import type { Job, JobRunner } from './jobs.ts';
import type { UserService } from './users.ts';

export interface StorageOverview {
  pool: PoolStatus;
  disks: Disk[];
  /** A storage job in progress, so a reopened page can show its progress. */
  job: Job | null;
}

const JOB_KINDS = ['storage.setup', 'storage.addDisk'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Everything the Storage page does: drives, the pool, and the jobs that change them. */
export class StorageService {
  private readonly helper: Helper;
  private readonly jobs: JobRunner;
  private readonly folders: FolderService;
  private readonly users: UserService;
  private readonly activity: ActivityLog;
  private readonly pollMs: number;
  private lastResume = 0;

  constructor(
    deps: { helper: Helper; jobs: JobRunner; folders: FolderService; users: UserService; activity: ActivityLog },
    pollMs = 2000,
  ) {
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

  async overview(): Promise<StorageOverview> {
    const [pool, disks] = await Promise.all([this.helper.call<PoolStatus>('storage.status'), this.disks()]);
    this.resumeIfNeeded(pool);
    return { pool, disks, job: this.jobs.active(JOB_KINDS) };
  }

  /**
   * If the drives were set up but the folders were not all created (the server
   * restarted, or a step failed), finish the job. Safe to call any time.
   */
  async resumeSetup(): Promise<Job | null> {
    return this.resumeIfNeeded(await this.helper.call<PoolStatus>('storage.status'));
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
    const disks = await this.disks();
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
    const pool = await this.helper.call<PoolStatus>('storage.status');
    if (pool.state !== 'ready') throw conflict('no_storage', 'Set up storage first.');
    if (pool.balance.running) throw conflict('busy', 'Storage is still reorganising. Try again when it finishes.');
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
}
