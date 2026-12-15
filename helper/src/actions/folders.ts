import path from 'node:path';
import { BIN, folderGroup, GUEST_USER, PERSONAL_ROOT, STORAGE_ROOT } from '../constants.ts';
import { requirePool } from '../disks.ts';
import { ActionError, type Sys } from '../sys.ts';
import { bool, FOLDER_NAME, int, obj, onlyKeys, type Params, RESERVED_FOLDER_NAMES, str, strList, USERNAME } from '../validate.ts';
import { action } from './types.ts';
import { getUser, requireHornbillUser } from './users.ts';

/** Where a folder lives: a shared folder by name, or a user's personal folder. */
export type FolderLocation = { kind: 'shared'; name: string } | { kind: 'personal'; username: string };

export function locationParam(params: Params, key: string): FolderLocation {
  const loc = obj(params, key);
  if (loc.kind === 'shared') {
    onlyKeys(loc, ['kind', 'name']);
    const name = str(loc, 'name', FOLDER_NAME, 'folder name');
    if (RESERVED_FOLDER_NAMES.has(name.toLowerCase())) {
      throw new ActionError('invalid_params', `"${name}" is a reserved name`);
    }
    return { kind: 'shared', name };
  }
  if (loc.kind === 'personal') {
    onlyKeys(loc, ['kind', 'username']);
    return { kind: 'personal', username: str(loc, 'username', USERNAME, 'username') };
  }
  throw new ActionError('invalid_params', 'Folder kind must be "shared" or "personal"');
}

/** Absolute path of a folder. Guaranteed to be directly inside the storage root (or Personal). */
export function folderPath(loc: FolderLocation): string {
  const parent = loc.kind === 'shared' ? STORAGE_ROOT : PERSONAL_ROOT;
  const leaf = loc.kind === 'shared' ? loc.name : loc.username;
  const full = path.posix.join(parent, leaf);
  if (path.posix.dirname(full) !== parent || leaf.includes('/')) {
    throw new ActionError('invalid_params', 'Invalid folder location');
  }
  return full;
}

const FOLDER_ID = (params: Params) => int(params, 'id', 1, 9_999_999);

/** ACL for a folder: owner root, nobody else except the two access groups. */
function aclSpec(id: number): string {
  return [
    'u::rwx',
    'g::---',
    'o::---',
    `g:${folderGroup(id, 'edit')}:rwx`,
    `g:${folderGroup(id, 'view')}:r-x`,
    'm::rwx',
  ].join(',');
}

async function ensureGroup(sys: Sys, name: string): Promise<void> {
  const exists = await sys.run(BIN.getent, ['group', name], { allowFail: true });
  if (exists.code !== 0) await sys.run(BIN.groupadd, ['--system', name]);
}

async function isSubvolume(sys: Sys, dir: string): Promise<boolean> {
  const res = await sys.run(BIN.btrfs, ['subvolume', 'show', dir], { allowFail: true });
  return res.code === 0;
}

/** Creates a folder as a btrfs subvolume with its access groups and permissions. */
/** A real directory (not a link), that is a btrfs subvolume, with nothing in it. */
async function isEmptySubvolume(sys: Sys, dir: string): Promise<boolean> {
  // stat without -L describes the path itself, so a planted symlink is not followed.
  const type = await sys.run(BIN.stat, ['--format=%F', dir], { allowFail: true });
  if (type.code !== 0 || type.stdout.trim() !== 'directory') return false;
  const subvolume = await sys.run(BIN.btrfs, ['subvolume', 'show', dir], { allowFail: true });
  if (subvolume.code !== 0) return false;
  const entries = await sys.run(BIN.find, [dir, '-mindepth', '1', '-maxdepth', '1', '-print', '-quit'], {
    allowFail: true,
  });
  return entries.code === 0 && entries.stdout.trim() === '';
}

export const foldersCreate = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['id', 'location']);
    return { id: FOLDER_ID(params), location: locationParam(params, 'location') };
  },
  async run({ id, location }, sys) {
    await requirePool(sys);
    const dir = folderPath(location);
    // An empty folder left by an interrupted attempt is taken over; anything else is refused.
    const exists = await sys.exists(dir);
    const leftover = exists && (await isEmptySubvolume(sys, dir));
    if (exists && !leftover) throw new ActionError('exists', 'A folder with that name already exists');
    if (location.kind === 'personal') await requireHornbillUser(sys, location.username);

    await ensureGroup(sys, folderGroup(id, 'edit'));
    await ensureGroup(sys, folderGroup(id, 'view'));
    if (!leftover) await sys.run(BIN.btrfs, ['subvolume', 'create', dir]);
    await sys.run(BIN.chown, ['root:root', dir]);
    await sys.run(BIN.chmod, ['0770', dir]);
    // Access entries, plus the same as defaults so new files and folders inherit them.
    await sys.run(BIN.setfacl, ['--set', aclSpec(id), dir]);
    await sys.run(BIN.setfacl, ['--default', '--set', aclSpec(id), dir]);
    return { path: dir };
  },
});

/** Sets exactly who can edit and who can view a folder. */
export const foldersSetMembers = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['id', 'edit', 'view', 'guest']);
    const edit = strList(params, 'edit', USERNAME, 'username', 500);
    const view = strList(params, 'view', USERNAME, 'username', 500);
    if (edit.some((u) => view.includes(u))) {
      throw new ActionError('invalid_params', 'A user cannot be in both edit and view');
    }
    return { id: FOLDER_ID(params), edit, view, guest: bool(params, 'guest', false) };
  },
  async run({ id, edit, view: people, guest }, sys) {
    for (const username of [...edit, ...people]) await requireHornbillUser(sys, username);
    // Network guests read the folder through the guest account's membership of the view group.
    if (guest && !(await getUser(sys, GUEST_USER))) {
      throw new ActionError('not_installed', `The ${GUEST_USER} account is missing; reinstall HornbillOS`);
    }
    const view = guest ? [...people, GUEST_USER] : people;
    for (const [level, members] of [['edit', edit], ['view', view]] as const) {
      const group = folderGroup(id, level);
      const exists = await sys.run(BIN.getent, ['group', group], { allowFail: true });
      if (exists.code !== 0) throw new ActionError('not_found', 'That folder does not exist');
      // -M replaces the whole member list in one step.
      await sys.run(BIN.gpasswd, ['-M', members.join(','), group]);
    }
    return { ok: true };
  },
});

/** Renames a shared folder, or turns a personal folder into a shared one (when its owner leaves). */
export const foldersMove = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['from', 'to']);
    const from = locationParam(params, 'from');
    const to = locationParam(params, 'to');
    if (to.kind !== 'shared') throw new ActionError('invalid_params', 'Folders can only be moved to shared folders');
    return { from, to };
  },
  async run({ from, to }, sys) {
    await requirePool(sys);
    const source = folderPath(from);
    const target = folderPath(to);
    if (!(await isSubvolume(sys, source))) throw new ActionError('not_found', 'That folder does not exist');
    // Case-only renames ("photos" -> "Photos") are allowed; anything else must be new.
    if (source.toLowerCase() !== target.toLowerCase() && (await sys.exists(target))) {
      throw new ActionError('exists', 'A folder with that name already exists');
    }
    await sys.run(BIN.mv, ['--no-target-directory', '--no-clobber', source, target]);
    return { path: target };
  },
});

/** Deletes a folder, its files and its access groups. */
export const foldersDelete = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['id', 'location']);
    return { id: FOLDER_ID(params), location: locationParam(params, 'location') };
  },
  async run({ id, location }, sys) {
    await requirePool(sys);
    const dir = folderPath(location);
    if (await sys.exists(dir)) {
      if (!(await isSubvolume(sys, dir))) {
        throw new ActionError('not_managed', 'That folder was not created by HornbillOS');
      }
      await sys.run(BIN.btrfs, ['subvolume', 'delete', '--commit-after', dir], { timeoutMs: 600_000 });
    }
    for (const level of ['edit', 'view'] as const) {
      await sys.run(BIN.groupdel, [folderGroup(id, level)], { allowFail: true });
    }
    return { ok: true };
  },
});

/** Space a folder uses on disk, in bytes. Can take a while for big folders. */
export const foldersSize = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, ['location']);
    return { location: locationParam(params, 'location') };
  },
  async run({ location }, sys) {
    await requirePool(sys);
    const dir = folderPath(location);
    if (!(await sys.exists(dir))) throw new ActionError('not_found', 'That folder does not exist');
    const res = await sys.run(BIN.du, ['--summarize', '--block-size=1', '--one-file-system', dir], {
      timeoutMs: 120_000,
      allowFail: true, // du exits 1 if a few files vanish while counting; the total is still useful
    });
    const bytes = Number(/^(\d+)/.exec(res.stdout)?.[1]);
    if (!Number.isFinite(bytes)) throw new ActionError('command_failed', 'Could not measure the folder');
    return { bytes };
  },
});
