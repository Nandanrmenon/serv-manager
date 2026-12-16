import type { FastifyBaseLogger } from 'fastify';
import { hashPassword, passwordProblem, verifyPassword } from '../auth/passwords.ts';
import type { SessionStore, SessionUser } from '../auth/sessions.ts';
import { transaction, type Db } from '../db/database.ts';
import type { Helper } from '../helper/client.ts';
import type { ActivityLog } from './activity.ts';
import { badRequest, conflict, forbidden, notFound } from './errors.ts';
import type { AccessLevel, FolderService } from './folders.ts';

/** Usernames become Linux accounts, so they follow Linux rules. */
export const USERNAME_PATTERN = '^[a-z_][a-z0-9_-]{0,31}$';
const USERNAME = new RegExp(USERNAME_PATTERN);
export const RESERVED_USERNAMES = new Set([
  'root', 'daemon', 'bin', 'sys', 'sync', 'games', 'man', 'lp', 'mail', 'news', 'uucp', 'proxy',
  'www-data', 'backup', 'list', 'irc', 'nobody', 'systemd-network', 'messagebus', 'sshd', 'syslog',
  'hornbillos', 'admin', 'docker', 'ubuntu', 'guest', 'everyone',
]);
const DISPLAY_NAME = /^[^:,=\n\r\t\x00-\x1f]{1,64}$/u;

export interface UserSummary {
  id: number;
  username: string;
  displayName: string;
  isAdmin: boolean;
  disabled: boolean;
  /** The server owner: can also log in to the server itself (console, SSH, sudo). */
  owner: boolean;
  createdAt: string;
}

interface UserRow {
  id: number;
  username: string;
  display_name: string;
  password_hash: string;
  is_admin: number;
  disabled: number;
  share_synced: number;
  owner: number;
  created_at: string;
}

export interface NewUser {
  username: string;
  displayName: string;
  password: string;
  isAdmin: boolean;
  /** Shared folders the new user can open. */
  access: { folderId: number; level: AccessLevel }[];
}

function summary(row: UserRow): UserSummary {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    isAdmin: row.is_admin === 1,
    disabled: row.disabled === 1,
    owner: row.owner === 1,
    createdAt: `${row.created_at.replace(' ', 'T')}Z`,
  };
}

export class UserService {
  private readonly db: Db;
  private readonly helper: Helper;
  private readonly sessions: SessionStore;
  private readonly folders: FolderService;
  private readonly activity: ActivityLog;
  private readonly log: FastifyBaseLogger;

  constructor(
    deps: { db: Db; helper: Helper; sessions: SessionStore; folders: FolderService; activity: ActivityLog },
    log: FastifyBaseLogger,
  ) {
    this.db = deps.db;
    this.helper = deps.helper;
    this.sessions = deps.sessions;
    this.folders = deps.folders;
    this.activity = deps.activity;
    this.log = log;
  }

  private row(id: number): UserRow {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
    if (!row) throw notFound('That person does not exist.');
    return row;
  }

  byUsername(username: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE username = ?').get(username.trim()) as UserRow | undefined;
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  }

  list(): UserSummary[] {
    return (this.db.prepare('SELECT * FROM users ORDER BY display_name COLLATE NOCASE').all() as unknown as UserRow[]).map(
      summary,
    );
  }

  get(id: number): UserSummary {
    return summary(this.row(id));
  }

  private otherActiveAdmins(exceptId: number): number {
    return (
      this.db
        .prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND disabled = 0 AND id != ?')
        .get(exceptId) as { n: number }
    ).n;
  }

  // ---- linux side --------------------------------------------------------

  /** Makes sure the Linux account exists (idempotent). */
  private async ensureAccount(username: string, displayName: string): Promise<void> {
    await this.helper.call('users.ensure', { username, fullName: displayName });
  }

  private async storeSharePassword(id: number, username: string, password: string): Promise<void> {
    await this.helper.call('users.setSharePassword', { username, password });
    this.db.prepare('UPDATE users SET share_synced = 1 WHERE id = ?').run(id);
  }

  /**
   * Brings every user's Linux account up to date. Run at start-up and before
   * storage is set up; safe to repeat.
   */
  async reconcileAccounts(): Promise<void> {
    for (const row of this.db.prepare('SELECT * FROM users').all() as unknown as UserRow[]) {
      await this.ensureAccount(row.username, row.display_name);
      if (row.disabled === 1) await this.helper.call('users.setEnabled', { username: row.username, enabled: false });
    }
  }

  /**
   * The share password can only be stored while we have the password in hand,
   * so it is done at sign-in for accounts created before it existed.
   */
  async afterSignIn(id: number, password: string): Promise<void> {
    const row = this.row(id);
    try {
      if (row.share_synced === 0) {
        await this.ensureAccount(row.username, row.display_name);
        await this.storeSharePassword(row.id, row.username, password);
      }
      await this.folders.ensurePersonal(row);
    } catch (err) {
      this.log.warn({ err, username: row.username }, 'Could not finish setting up the account after sign-in');
    }
  }

  // ---- checks ------------------------------------------------------------

  static validateNew(input: { username: string; displayName: string; password: string }): void {
    if (!USERNAME.test(input.username)) {
      throw badRequest('invalid_username', 'Usernames use lowercase letters, numbers, - or _, and start with a letter.');
    }
    if (RESERVED_USERNAMES.has(input.username)) {
      throw badRequest('invalid_username', `"${input.username}" is reserved by the system.`);
    }
    if (!DISPLAY_NAME.test(input.displayName.trim())) {
      throw badRequest('invalid_name', 'Names can be up to 64 characters, without : , or =.');
    }
    const problem = passwordProblem(input.password);
    if (problem) throw badRequest('weak_password', problem);
  }

  // ---- actions -----------------------------------------------------------

  async create(input: NewUser, actor: SessionUser | null): Promise<UserSummary> {
    UserService.validateNew(input);
    const displayName = input.displayName.trim();
    if (this.byUsername(input.username)) {
      throw conflict('exists', `The username "${input.username}" is already taken.`);
    }
    for (const a of input.access) {
      const folder = this.db.prepare("SELECT 1 FROM folders WHERE id = ? AND kind = 'shared'").get(a.folderId);
      if (!folder) throw badRequest('invalid_access', 'One of the chosen folders no longer exists.');
    }

    // Linux account first: it can fail for reasons the database cannot see (e.g. a system name).
    await this.ensureAccount(input.username, displayName);
    const passwordHash = await hashPassword(input.password);

    const id = transaction(this.db, () => {
      if (this.byUsername(input.username)) throw conflict('exists', `The username "${input.username}" is already taken.`);
      const result = this.db
        .prepare('INSERT INTO users (username, display_name, password_hash, is_admin) VALUES (?, ?, ?, ?)')
        .run(input.username, displayName, passwordHash, input.isAdmin ? 1 : 0);
      const userId = Number(result.lastInsertRowid);
      const insert = this.db.prepare('INSERT INTO folder_access (folder_id, user_id, level) VALUES (?, ?, ?)');
      for (const a of input.access) insert.run(a.folderId, userId, a.level);
      return userId;
    });

    try {
      await this.storeSharePassword(id, input.username, input.password);
      if (await this.folders.storageReady()) {
        for (const a of input.access) await this.folders.syncMembers(a.folderId);
        await this.folders.ensurePersonal({ id, username: input.username });
      }
    } catch (err) {
      // Undo, so the same username can be tried again.
      const access = this.folders.foldersWithAccess(id);
      this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
      await this.folders.resyncAfterUserRemoved(access);
      await this.helper.call('users.remove', { username: input.username }).catch(() => undefined);
      throw err;
    }

    if (actor) this.activity.record(actor, `Added ${displayName} (${input.username})${input.isAdmin ? ' as an administrator' : ''}`);
    return this.get(id);
  }

  /**
   * The first administrator, created in the browser. They also become the
   * server's Linux login (console, SSH, sudo) with the same password, so there
   * is only one account to remember. Undone completely if any part fails.
   */
  async createOwner(input: { username: string; displayName: string; password: string }): Promise<UserSummary> {
    const user = await this.create({ ...input, isAdmin: true, access: [] }, null);
    try {
      await this.helper.call('users.makeOwner', { username: input.username, password: input.password }, 60_000);
    } catch (err) {
      this.db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
      await this.helper.call('users.remove', { username: input.username }).catch(() => undefined);
      throw err;
    }
    this.db.prepare('UPDATE users SET owner = 1 WHERE id = ?').run(user.id);
    return this.get(user.id);
  }

  /** The owner's server login uses the same password as HornbillOS. */
  private async syncLoginPassword(row: UserRow, password: string): Promise<void> {
    if (row.owner === 1) await this.helper.call('users.setLoginPassword', { username: row.username, password });
  }

  async update(
    id: number,
    changes: { displayName?: string; isAdmin?: boolean; disabled?: boolean },
    actor: SessionUser,
  ): Promise<UserSummary> {
    const row = this.row(id);
    const notes: string[] = [];

    if (changes.displayName !== undefined) {
      const name = changes.displayName.trim();
      if (!DISPLAY_NAME.test(name)) throw badRequest('invalid_name', 'Names can be up to 64 characters, without : , or =.');
      if (name !== row.display_name) notes.push(`renamed to ${name}`);
    }
    const demoting = changes.isAdmin === false && row.is_admin === 1;
    const disabling = changes.disabled === true && row.disabled === 0;
    if ((demoting || disabling) && row.is_admin === 1 && this.otherActiveAdmins(id) === 0) {
      throw conflict('last_admin', 'There must always be at least one active administrator.');
    }
    if (disabling && id === actor.id) throw forbidden('You cannot turn off your own account.');
    if (row.owner === 1 && (disabling || demoting)) {
      throw forbidden(`${row.display_name} owns this server and always stays an active administrator.`);
    }

    if (changes.disabled !== undefined && changes.disabled !== (row.disabled === 1)) {
      await this.helper.call('users.setEnabled', { username: row.username, enabled: !changes.disabled });
      notes.push(changes.disabled ? 'turned off' : 'turned back on');
    }
    if (changes.isAdmin !== undefined && changes.isAdmin !== (row.is_admin === 1)) {
      notes.push(changes.isAdmin ? 'made an administrator' : 'no longer an administrator');
    }

    this.db
      .prepare('UPDATE users SET display_name = ?, is_admin = ?, disabled = ? WHERE id = ?')
      .run(
        changes.displayName?.trim() ?? row.display_name,
        changes.isAdmin === undefined ? row.is_admin : changes.isAdmin ? 1 : 0,
        changes.disabled === undefined ? row.disabled : changes.disabled ? 1 : 0,
        id,
      );
    if (disabling) this.sessions.revokeAll(id);
    if (notes.length > 0) this.activity.record(actor, `${row.display_name}: ${notes.join(', ')}`);
    return this.get(id);
  }

  /** An administrator sets a new password for someone. */
  async resetPassword(id: number, password: string, actor: SessionUser): Promise<void> {
    const row = this.row(id);
    const problem = passwordProblem(password);
    if (problem) throw badRequest('weak_password', problem);
    await this.ensureAccount(row.username, row.display_name);
    await this.syncLoginPassword(row, password);
    await this.storeSharePassword(id, row.username, password);
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(password), id);
    if (id !== actor.id) this.sessions.revokeAll(id);
    this.activity.record(actor, `Set a new password for ${row.display_name}`);
  }

  /** Anyone changes their own password. Other signed-in devices are signed out. */
  async changeOwnPassword(user: SessionUser, current: string, next: string, keepToken: string): Promise<void> {
    const row = this.row(user.id);
    if (!(await verifyPassword(current, row.password_hash))) {
      throw badRequest('wrong_password', 'Your current password is not right.');
    }
    const problem = passwordProblem(next);
    if (problem) throw badRequest('weak_password', problem);
    await this.ensureAccount(row.username, row.display_name);
    await this.syncLoginPassword(row, next);
    await this.storeSharePassword(row.id, row.username, next);
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(next), row.id);
    this.sessions.revokeAll(row.id, keepToken);
    this.activity.record(user, 'Changed their password');
  }

  async remove(id: number, keepFiles: boolean, actor: SessionUser): Promise<{ keptAs: string | null }> {
    const row = this.row(id);
    if (id === actor.id) throw forbidden('You cannot remove your own account.');
    if (row.owner === 1) throw forbidden(`${row.display_name} owns this server and cannot be removed.`);
    if (row.is_admin === 1 && this.otherActiveAdmins(id) === 0) {
      throw conflict('last_admin', 'There must always be at least one active administrator.');
    }

    let keptAs: string | null = null;
    if (await this.folders.storageReady()) {
      keptAs = keepFiles
        ? await this.folders.adoptPersonal({ id, username: row.username, displayName: row.display_name })
        : (await this.folders.deletePersonal(id), null);
    }

    const access = this.folders.foldersWithAccess(id);
    this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
    await this.folders.resyncAfterUserRemoved(access);
    await this.helper.call('users.remove', { username: row.username }).catch((err) => {
      this.log.warn({ err, username: row.username }, 'Could not remove the Linux account');
    });

    this.activity.record(
      actor,
      `Removed ${row.display_name} (${row.username})` +
        (keptAs ? `; their files are now in "${keptAs}"` : keepFiles ? '' : ' and their personal files'),
    );
    return { keptAs };
  }

  /** For sign-in: the row if the password is right and the account is usable. */
  async authenticate(username: string, password: string, dummyHash: string): Promise<UserRow | 'disabled' | null> {
    const row = this.byUsername(username);
    const ok = await verifyPassword(password, row?.password_hash ?? dummyHash).catch(() => false);
    if (!row || !ok) return null;
    return row.disabled === 1 ? 'disabled' : row;
  }
}
