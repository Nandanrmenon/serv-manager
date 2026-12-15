import { BIN, MANAGED_MARKER, USERS_GROUP } from '../constants.ts';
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
  shell: string;
}

export async function getUser(sys: Sys, username: string): Promise<PasswdEntry | null> {
  const res = await sys.run(BIN.getent, ['passwd', username], { allowFail: true });
  if (res.code !== 0) return null;
  const [name, , uid, , comment, , shell] = res.stdout.trim().split(':');
  return { username: name!, uid: Number(uid), comment: comment ?? '', shell: shell ?? '' };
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
    await sys.run(BIN.smbpasswd, ['-x', username], { allowFail: true });
    if (isManaged(entry)) {
      await sys.run(BIN.userdel, [username]);
      return { deletedAccount: true };
    }
    await sys.run(BIN.gpasswd, ['--delete', username, USERS_GROUP]);
    return { deletedAccount: false };
  },
});
