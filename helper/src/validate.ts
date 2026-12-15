import { ActionError } from './sys.ts';

export type Params = Record<string, unknown>;

function invalid(message: string): never {
  throw new ActionError('invalid_params', message);
}

/** Rejects any parameter the action does not know. */
export function onlyKeys(params: Params, allowed: readonly string[]): void {
  for (const key of Object.keys(params)) {
    if (!allowed.includes(key)) invalid(`Unexpected parameter "${key}"`);
  }
}

export function str(params: Params, key: string, pattern: RegExp, what = key): string {
  const value = params[key];
  if (typeof value !== 'string' || !pattern.test(value)) invalid(`Invalid ${what}`);
  return value;
}

export function bool(params: Params, key: string, fallback?: boolean): boolean {
  const value = params[key] ?? fallback;
  if (typeof value !== 'boolean') invalid(`"${key}" must be true or false`);
  return value;
}

export function int(params: Params, key: string, min: number, max: number): number {
  const value = params[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    invalid(`"${key}" must be a whole number from ${min} to ${max}`);
  }
  return value;
}

export function strList(params: Params, key: string, pattern: RegExp, what: string, max = 64): string[] {
  const value = params[key];
  if (!Array.isArray(value) || value.length > max) invalid(`"${key}" must be a list`);
  for (const item of value) {
    if (typeof item !== 'string' || !pattern.test(item)) invalid(`Invalid ${what}`);
  }
  if (new Set(value).size !== value.length) invalid(`"${key}" has duplicates`);
  return value as string[];
}

export function obj(params: Params, key: string): Params {
  const value = params[key];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(`"${key}" must be an object`);
  return value as Params;
}

// ---- shared patterns --------------------------------------------------------

/** Linux usernames HornbillOS creates or manages. */
export const USERNAME = /^[a-z_][a-z0-9_-]{0,31}$/;

/** Whole-disk device paths only: never partitions, never anything else in /dev. */
export const DISK_PATH = /^\/dev\/(sd[a-z]{1,2}|vd[a-z]{1,2}|xvd[a-z]{1,2}|nvme\d{1,2}n\d{1,2}|mmcblk\d{1,2})$/;

/**
 * Folder names as users see them (and as Windows sees the share).
 * Letters, digits, spaces and a few punctuation marks; no leading or trailing
 * space or dot, no slashes, nothing hidden. Nothing Windows forbids in share
 * names (, + = ; etc.) and nothing Samba would interpret (% [ ]).
 */
export const FOLDER_NAME = /^[\p{L}\p{N}](?:[\p{L}\p{N} _\-.()'&]{0,62}[\p{L}\p{N}_\-)'&])?$/u;

/** Names the storage root or Samba already use. */
export const RESERVED_FOLDER_NAMES = new Set([
  'personal',
  'lost+found',
  'my files',
  'recently deleted',
  'global',
  'homes',
  'printers',
]);
