import { BIN, MANAGED_MARKER, OWNER_FILE, USERS_GROUP } from '../constants.ts';
import { ActionError, type Sys } from '../sys.ts';
import { bool, onlyKeys, str, USERNAME } from '../validate.ts';
import { action } from './types.ts';

/** Display names go in the passwd comment field, so no separators or control characters. */
const FULL_NAME = /^[^:,=\n\r\t\x00-\x1f]{1,64}$/u;
/** Passwords are passed on stdin, one per line, so no line breaks. */
const PASSWORD = /^[^\n\r\x00]{8,256}$/;

export interface PasswdEntry {
  username: string;
  uid: number;
  comment: string;
  home: string;
  shell: string;
}

export async function getUser(sys: Sys, username: string): Promise<PasswdEntry | null> {
  const res = await sys.run(BIN.getent, ['passwd', username], { allowFail: true });
  if (res.code !== 0) return null;
  const [name, , uid, , comment, home, shell] = res.stdout.trim().split(':');
  return { username: name!, uid: Number(uid), comment: comment ?? '', home: home ?? '', shell: shell ?? '' };
}

export function isManaged(entry: PasswdEntry): boolean {
  return entry.comment.includes(MANAGED_MARKER);
}

/** Only accounts in hornbill-users may be changed through the helper. */
export async function requireHornbillUser(sys: Sys, username: string): Promise<PasswdEntry> {
  const entry = await getUser(sys, username);
  if (!entry) throw new ActionError('not_found', `There is no account named ${username}`);
  const groups = (await sys.run(BIN.id, ['-nG', username])).stdout.trim().split(/\s+/);
  if (!groups.includes(USERS_GROUP)) {
    throw new ActionError('not_managed', `${username} is not a HornbillOS user`);
  }
  return entry;
}

/** The owner's username, or null before the first administrator exists. */
export async function readOwner(sys: Sys): Promise<string | null> {
  if (!(await sys.exists(OWNER_FILE))) return null;
  return (await sys.readFile(OWNER_FILE)).trim() || null;
}

async function setLinuxPassword(sys: Sys, username: string, password: string): Promise<void> {
  // chpasswd splits on the first ":"; usernames never contain one.
  await sys.run(BIN.chpasswd, [], { input: `${username}:${password}\n` });
}

/**
 * Makes the first administrator the server's owner: a Linux account that can
 * log in (console and SSH) and use sudo, with the same password as in the
 * browser. There is only ever one owner.
 */
export const usersMakeOwner = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['username', 'password']);
    return {
      username: str(params, 'username', USERNAME, 'username'),
      password: str(params, 'password', PASSWORD, 'password'),
    };
  },
  async run({ username, password }, sys) {
    const owner = await readOwner(sys);
    if (owner !== null && owner !== username) {
      throw new ActionError('exists', 'This server already has an owner account');
    }
    const entry = await requireHornbillUser(sys, username);
    const changes: string[] = ['--append', '--groups', 'sudo'];
    // Accounts HornbillOS made have no shell or home; an adopted account keeps its own.
    if (entry.shell.endsWith('nologin') || entry.shell.endsWith('/false')) changes.push('--shell', '/bin/bash');
    const home = entry.home === '/nonexistent' || entry.home === '' ? `/home/${username}` : entry.home;
    if (home !== entry.home) changes.push('--home', home);
    await sys.run(BIN.usermod, [...changes, username]);
    if (!(await sys.exists(home))) await sys.run(BIN.mkhomedir, [username, '0077']);
    await setLinuxPassword(sys, username, password);
    await sys.mkdir('/etc/hornbillos', 0o755);
    await sys.writeFile(OWNER_FILE, `${username}\n`, 0o644);
    return { ok: true, home };
  },
});

/** Keeps the owner's Linux password the same as their HornbillOS password. Owner only. */
export const usersSetLoginPassword = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['username', 'password']);
    return {
      username: str(params, 'username', USERNAME, 'username'),
      password: str(params, 'password', PASSWORD, 'password'),
    };
  },
  async run({ username, password }, sys) {
    if ((await readOwner(sys)) !== username) {
      throw new ActionError('not_owner', `${username} cannot log in to the server`);
    }
    await requireHornbillUser(sys, username);
    await setLinuxPassword(sys, username, password);
    return { ok: true };
  },
});

/**
 * Makes sure a Linux account exists for a HornbillOS user.
 * New accounts cannot log in to the server (no shell, no home); they only own
 * files. An existing normal account (e.g. the one made when Ubuntu was
 * installed) is adopted as it is: its shell and password are left alone.
 */
export const usersEnsure = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['username', 'fullName']);
    return {
      username: str(params, 'username', USERNAME, 'username'),
      fullName: str(params, 'fullName', FULL_NAME, 'name'),
    };
  },
  async run({ username, fullName }, sys) {
    const existing = await getUser(sys, username);
    if (existing) {
      if (existing.uid < 1000 || existing.uid >= 60000) {
        throw new ActionError('system_user', `"${username}" is reserved by the system`);
      }
      await sys.run(BIN.usermod, ['--append', '--groups', USERS_GROUP, username]);
      return { uid: existing.uid, managed: isManaged(existing) };
    }
    await sys.run(BIN.useradd, [
      '--no-create-home',
      '--home-dir', '/nonexistent',
      '--shell', '/usr/sbin/nologin',
      '--gid', USERS_GROUP,
      '--comment', `${fullName} ${MANAGED_MARKER}`,
      username,
    ]);
    const created = await getUser(sys, username);
    if (!created) throw new ActionError('command_failed', `Could not create the account ${username}`);
    return { uid: created.uid, managed: true };
  },
});

/** Sets the password used to open shared folders (Samba). Not a login password. */
export const usersSetSharePassword = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['username', 'password']);
    return {
      username: str(params, 'username', USERNAME, 'username'),
      password: str(params, 'password', PASSWORD, 'password'),
    };
  },
  async run({ username, password }, sys) {
    await requireHornbillUser(sys, username);
    await sys.run(BIN.smbpasswd, ['-a', '-s', username], { input: `${password}\n${password}\n` });
    return { ok: true };
  },
});

export const usersSetEnabled = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['username', 'enabled']);
    return { username: str(params, 'username', USERNAME, 'username'), enabled: bool(params, 'enabled') };
  },
  async run({ username, enabled }, sys) {
    await requireHornbillUser(sys, username);
    if (!enabled && (await readOwner(sys)) === username) {
      throw new ActionError('owner', 'The server owner\'s account cannot be turned off');
    }
    await sys.run(BIN.smbpasswd, [enabled ? '-e' : '-d', username], { allowFail: true });
    return { ok: true };
  },
});

/**
 * Removes a user from HornbillOS. Accounts HornbillOS created are deleted;
 * adopted accounts only leave the hornbill-users group.
 */
export const usersRemove = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['username']);
    return { username: str(params, 'username', USERNAME, 'username') };
  },
  async run({ username }, sys) {
    const entry = await requireHornbillUser(sys, username);
    if ((await readOwner(sys)) === username) {
      throw new ActionError('owner', 'The server owner\'s account cannot be removed');
    }
    await sys.run(BIN.smbpasswd, ['-x', username], { allowFail: true });
    if (isManaged(entry)) {
      await sys.run(BIN.userdel, [username]);
      return { deletedAccount: true };
    }
    await sys.run(BIN.gpasswd, ['--delete', username, USERS_GROUP]);
    return { deletedAccount: false };
  },
});
