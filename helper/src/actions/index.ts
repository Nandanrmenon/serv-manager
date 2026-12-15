import type { Params } from '../validate.ts';
import { disksList } from './disks.ts';

export interface Action {
  /** Throws ActionError('invalid_params', …) if params are not exactly what is expected. */
  validate(params: Params): void;
  run(params: Params): Promise<unknown>;
}

/**
 * The complete list of things the API may ask root to do. Anything not in
 * this map is refused. Each new action must validate every parameter.
 */
export const actions: ReadonlyMap<string, Action> = new Map<string, Action>([
  ['disks.list', disksList],
]);
