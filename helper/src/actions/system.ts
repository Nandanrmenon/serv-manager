import os from 'node:os';
import { BIN } from '../constants.ts';
import { ActionError, type Sys } from '../sys.ts';
import { onlyKeys, str } from '../validate.ts';
import { action } from './types.ts';

/**
 * Server names: lowercase letters, digits and hyphens, at most 15 characters
 * so Windows can find the server by name (NetBIOS limit).
 */
export const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,13}[a-z0-9])?$/;
export const TIMEZONE = /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){0,2}$/;

async function timezones(sys: Sys): Promise<string[]> {
  const { stdout } = await sys.run(BIN.timedatectl, ['list-timezones', '--no-pager']);
  return stdout.split('\n').map((l) => l.trim()).filter(Boolean);
}

export const systemSettings = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, []);
  },
  async run(_params, sys) {
    const tz = await sys.run(BIN.timedatectl, ['show', '--property=Timezone', '--value'], { allowFail: true });
    return { hostname: os.hostname(), timezone: tz.stdout.trim() || 'UTC' };
  },
});

export const systemTimezones = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, []);
  },
  async run(_params, sys) {
    return { timezones: await timezones(sys) };
  },
});

/** Replaces the 127.0.1.1 line so the server can always resolve its own name. */
export function updateHosts(hosts: string, hostname: string): string {
  const line = `127.0.1.1 ${hostname}`;
  return /^127\.0\.1\.1\s.*$/m.test(hosts)
    ? hosts.replace(/^127\.0\.1\.1\s.*$/m, line)
    : hosts.replace(/\n*$/, `\n${line}\n`);
}

export const systemSetHostname = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['hostname']);
    return { hostname: str(params, 'hostname', HOSTNAME, 'server name') };
  },
  async run({ hostname }, sys) {
    await sys.run(BIN.hostnamectl, ['set-hostname', hostname]);
    await sys.writeFile('/etc/hosts', updateHosts(await sys.readFile('/etc/hosts'), hostname));
    return { hostname };
  },
});

export const systemSetTimezone = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['timezone']);
    return { timezone: str(params, 'timezone', TIMEZONE, 'time zone') };
  },
  async run({ timezone }, sys) {
    if (!(await timezones(sys)).includes(timezone)) {
      throw new ActionError('invalid_params', `Unknown time zone "${timezone}"`);
    }
    await sys.run(BIN.timedatectl, ['set-timezone', timezone]);
    return { timezone };
  },
});
