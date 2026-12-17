import {
  appsConfigure,
  appsLog,
  appsPrepare,
  appsPull,
  appsRemove,
  appsRollback,
  appsSnapshot,
  appsStart,
  appsStatus,
  appsStop,
} from './apps.ts';
import { disksList } from './disks.ts';
import { disksHealth } from './health.ts';
import { foldersCreate, foldersDelete, foldersMove, foldersSetMembers, foldersSize } from './folders.ts';
import { sharingApply, sharingStatus } from './sharing.ts';
import {
  storageAddDisk,
  storageConvert,
  storageCreate,
  storageFinishReplace,
  storageReopen,
  storageMountDegraded,
  storageRemoveDisk,
  storageReplace,
  storageScrub,
  storageStatus,
} from './storage.ts';
import { systemSetHostname, systemSetTimezone, systemSettings, systemTimezones } from './system.ts';
import type { Action } from './types.ts';
import { systemRestart, systemRestartNeeded, systemUpdate, systemUpdateStatus } from './update.ts';
import {
  usersEnsure,
  usersMakeOwner,
  usersRemove,
  usersSetEnabled,
  usersSetLoginPassword,
  usersSetSharePassword,
} from './users.ts';

export type { Action } from './types.ts';

/**
 * The complete list of things the API may ask root to do. Anything not in
 * this map is refused. Each action validates every parameter itself.
 */
export const actions: ReadonlyMap<string, Action<any>> = new Map<string, Action<any>>([
  ['disks.list', disksList],
  ['disks.health', disksHealth],

  ['storage.status', storageStatus],
  ['storage.create', storageCreate],
  ['storage.addDisk', storageAddDisk],
  ['storage.mountDegraded', storageMountDegraded],
  ['storage.replace', storageReplace],
  ['storage.finishReplace', storageFinishReplace],
  ['storage.reopen', storageReopen],
  ['storage.convert', storageConvert],
  ['storage.removeDisk', storageRemoveDisk],
  ['storage.scrub', storageScrub],

  ['users.ensure', usersEnsure],
  ['users.setSharePassword', usersSetSharePassword],
  ['users.setEnabled', usersSetEnabled],
  ['users.remove', usersRemove],
  ['users.makeOwner', usersMakeOwner],
  ['users.setLoginPassword', usersSetLoginPassword],

  ['folders.create', foldersCreate],
  ['folders.setMembers', foldersSetMembers],
  ['folders.move', foldersMove],
  ['folders.delete', foldersDelete],
  ['folders.size', foldersSize],

  ['sharing.apply', sharingApply],
  ['sharing.status', sharingStatus],

  ['system.settings', systemSettings],
  ['system.timezones', systemTimezones],
  ['system.setHostname', systemSetHostname],
  ['system.setTimezone', systemSetTimezone],
  ['system.update', systemUpdate],
  ['system.updateStatus', systemUpdateStatus],
  ['system.restartNeeded', systemRestartNeeded],
  ['system.restart', systemRestart],

  ['apps.status', appsStatus],
  ['apps.prepare', appsPrepare],
  ['apps.configure', appsConfigure],
  ['apps.pull', appsPull],
  ['apps.start', appsStart],
  ['apps.stop', appsStop],
  ['apps.snapshot', appsSnapshot],
  ['apps.rollback', appsRollback],
  ['apps.remove', appsRemove],
  ['apps.log', appsLog],
]);

/** Actions whose parameters must never be logged. */
export const SECRET_ACTIONS = new Set(['users.setSharePassword', 'users.makeOwner', 'users.setLoginPassword']);
