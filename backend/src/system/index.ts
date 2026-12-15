import type { Config } from '../config.ts';
import { HelperClient, type Helper } from '../helper/client.ts';
import { MockHelper } from '../helper/mock.ts';
import { LinuxSystem } from './linux.ts';
import { MockSystem } from './mock.ts';
import type { SystemProvider } from './types.ts';

/** The stats provider and the helper, both real or both mock. */
export function createSystem(config: Config): { system: SystemProvider; helper: Helper } {
  if (config.system === 'mock') {
    const helper = new MockHelper();
    return { system: new MockSystem(helper), helper };
  }
  if (process.platform !== 'linux') {
    throw new Error('HORNBILL_SYSTEM=real only works on Linux. Use HORNBILL_SYSTEM=mock for UI development.');
  }
  return { system: new LinuxSystem(), helper: new HelperClient(config.helperSocket) };
}
