import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  parseBalance,
  parseDeviceStats,
  parseScrub,
  parseShow,
  parseUsage,
  storageAddDisk,
  storageCreate,
} from '../src/actions/storage.ts';
import { BIN } from '../src/constants.ts';
import { FakeSys, vmDisks } from './fake-sys.ts';

function newServer(disks = vmDisks()) {
  const sys = new FakeSys();
  sys.files.set('/etc/fstab', 'UUID=abc / ext4 defaults 0 1\n/swap.img none swap sw 0 0\n');
  sys
    .on(BIN.lsblk, () => ({ stdout: JSON.stringify(disks) }))
    .on(BIN.findmnt, () => ({ code: 1 })) // nothing mounted at /srv/storage yet
    .on(BIN.blkid, () => ({ stdout: '0b6a1a5e-1c2d-4e5f-8a9b-0c1d2e3f4a5b\n' }));
  return sys;
}

const reject = (code: string) => (err: unknown) => (err as { code?: string }).code === code;

test('never formats the system disk', async () => {
  const sys = newServer();
  const params = storageCreate.validate({ devices: ['/dev/sda'] });
  await assert.rejects(storageCreate.run(params, sys), reject('system_disk'));
  assert.ok(!sys.commands().some((c) => c.startsWith('wipefs') || c.startsWith('mkfs')), 'nothing was wiped');
});

test('refuses partitions and anything that is not a whole disk', () => {
  for (const device of ['/dev/sda1', '/dev/mapper/x', '/dev/sdb; rm -rf /', '../dev/sdb', '/dev/nvme0n1p1']) {
    assert.throws(() => storageCreate.validate({ devices: [device] }), reject('invalid_params'), device);
  }
});

test('asks before erasing a disk that has data', async () => {
  const sys = newServer(vmDisks({ sdb: { fstype: 'ntfs', label: 'Old backup' } }));
  await assert.rejects(storageCreate.run(storageCreate.validate({ devices: ['/dev/sdb'] }), sys), reject('has_data'));
  const ok = storageCreate.validate({ devices: ['/dev/sdb'], eraseExisting: true });
  await storageCreate.run(ok, sys);
  assert.ok(sys.commands().includes('wipefs --all /dev/sdb'));
});

test('two disks become a mirrored pool mounted at /srv/storage', async () => {
  const sys = newServer();
  const result = await storageCreate.run(storageCreate.validate({ devices: ['/dev/sdb', '/dev/sdc'] }), sys);
  assert.equal(result.profile, 'raid1');
  assert.ok(
    sys.commands().includes('mkfs.btrfs -f -L hornbill-storage -d raid1 -m raid1 /dev/sdb /dev/sdc'),
    sys.commands().join('\n'),
  );
  const fstab = sys.files.get('/etc/fstab')!;
  assert.match(fstab, /^UUID=abc \/ ext4/m, 'existing entries are kept');
  assert.match(fstab, /^UUID=0b6a1a5e-\S+ \/srv\/storage btrfs \S*nofail\S* 0 0$/m);
  assert.ok(sys.commands().includes('mount /srv/storage'));
});

test('one disk is stored plainly, with duplicated metadata', async () => {
  const sys = newServer();
  await storageCreate.run(storageCreate.validate({ devices: ['/dev/sdb'] }), sys);
  assert.ok(sys.commands().includes('mkfs.btrfs -f -L hornbill-storage -d single -m dup /dev/sdb'));
});

test('re-running setup does not duplicate the fstab entry', async () => {
  const sys = newServer();
  sys.files.set(
    '/etc/fstab',
    'UUID=abc / ext4 defaults 0 1\n# HornbillOS storage (managed by HornbillOS; do not edit)\nUUID=old /srv/storage btrfs defaults 0 0\n',
  );
  await storageCreate.run(storageCreate.validate({ devices: ['/dev/sdb'] }), sys);
  const fstab = sys.files.get('/etc/fstab')!;
  assert.equal(fstab.match(/\/srv\/storage/g)?.length, 1);
  assert.equal(fstab.match(/# HornbillOS storage/g)?.length, 1);
});

test('adding a second disk converts the pool to a mirror', async () => {
  const sys = newServer(
    vmDisks({ sdb: { fstype: 'btrfs', label: 'hornbill-storage', mountpoints: ['/srv/storage'] } }),
  );
  sys
    .on(BIN.findmnt, () => ({ stdout: 'btrfs\n' }))
    .on(BIN.btrfs, (args) => {
      if (args[0] === 'filesystem' && args[1] === 'usage') {
        return { stdout: 'Overall:\n    Used: 1000\n    Free (estimated): 5000\n    Data ratio: 1.00\nData,single: Size:1\n' };
      }
      if (args[0] === 'filesystem' && args[1] === 'show') {
        return { stdout: "Label: 'hornbill-storage'  uuid: 0b6a1a5e-1c2d-4e5f-8a9b-0c1d2e3f4a5b\n\tdevid    1 size 21474836480 used 1 path /dev/sdb\n" };
      }
      if (args[0] === 'balance' && args[1] === 'status') return { stdout: "No balance found on '/srv/storage'\n" };
      return {};
    });
  const result = await storageAddDisk.run(storageAddDisk.validate({ device: '/dev/sdc' }), sys);
  assert.equal(result.converting, true);
  assert.ok(sys.commands().includes('btrfs device add -f /dev/sdc /srv/storage'));
  assert.ok(sys.commands().includes('btrfs balance start --bg -dconvert=raid1 -mconvert=raid1 /srv/storage'));
});

test('a disk already in the pool cannot be added again', async () => {
  const sys = newServer(
    vmDisks({ sdb: { fstype: 'btrfs', label: 'hornbill-storage', mountpoints: ['/srv/storage'] } }),
  );
  sys.on(BIN.findmnt, () => ({ stdout: 'btrfs\n' })).on(BIN.btrfs, () => ({ stdout: 'Data,single: x\n' }));
  await assert.rejects(storageAddDisk.run(storageAddDisk.validate({ device: '/dev/sdb' }), sys), reject('in_use'));
});

// ---- parsers, against real btrfs-progs 6.x output ---------------------------

test('parses btrfs filesystem usage for a mirror', () => {
  const usage = parseUsage(`Overall:
    Device size:                 42949672960
    Device allocated:             4316987392
    Device unallocated:          38632685568
    Device missing:                        0
    Device slack:                          0
    Used:                         2147483648
    Free (estimated):            20400000000      (min: 20400000000)
    Free (statfs, df):           20399000000
    Data ratio:                         2.00
    Metadata ratio:                     2.00
    Global reserve:                  5767168      (used: 0)
    Multiple profiles:                    no

Data,RAID1: Size:2147483648, Used:1073741824 (50.00%)
   /dev/sdb     2147483648
   /dev/sdc     2147483648

Metadata,RAID1: Size:1073741824, Used:131072 (0.01%)
`);
  assert.equal(usage.used, 1073741824);
  assert.equal(usage.free, 20400000000);
  assert.equal(usage.total, 1073741824 + 20400000000);
  assert.equal(usage.dataProfile, 'raid1');
  assert.equal(usage.missingDevices, false);
});

test('reports a conversion in progress as mixed', () => {
  assert.equal(parseUsage('Data,single: Size:1\nData,RAID1: Size:1\n').dataProfile, 'mixed');
});

test('parses devices, including a missing one', () => {
  const show = parseShow(`Label: 'hornbill-storage'  uuid: 0b6a1a5e-1c2d-4e5f-8a9b-0c1d2e3f4a5b
\tTotal devices 2 FS bytes used 1073872896
\tdevid    1 size 21474836480 used 4316987392 path /dev/sdb
\tdevid    2 size 0 used 0 path <missing disk> MISSING
`);
  assert.equal(show.uuid, '0b6a1a5e-1c2d-4e5f-8a9b-0c1d2e3f4a5b');
  assert.deepEqual(
    show.devices.map((d) => d.path),
    ['/dev/sdb', null],
  );
  assert.equal(show.missing, true);
});

test('parses a mounted pool missing a drive, mid-replace (as Ubuntu 24.04 prints it)', () => {
  const show = parseShow(`Label: 'hornbill-storage'  uuid: c416b478-cfc9-4d8f-b7c7-18f759bba186
\tTotal devices 2 FS bytes used 1572864000
\tdevid    0 size 17179869184 used 1610612736 path /dev/sda
\tdevid    1 size 17179869184 used 3489660928 path /dev/vdb
\tdevid    2 size 0 used 0 path MISSING
`);
  assert.deepEqual(
    show.devices.map((d) => [d.devid, d.path]),
    [[0, '/dev/sda'], [1, '/dev/vdb'], [2, null]],
  );
  assert.equal(show.missing, true);
});

test('reads device error counters by kind', () => {
  const stats = parseDeviceStats(`[/dev/sdb].write_io_errs    0
[/dev/sdb].read_io_errs     2
[/dev/sdb].flush_io_errs    0
[/dev/sdb].corruption_errs  1
[/dev/sdb].generation_errs  0
[/dev/sdc].write_io_errs    0
`);
  assert.deepEqual(stats.get('/dev/sdb'), { write: 0, read: 2, flush: 0, corruption: 1, generation: 0 });
  assert.equal(stats.get('/dev/sdc')!.read, 0);
});

test('parses balance progress and scrub results', () => {
  assert.deepEqual(parseBalance("No balance found on '/srv/storage'"), { running: false, percent: null });
  assert.deepEqual(
    parseBalance("Balance on '/srv/storage' is running\n2 out of about 8 chunks balanced (3 considered),  75% left"),
    { running: true, percent: 25 },
  );
  const scrub = parseScrub(`UUID:             0b6a1a5e-1c2d-4e5f-8a9b-0c1d2e3f4a5b
Scrub started:    Mon Dec 14 03:00:01 2026
Status:           finished
Duration:         0:01:12
Error summary:    no errors found`);
  assert.equal(scrub.status, 'finished');
  assert.equal(scrub.errorsFound, false);
  assert.equal(parseScrub('Status: finished\nError summary:    csum=3\n').errorsFound, true);
});

test('two disks can instead use all their space: files spread, bookkeeping still mirrored', async () => {
  const sys = newServer(vmDisks());
  const result = await storageCreate.run(
    storageCreate.validate({ devices: ['/dev/sdb', '/dev/sdc'], layout: 'all' }),
    sys,
  );
  assert.equal(result.profile, 'single');
  assert.ok(sys.commands().includes('mkfs.btrfs -f -L hornbill-storage -d single -m raid1 /dev/sdb /dev/sdc'));
  assert.throws(() => storageCreate.validate({ devices: ['/dev/sdb'], layout: 'raid0' }), reject('invalid_params'));
});

test('adding a disk for more space keeps files as they are', async () => {
  const sys = newServer(
    vmDisks({ sdb: { fstype: 'btrfs', label: 'hornbill-storage', mountpoints: ['/srv/storage'] } }),
  );
  sys
    .on(BIN.findmnt, () => ({ stdout: 'btrfs\n' }))
    .on(BIN.btrfs, (args) => {
      if (args[0] === 'filesystem' && args[1] === 'usage') {
        return {
          stdout:
            'Overall:\n    Used: 1000\n    Free (estimated): 5000\n    Data ratio: 1.00\nData,single: Size:1\nMetadata,DUP: Size:1\n',
        };
      }
      if (args[0] === 'filesystem' && args[1] === 'show') {
        return { stdout: "Label: 'hornbill-storage'  uuid: 0b6a1a5e-1c2d-4e5f-8a9b-0c1d2e3f4a5b\n\tdevid    1 size 21474836480 used 1 path /dev/sdb\n" };
      }
      if (args[0] === 'balance' && args[1] === 'status') return { stdout: "No balance found on '/srv/storage'\n" };
      return {};
    });
  const result = await storageAddDisk.run(storageAddDisk.validate({ device: '/dev/sdc', layout: 'all' }), sys);
  assert.equal(result.converting, false);
  assert.ok(sys.commands().includes('btrfs balance start --bg -mconvert=raid1 /srv/storage'));
  assert.ok(!sys.commands().some((c) => c.includes('-dconvert')));
});
