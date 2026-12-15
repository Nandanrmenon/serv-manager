import type { Sys } from '../sys.ts';
import type { Params } from '../validate.ts';

export interface Action<P = unknown> {
  /** Changes the system. Mutating actions run one at a time. */
  readonly mutating: boolean;
  /** Checks every parameter and returns them typed. Throws ActionError('invalid_params'). */
  validate(params: Params): P;
  run(params: P, sys: Sys): Promise<unknown>;
}

export function action<P>(spec: Action<P>): Action<P> {
  return spec;
}
