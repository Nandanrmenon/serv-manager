import { ActionError, run } from '../exec.ts';
import { onlyKeys } from '../validate.ts';
import type { Action } from './index.ts';

const LSBLK_COLUMNS = 'NAME,PATH,TYPE,SIZE,MODEL,SERIAL,ROTA,TRAN,FSTYPE,LABEL,MOUNTPOINTS';

/** Lists block devices with lsblk. Root is needed for serial numbers. */
export const disksList: Action = {
  validate(params) {
    onlyKeys(params, []);
  },
  async run() {
    const { stdout } = await run('/usr/bin/lsblk', ['--json', '--bytes', '--tree', '--output', LSBLK_COLUMNS]);
    try {
      return JSON.parse(stdout) as unknown;
    } catch {
      throw new ActionError('command_failed', 'lsblk returned invalid JSON');
    }
  },
};
