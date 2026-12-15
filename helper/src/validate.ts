import { ActionError } from './exec.ts';

export type Params = Record<string, unknown>;

/** Rejects any parameter the action does not know. */
export function onlyKeys(params: Params, allowed: readonly string[]): void {
  for (const key of Object.keys(params)) {
    if (!allowed.includes(key)) throw new ActionError('invalid_params', `Unexpected parameter "${key}"`);
  }
}
