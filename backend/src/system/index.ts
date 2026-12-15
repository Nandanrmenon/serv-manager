import type { Config } from '../config.ts';
import { HelperClient } from '../helper/client.ts';
import { LinuxSystem } from './linux.ts';
import { MockSystem } from './mock.ts';
import type { SystemProvider } from './types.ts';

export function createSystem(config: Config): SystemProvider {
  if (config.system === 'mock') return new MockSystem();
  if (process.platform !== 'linux') {
    throw new Error('HORNBILL_SYSTEM=real only works on Linux. Use HORNBILL_SYSTEM=mock for UI development.');
  }
  return new LinuxSystem(new HelperClient(config.helperSocket));
}
