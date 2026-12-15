import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLsblk, type LsblkDevice } from '../src/system/linux.ts';

function dev(partial: Partial<LsblkDevice> & Pick<LsblkDevice, 'name' | 'type'>): LsblkDevice {
  return {
    path: `/dev/${partial.name}`,
    size: 1_000_000_000,
    model: null,
    serial: null,
    rota: true,
    tran: null,
    fstype: null,
    label: null,
    mountpoints: [null],
    ...partial,
  };
}

test('finds the system disk through LVM (default Ubuntu Server layout)', () => {
  const disks = parseLsblk({
    blockdevices: [
      dev({
        name: 'sda',
        type: 'disk',
        model: 'QEMU HARDDISK',
        children: [
          dev({ name: 'sda1', type: 'part', fstype: 'vfat', mountpoints: ['/boot/efi'] }),
          dev({
            name: 'sda3',
            type: 'part',
            fstype: 'LVM2_member',
            children: [dev({ name: 'ubuntu--vg-ubuntu--lv', type: 'lvm', fstype: 'ext4', mountpoints: ['/'] })],
          }),
        ],
      }),
      dev({ name: 'sdb', type: 'disk', model: 'WDC WD40EFZX', rota: true, tran: 'sata' }),
    ],
  });

  assert.equal(disks.length, 2);
  const [system, data] = disks;
  assert.equal(system!.isSystem, true);
  assert.equal(system!.kind, 'virtual');
  assert.equal(system!.partitions[1]!.mountPoint, '/', 'LVM partition reports its volume mount');
  assert.equal(data!.isSystem, false);
  assert.equal(data!.kind, 'hdd');
  assert.deepEqual(data!.partitions, []);
});

test('skips loop, optical and zram devices', () => {
  const disks = parseLsblk({
    blockdevices: [
      dev({ name: 'loop0', type: 'loop', mountpoints: ['/snap/core/1'] }),
      dev({ name: 'sr0', type: 'rom' }),
      dev({ name: 'zram0', type: 'disk' }),
      dev({ name: 'nvme0n1', type: 'disk', rota: false, tran: 'nvme' }),
      dev({ name: 'sdc', type: 'disk', rota: false, tran: 'usb' }),
      dev({ name: 'sdd', type: 'disk', rota: false, tran: 'sata' }),
    ],
  });
  assert.deepEqual(
    disks.map((d) => [d.name, d.kind]),
    [
      ['nvme0n1', 'nvme'],
      ['sdc', 'usb'],
      ['sdd', 'ssd'],
    ],
  );
});
