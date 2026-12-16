import type { FastifyBaseLogger } from 'fastify';
import type { SessionUser } from '../auth/sessions.ts';
import { getSetting, setSetting, transaction, type Db } from '../db/database.ts';
import type { Helper } from '../helper/client.ts';
import type { FolderLocation, PoolStatus } from '../storage/types.ts';
import type { ActivityLog } from './activity.ts';
import { badRequest, conflict, forbidden, notFound } from './errors.ts';

export type AccessLevel = 'edit' | 'view';

export interface AccessEntry {
  userId: number;
  level: AccessLevel;
}

export interface Folder {
  id: number;
  kind: 'shared' | 'personal';
  /** Shared: the folder's name. Personal: the owner's username. */
  name: string;
  owner: { id: number; displayName: string } | null;
  path: string;
  /** Everyone who can open the folder. Members only see their own entry. */
  access: AccessEntry[];
  /** The viewing user's own access. */
  myAccess: AccessLevel | null;
  /** Shared on the network (shared folders; personal folders always are, as "My files"). */
  network: boolean;
  /** Anyone on the network can open it read-only, without signing in. */
  guest: boolean;
  /** Macs can back up to it with Time Machine. */
  timeMachine: boolean;
  createdAt: string;
}

export interface NetworkOptions {
  network?: boolean;
  guest?: boolean;
  timeMachine?: boolean;
}

interface FolderRow {
  id: number;
  kind: 'shared' | 'personal';
  name: string;
  owner_id: number | null;
  owner_name: string | null;
  network: number;
  guest: number;
  time_machine: number;
  created_at: string;
}

/** Same rules as the helper (helper/src/validate.ts FOLDER_NAME): also valid Windows share names. */
const FOLDER_NAME = /^[\p{L}\p{N}](?:[\p{L}\p{N} _\-.()'&]{0,62}[\p{L}\p{N}_\-)'&])?$/u;
const RESERVED = new Set(['personal', 'lost+found', 'my files', 'recently deleted', 'global', 'homes', 'printers']);

export const DEFAULT_FOLDERS: { name: string; adminsOnly: boolean; timeMachine: boolean }[] = [
  { name: 'Documents', adminsOnly: false, timeMachine: false },
  { name: 'Photos', adminsOnly: false, timeMachine: false },
  { name: 'Media', adminsOnly: false, timeMachine: false },
  { name: 'Backups', adminsOnly: true, timeMachine: true },
];

export function folderNameProblem(name: string): string | null {
  if (!FOLDER_NAME.test(name)) {
    return 'Use letters, numbers, spaces and - _ . ( ) \' & (up to 64 characters, not starting or ending with a space or dot).';
  }
  if (RESERVED.has(name.toLowerCase())) return `"${name}" is used by HornbillOS. Please pick another name.`;
  return null;
}

/** Setting: the default and personal folders were created after storage setup. */
const DEFAULTS_DONE = 'folders.defaultsCreated';

export class FolderService {
  /** Called whenever what is shared on the network may have changed (see SharingService). */
  onSharesChanged: () => void = () => undefined;
  /** Names of installed apps that use a folder (see AppService). */
  appsUsingFolder: (folderId: number) => string[] = () => [];
  /** Called after a shared folder was renamed, so apps using it can follow. */
  onFolderRenamed: (folderId: number) => void = () => undefined;

  private readonly db: Db;
  private readonly helper: Helper;
  private readonly activity: ActivityLog;
  private readonly log: FastifyBaseLogger;

  constructor(db: Db, helper: Helper, activity: ActivityLog, log: FastifyBaseLogger) {
    this.db = db;
    this.helper = helper;
    this.activity = activity;
    this.log = log;
  }

  async storageReady(): Promise<boolean> {
    return (await this.helper.call<PoolStatus>('storage.status')).state === 'ready';
  }

  private async requireStorage(): Promise<void> {
    if (!(await this.storageReady())) {
      throw conflict('no_storage', 'Set up storage first: add a drive on the Storage page.');
    }
  }

  // ---- reading -----------------------------------------------------------

  private rows(where = '', ...args: (string | number)[]): FolderRow[] {
    return this.db
      .prepare(
        `SELECT f.id, f.kind, f.name, f.owner_id, u.display_name AS owner_name,
                f.network, f.guest, f.time_machine, f.created_at
           FROM folders f LEFT JOIN users u ON u.id = f.owner_id ${where}
          ORDER BY f.kind = 'personal', f.name COLLATE NOCASE`,
      )
      .all(...args) as unknown as FolderRow[];
  }

  private accessOf(folderId: number): AccessEntry[] {
    return this.db
      .prepare('SELECT user_id AS userId, level FROM folder_access WHERE folder_id = ? ORDER BY user_id')
      .all(folderId) as unknown as AccessEntry[];
  }

  static location(row: { kind: string; name: string }): FolderLocation {
    return row.kind === 'personal' ? { kind: 'personal', username: row.name } : { kind: 'shared', name: row.name };
  }

  private toFolder(row: FolderRow, viewer: SessionUser): Folder {
    const access = this.accessOf(row.id);
    const mine = access.find((a) => a.userId === viewer.id)?.level ?? null;
    const loc = FolderService.location(row);
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      owner: row.owner_id ? { id: row.owner_id, displayName: row.owner_name ?? '' } : null,
      path: loc.kind === 'shared' ? `/srv/storage/${loc.name}` : `/srv/storage/Personal/${loc.username}`,
      access: viewer.isAdmin && row.kind === 'shared' ? access : access.filter((a) => a.userId === viewer.id),
      myAccess: mine,
      network: row.kind === 'personal' || row.network === 1,
      guest: row.kind === 'shared' && row.guest === 1,
      timeMachine: row.kind === 'shared' && row.time_machine === 1,
      createdAt: `${row.created_at.replace(' ', 'T')}Z`,
    };
  }

  /** Admins see every shared folder and their own personal folder; members see what they can open. */
  list(viewer: SessionUser): Folder[] {
    return this.rows()
      .filter((row) =>
        row.kind === 'personal'
          ? row.owner_id === viewer.id
          : viewer.isAdmin || this.accessOf(row.id).some((a) => a.userId === viewer.id),
      )
      .map((row) => this.toFolder(row, viewer));
  }

  private row(id: number): FolderRow {
    const row = this.rows('WHERE f.id = ?', id)[0];
    if (!row) throw notFound('That folder does not exist.');
    return row;
  }

  /** A folder the viewer may see. */
  get(id: number, viewer: SessionUser): Folder {
    const row = this.row(id);
    const visible =
      row.kind === 'personal'
        ? row.owner_id === viewer.id
        : viewer.isAdmin || this.accessOf(id).some((a) => a.userId === viewer.id);
    if (!visible) throw notFound('That folder does not exist.');
    return this.toFolder(row, viewer);
  }

  // ---- access ------------------------------------------------------------

  /** Pushes the folder's access list from the database to its Linux groups. */
  async syncMembers(folderId: number): Promise<void> {
    const rows = this.db
      .prepare(
        `SELECT u.username, a.level FROM folder_access a JOIN users u ON u.id = a.user_id
          WHERE a.folder_id = ? ORDER BY u.username`,
      )
      .all(folderId) as { username: string; level: AccessLevel }[];
    const guest = this.db.prepare("SELECT 1 FROM folders WHERE id = ? AND kind = 'shared' AND guest = 1").get(folderId);
    await this.helper.call('folders.setMembers', {
      id: folderId,
      edit: rows.filter((r) => r.level === 'edit').map((r) => r.username),
      view: rows.filter((r) => r.level === 'view').map((r) => r.username),
      guest: !!guest,
    });
  }

  private validAccess(access: AccessEntry[]): AccessEntry[] {
    const ids = new Set<number>();
    for (const entry of access) {
      if (ids.has(entry.userId)) throw badRequest('invalid_access', 'Each person can only be listed once.');
      ids.add(entry.userId);
      const exists = this.db.prepare('SELECT 1 FROM users WHERE id = ?').get(entry.userId);
      if (!exists) throw badRequest('invalid_access', 'One of the people chosen no longer exists.');
    }
    return access;
  }

  private writeAccess(folderId: number, access: AccessEntry[]): void {
    this.db.prepare('DELETE FROM folder_access WHERE folder_id = ?').run(folderId);
    const insert = this.db.prepare('INSERT INTO folder_access (folder_id, user_id, level) VALUES (?, ?, ?)');
    for (const a of access) insert.run(folderId, a.userId, a.level);
  }

  async setAccess(id: number, access: AccessEntry[], actor: SessionUser): Promise<Folder> {
    const row = this.row(id);
    if (row.kind !== 'shared') throw forbidden('Personal folders always belong to just their owner.');
    await this.requireStorage();
    const previous = this.accessOf(id);
    transaction(this.db, () => this.writeAccess(id, this.validAccess(access)));
    try {
      await this.syncMembers(id);
    } catch (err) {
      transaction(this.db, () => this.writeAccess(id, previous));
      throw err;
    }
    this.activity.record(actor, `Changed who can open "${row.name}"`);
    return this.get(id, actor);
  }

  // ---- creating ----------------------------------------------------------

  private nameTaken(name: string, exceptId?: number): boolean {
    return !!this.db
      .prepare("SELECT 1 FROM folders WHERE kind = 'shared' AND name = ? COLLATE NOCASE AND id != ?")
      .get(name, exceptId ?? -1);
  }

  /** Creates the folder on disk for an already-inserted row; removes the row if that fails. */
  private async materialize(id: number, loc: FolderLocation): Promise<void> {
    try {
      await this.helper.call('folders.create', { id, location: loc }, 60_000);
      await this.syncMembers(id);
    } catch (err) {
      this.db.prepare('DELETE FROM folders WHERE id = ?').run(id);
      await this.helper.call('folders.delete', { id, location: loc }).catch(() => undefined);
      throw err;
    }
  }

  async createShared(name: string, access: AccessEntry[], actor: SessionUser | null): Promise<number> {
    name = name.trim();
    const problem = folderNameProblem(name);
    if (problem) throw badRequest('invalid_name', problem);
    if (this.nameTaken(name)) throw conflict('exists', `There is already a folder called "${name}".`);
    await this.requireStorage();

    const id = transaction(this.db, () => {
      const result = this.db.prepare("INSERT INTO folders (kind, name) VALUES ('shared', ?)").run(name);
      const folderId = Number(result.lastInsertRowid);
      this.writeAccess(folderId, this.validAccess(access));
      return folderId;
    });
    await this.materialize(id, { kind: 'shared', name });
    this.activity.record(actor, `Created the folder "${name}"`);
    this.onSharesChanged();
    return id;
  }

  /** Gives a user their private folder, if storage is ready and they have none. */
  async ensurePersonal(user: { id: number; username: string }): Promise<void> {
    const existing = this.db.prepare("SELECT 1 FROM folders WHERE kind = 'personal' AND owner_id = ?").get(user.id);
    if (existing || !(await this.storageReady())) return;
    const id = transaction(this.db, () => {
      const result = this.db
        .prepare("INSERT INTO folders (kind, name, owner_id) VALUES ('personal', ?, ?)")
        .run(user.username, user.id);
      const folderId = Number(result.lastInsertRowid);
      this.writeAccess(folderId, [{ userId: user.id, level: 'edit' }]);
      return folderId;
    });
    await this.materialize(id, { kind: 'personal', username: user.username });
    this.onSharesChanged();
  }

  /** After storage is first set up: the default folders and everyone's personal folder. */
  async createDefaults(): Promise<void> {
    const users = this.db.prepare('SELECT id, username, is_admin FROM users ORDER BY id').all() as {
      id: number;
      username: string;
      is_admin: number;
    }[];
    for (const folder of DEFAULT_FOLDERS) {
      if (this.nameTaken(folder.name)) continue;
      const access = users
        .filter((u) => !folder.adminsOnly || u.is_admin === 1)
        .map((u) => ({ userId: u.id, level: 'edit' as const }));
      const id = await this.createShared(folder.name, access, null);
      if (folder.timeMachine) this.db.prepare('UPDATE folders SET time_machine = 1 WHERE id = ?').run(id);
    }
    for (const user of users) await this.ensurePersonal(user);
    setSetting(this.db, DEFAULTS_DONE, '1');
  }

  /** Storage was set up but creating the default folders did not finish (e.g. a restart). */
  defaultsPending(): boolean {
    return getSetting(this.db, DEFAULTS_DONE) !== '1';
  }

  /** Storage was (re)created: any folders the database remembers no longer exist. */
  forgetAll(): void {
    this.db.exec('DELETE FROM folders');
    setSetting(this.db, DEFAULTS_DONE, '0');
    this.onSharesChanged();
  }

  // ---- changing ----------------------------------------------------------

  async rename(id: number, name: string, actor: SessionUser): Promise<Folder> {
    const row = this.row(id);
    if (row.kind !== 'shared') throw forbidden('Personal folders cannot be renamed.');
    name = name.trim();
    if (name === row.name) return this.get(id, actor);
    const problem = folderNameProblem(name);
    if (problem) throw badRequest('invalid_name', problem);
    if (this.nameTaken(name, id)) throw conflict('exists', `There is already a folder called "${name}".`);
    await this.requireStorage();

    await this.helper.call('folders.move', { from: { kind: 'shared', name: row.name }, to: { kind: 'shared', name } });
    this.db.prepare('UPDATE folders SET name = ? WHERE id = ?').run(name, id);
    this.activity.record(actor, `Renamed the folder "${row.name}" to "${name}"`);
    this.onSharesChanged();
    this.onFolderRenamed(id);
    return this.get(id, actor);
  }

  /** Network options of a shared folder: shared at all, open to guests, Time Machine. */
  async setNetworkOptions(id: number, options: NetworkOptions, actor: SessionUser): Promise<Folder> {
    const row = this.row(id);
    if (row.kind !== 'shared') throw forbidden('Personal folders are always shared with just their owner, as "My files".');
    const next = {
      network: options.network ?? row.network === 1,
      guest: options.guest ?? row.guest === 1,
      timeMachine: options.timeMachine ?? row.time_machine === 1,
    };
    const changes: string[] = [];
    if (next.network !== (row.network === 1)) changes.push(next.network ? 'shared it on the network' : 'stopped sharing it on the network');
    if (next.guest !== (row.guest === 1)) changes.push(next.guest ? 'let anyone on the network view it' : 'turned off access without a password');
    if (next.timeMachine !== (row.time_machine === 1)) changes.push(next.timeMachine ? 'turned on Mac backups' : 'turned off Mac backups');
    if (changes.length === 0) return this.get(id, actor);

    this.db
      .prepare('UPDATE folders SET network = ?, guest = ?, time_machine = ? WHERE id = ?')
      .run(Number(next.network), Number(next.guest), Number(next.timeMachine), id);
    if (next.guest !== (row.guest === 1)) {
      try {
        await this.syncMembers(id);
      } catch (err) {
        this.db.prepare('UPDATE folders SET guest = ? WHERE id = ?').run(row.guest, id);
        throw err;
      }
    }
    this.activity.record(actor, `"${row.name}": ${changes.join(', ')}`);
    this.onSharesChanged();
    return this.get(id, actor);
  }

  /** What the network shares should be, for SharingService. */
  networkShares(): { shares: { id: number; name: string; guest: boolean; timeMachine: boolean }[]; personal: boolean } {
    const rows = this.db
      .prepare("SELECT id, name, guest, time_machine FROM folders WHERE kind = 'shared' AND network = 1 ORDER BY name COLLATE NOCASE")
      .all() as { id: number; name: string; guest: number; time_machine: number }[];
    const personal = !!this.db.prepare("SELECT 1 FROM folders WHERE kind = 'personal' LIMIT 1").get();
    return {
      shares: rows.map((r) => ({ id: r.id, name: r.name, guest: r.guest === 1, timeMachine: r.time_machine === 1 })),
      personal,
    };
  }

  async size(id: number, viewer: SessionUser): Promise<number> {
    const folder = this.get(id, viewer);
    await this.requireStorage();
    const { bytes } = await this.helper.call<{ bytes: number }>(
      'folders.size',
      { location: FolderService.location(folder) },
      150_000,
    );
    return bytes;
  }

  async delete(id: number, confirmName: string, actor: SessionUser): Promise<void> {
    const row = this.row(id);
    if (row.kind !== 'shared') throw forbidden('Personal folders are removed together with their owner.');
    if (confirmName.trim() !== row.name) {
      throw badRequest('confirm_mismatch', 'Type the folder name exactly to confirm.');
    }
    const apps = this.appsUsingFolder(id);
    if (apps.length > 0) {
      throw conflict(
        'in_use',
        `${apps.join(' and ')} ${apps.length === 1 ? 'uses' : 'use'} this folder. Choose another folder in the app's settings, or remove the app, first.`,
      );
    }
    await this.requireStorage();
    await this.helper.call('folders.delete', { id, location: { kind: 'shared', name: row.name } }, 600_000);
    this.db.prepare('DELETE FROM folders WHERE id = ?').run(id);
    this.activity.record(actor, `Deleted the folder "${row.name}" and everything in it`);
    this.onSharesChanged();
  }

  /**
   * When a user is removed but their files are kept: their personal folder
   * becomes a shared folder, "<Name>'s files", that admins can open.
   */
  async adoptPersonal(owner: { id: number; username: string; displayName: string }): Promise<string | null> {
    const row = this.db
      .prepare("SELECT id, name FROM folders WHERE kind = 'personal' AND owner_id = ?")
      .get(owner.id) as { id: number; name: string } | undefined;
    if (!row) return null;

    const base = `${owner.displayName}'s files`.replace(/[^\p{L}\p{N} _\-.()'&]/gu, '').slice(0, 56).trim();
    let name = folderNameProblem(base) ? `${owner.username} files` : base;
    for (let n = 2; this.nameTaken(name); n++) name = `${base.slice(0, 52)} (${n})`;

    await this.helper.call('folders.move', {
      from: { kind: 'personal', username: row.name },
      to: { kind: 'shared', name },
    });
    const admins = this.db
      .prepare('SELECT id FROM users WHERE is_admin = 1 AND id != ?')
      .all(owner.id) as { id: number }[];
    transaction(this.db, () => {
      this.db.prepare("UPDATE folders SET kind = 'shared', name = ?, owner_id = NULL WHERE id = ?").run(name, row.id);
      this.writeAccess(row.id, admins.map((a) => ({ userId: a.id, level: 'edit' })));
    });
    await this.syncMembers(row.id);
    this.onSharesChanged();
    return name;
  }

  async deletePersonal(ownerId: number): Promise<void> {
    const row = this.db
      .prepare("SELECT id, name FROM folders WHERE kind = 'personal' AND owner_id = ?")
      .get(ownerId) as { id: number; name: string } | undefined;
    if (!row) return;
    await this.helper.call('folders.delete', { id: row.id, location: { kind: 'personal', username: row.name } }, 600_000);
    this.db.prepare('DELETE FROM folders WHERE id = ?').run(row.id);
    this.onSharesChanged();
  }

  /** Folders a user can open, so their groups can be updated when the user leaves. */
  foldersWithAccess(userId: number): number[] {
    return (
      this.db.prepare('SELECT folder_id FROM folder_access WHERE user_id = ?').all(userId) as { folder_id: number }[]
    ).map((r) => r.folder_id);
  }

  async resyncAfterUserRemoved(folderIds: number[]): Promise<void> {
    for (const id of folderIds) {
      if (this.db.prepare('SELECT 1 FROM folders WHERE id = ?').get(id)) {
        await this.syncMembers(id).catch((err) => this.log.warn({ err, folderId: id }, 'Could not update folder access'));
      }
    }
  }
}
