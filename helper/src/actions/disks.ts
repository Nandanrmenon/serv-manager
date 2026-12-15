import { listBlockDevices } from '../disks.ts';
import { onlyKeys } from '../validate.ts';
import { action } from './types.ts';

/** Lists block devices with lsblk. Root is needed for serial numbers. */
export const disksList = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, []);
  },
  async run(_params, sys) {
    return { blockdevices: await listBlockDevices(sys) };
  },
});
