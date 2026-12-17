import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSmart } from '../src/actions/health.ts';
import {
  parseGeneration,
  parseRemoval,
  parseReplace,
  storageAddDisk,
  storageConvert,
  storageMountDegraded,
  storageRemoveDisk,
  storageReopen,
  storageReplace,
} from '../src/actions/storage.ts';
import { BIN, DEGRADED_RULE } from '../src/constants.ts';
import { FakeSys, vmDisks } from './fake-sys.ts';

const UUID = '0b6a1a5e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const reject = (code: string) => (err: unknown) => (err as { code?: string }).code === code;
const GB20 = 21474836480;

/** A mirrored pool on sdb (+ sdc unless it is missing), mounted or not. */
function server(opts: {
  mounted: boolean;
  missing?: boolean;
  /** Mounted with -o degraded (default: when a drive is missing). */
  openedDegraded?: boolean;
  /** sdc is an old drive, replaced or removed while unplugged: the pool now lives on sdb alone. */
  staleSdc?: boolean;
  data?: string;
  metadata?: string;
  free?: string[];
}) {
  const sys = new FakeSys();
  const member = { fstype: 'btrfs', label: 'hornbill-storage', uuid: UUID };
  const disks = vmDisks({
    sdb: { ...member, mountpoints: [opts.mounted ? '/srv/storage' : null] },
    sdc: opts.missing ? {} : member,
  });
  // A spare, blank disk the size of the others.
  disks.blockdevices.push({ ...disks.blockdevices[2]!, name: 'sdd', path: '/dev/sdd', fstype: null, label: null, uuid: null, mountpoints: [null] });
  let mounted = opts.mounted;
  let openedDegraded = opts.openedDegraded ?? !!opts.missing;
  const devices = opts.missing
    ? `\tdevid    1 size ${GB20} used 4316987392 path /dev/sdb\n\tdevid    2 size 0 used 0 path <missing disk> MISSING\n`
    : `\tdevid    1 size ${GB20} used 4316987392 path /dev/sdb\n\tdevid    2 size ${GB20} used 4316987392 path /dev/sdc\n`;
  const show = `Label: 'hornbill-storage'  uuid: ${UUID}\n\tTotal devices ${opts.staleSdc ? 1 : 2} FS bytes used 1073872896\n${devices}`;
  sys
    .on(BIN.lsblk, () => ({ stdout: JSON.stringify(disks) }))
    .on(BIN.findmnt, (args) => {
      if (!mounted) return { code: 1 };
      const options = `rw,noatime,${openedDegraded ? 'degraded,' : ''}space_cache=v2\n`;
      return { stdout: args.includes('OPTIONS') ? options : 'btrfs\n' };
    })
    .on(BIN.mount, (args) => {
      // With the old drive's signature in the way, only a mount from sdb works.
      if (opts.staleSdc && !args.includes('/dev/sdb')) return { code: 32, stderr: "can't read superblock" };
      mounted = true;
      openedDegraded = args.includes('degraded');
      return {};
    })
    .on(BIN.umount, () => {
      mounted = false;
      return {};
    })
    .on(BIN.systemctl, (args) => (args[0] === 'show' ? { stdout: 'ActiveState=inactive\nDescription=x\n' } : {}))
    .on(BIN.btrfs, (args) => {
      const [a, b] = args;
      if (a === 'filesystem' && b === 'show') return { stdout: show };
      if (a === 'filesystem' && b === 'usage') {
        return {
          stdout: `Overall:\n    Used: 1000\n    Free (estimated): 5000\n    Data ratio: 2.00\n    Device missing: ${opts.missing ? GB20 : 0}\nData,${opts.data ?? 'RAID1'}: Size:1\nMetadata,${opts.metadata ?? 'RAID1'}: Size:1\n`,
        };
      }
      if (a === 'balance') return { stdout: "No balance found on '/srv/storage'\n" };
      if (a === 'replace' && b === 'status') return { stdout: 'Never started\n' };
      if (a === 'inspect-internal') return { stdout: `fsid\t\t\t${UUID}\ngeneration\t\t${opts.staleSdc && args[2] === '/dev/sdc' ? 407 : 493}\n` };
      return {};
    });
  return sys;
}

test('a mirror missing a drive is opened from the other one, and apps restart on top of it', async () => {
  const sys = server({ mounted: false, missing: true });
  sys.on(BIN.systemctl, (args) => (args[0] === 'is-enabled' ? { code: 0 } : {}));
  const result = await storageMountDegraded.run(storageMountDegraded.validate({}), sys);
  assert.deepEqual(result, { degraded: true, staleDrives: [] });
  assert.match(sys.files.get(DEGRADED_RULE)!, new RegExp(`ID_FS_UUID}=="${UUID}".*SYSTEMD_READY}="1"`));
  const cmds = sys.commands();
  assert.ok(cmds.includes('mount -o degraded /srv/storage'), cmds.join('\n'));
  assert.ok(cmds.includes('systemctl restart docker.service'));
  assert.ok(cmds.indexOf('udevadm control --reload') < cmds.indexOf('mount -o degraded /srv/storage'));
});

test('with every drive present the pool is mounted normally', async () => {
  const sys = server({ mounted: false });
  sys.on(BIN.systemctl, () => ({ code: 1 })); // no docker
  assert.deepEqual(await storageMountDegraded.run(storageMountDegraded.validate({}), sys), { degraded: false, staleDrives: [] });
  assert.ok(sys.commands().includes('mount /srv/storage'));
  assert.ok(!sys.files.has(DEGRADED_RULE));
  assert.ok(!sys.commands().some((c) => c.includes('restart docker')));
});

test('a missing drive is replaced by a new one, rebuilt from the mirror', async () => {
  const sys = server({ mounted: true, missing: true });
  await storageReplace.run(storageReplace.validate({ devid: 2, device: '/dev/sdd' }), sys);
  assert.ok(sys.commands().includes('wipefs --all /dev/sdd'));
  assert.ok(sys.commands().includes('btrfs replace start -f 2 /dev/sdd /srv/storage'), sys.commands().join('\n'));
});

test('a failing drive that is still there is read from only where no other copy exists', async () => {
  const sys = server({ mounted: true });
  await storageReplace.run(storageReplace.validate({ devid: 2, device: '/dev/sdd' }), sys);
  assert.ok(sys.commands().includes('btrfs replace start -f -r 2 /dev/sdd /srv/storage'));
});

test('replace refuses the system disk, pool drives and smaller drives', async () => {
  const sys = server({ mounted: true });
  await assert.rejects(storageReplace.run(storageReplace.validate({ devid: 2, device: '/dev/sda' }), sys), reject('system_disk'));
  await assert.rejects(storageReplace.run(storageReplace.validate({ devid: 1, device: '/dev/sdc' }), sys), reject('in_use'));
  await assert.rejects(storageReplace.run(storageReplace.validate({ devid: 9, device: '/dev/sdd' }), sys), reject('not_found'));
  assert.throws(() => storageReplace.validate({ devid: '2; reboot', device: '/dev/sdd' }), reject('invalid_params'));
});

test('a mirror cannot drop to one drive without first giving up its copies', async () => {
  const sys = server({ mounted: true });
  await assert.rejects(storageRemoveDisk.run(storageRemoveDisk.validate({ devid: 2 }), sys), reject('convert_first'));
  assert.ok(!sys.commands().some((c) => c.startsWith('systemd-run')));
});

test('removing a drive runs in its own unit', async () => {
  const sys = server({ mounted: true, data: 'single', metadata: 'DUP' });
  await storageRemoveDisk.run(storageRemoveDisk.validate({ devid: 2 }), sys);
  const run = sys.commands().find((c) => c.startsWith('systemd-run'))!;
  assert.match(run, /--unit=hornbillos-storage-remove /);
  assert.match(run, /--description=HornbillOS: removing storage drive 2 /);
  assert.match(run, /\/usr\/bin\/btrfs device remove 2 \/srv\/storage$/);
});

test('a mirror that lost a drive can carry on as one drive; restoring copies needs every drive', async () => {
  const sys = server({ mounted: true, missing: true });
  await storageConvert.run(storageConvert.validate({ layout: 'single', soft: false }), sys);
  assert.ok(sys.commands().includes('btrfs balance start --bg -dconvert=single -mconvert=dup /srv/storage'));
  await assert.rejects(storageConvert.run(storageConvert.validate({ layout: 'mirror' }), sys), reject('degraded'));

  const whole = server({ mounted: true, data: 'single' });
  await storageConvert.run(storageConvert.validate({ layout: 'mirror' }), whole);
  assert.ok(whole.commands().includes('btrfs balance start --bg -dconvert=raid1,soft -mconvert=raid1,soft /srv/storage'));
});

test('parses replace and removal progress', () => {
  assert.deepEqual(parseReplace('Never started\n'), { running: false, percent: null, finished: false });
  assert.deepEqual(parseReplace('37.4% done, 0 write errs, 0 uncorr. read errs\n'), { running: true, percent: 37, finished: false });
  assert.equal(parseReplace('Started on 16.Dec 10:00:01, finished on 16.Dec 10:42:13, 0 write errs, 0 uncorr. read errs').finished, true);
  assert.deepEqual(parseRemoval('ActiveState=active\nDescription=HornbillOS: removing storage drive 3\n'), {
    running: true,
    failed: false,
    devid: 3,
  });
  assert.equal(parseRemoval('ActiveState=failed\nDescription=x\n').failed, true);
  assert.equal(parseRemoval('ActiveState=inactive\n').running, false);
});

// ---- SMART, from real smartctl 7.4 --json output (trimmed) -------------------

test('a hard drive with unreadable sectors', () => {
  const r = parseSmart('/dev/sdb', {
    smartctl: { exit_status: 8 },
    device: { protocol: 'ATA' },
    smart_support: { available: true, enabled: true },
    smart_status: { passed: true },
    temperature: { current: 38 },
    power_on_time: { hours: 31234 },
    ata_smart_attributes: {
      table: [
        { id: 5, name: 'Reallocated_Sector_Ct', raw: { value: 8 } },
        { id: 194, name: 'Temperature_Celsius', raw: { value: 223338299430 } },
        { id: 197, name: 'Current_Pending_Sector', raw: { value: 16 } },
        { id: 198, name: 'Offline_Uncorrectable', raw: { value: 16 } },
        { id: 199, name: 'UDMA_CRC_Error_Count', raw: { value: 0 } },
      ],
    },
  });
  assert.equal(r.supported, true);
  assert.equal(r.passed, true);
  assert.equal(r.temperature, 38);
  assert.equal(r.powerOnHours, 31234);
  assert.deepEqual([r.reallocated, r.pending, r.uncorrectable, r.crcErrors], [8, 16, 16, 0]);
  assert.equal(r.percentUsed, null);
});

test('an NVMe drive near the end of its life', () => {
  const r = parseSmart('/dev/nvme0n1', {
    smartctl: { exit_status: 0 },
    device: { protocol: 'NVMe' },
    smart_status: { passed: true, nvme: { value: 0 } },
    nvme_smart_health_information_log: {
      critical_warning: 0,
      temperature: 41,
      available_spare: 100,
      available_spare_threshold: 10,
      percentage_used: 93,
      power_on_hours: 9000,
      media_errors: 0,
    },
  });
  assert.equal(r.temperature, 41);
  assert.equal(r.powerOnHours, 9000);
  assert.equal(r.percentUsed, 93);
  assert.equal(r.criticalWarning, 0);
  assert.equal(r.reallocated, null);
});

test('a sleeping drive is not woken, and a USB adapter without SMART is reported as such', () => {
  const asleep = parseSmart('/dev/sdc', {
    smartctl: { exit_status: 2, messages: [{ string: 'Device is in STANDBY mode, exit(2)', severity: 'information' }] },
  });
  assert.equal(asleep.asleep, true);
  assert.equal(asleep.supported, false);
  const usb = parseSmart('/dev/sdd', {
    smartctl: { exit_status: 1, messages: [{ string: '/dev/sdd: Unknown USB bridge [0x152d:0x0578]', severity: 'error' }] },
  });
  assert.equal(usb.asleep, false);
  assert.equal(usb.supported, false);
  assert.equal(usb.passed, null);
});

test('a replaced drive plugged back in can be erased and used again', async () => {
  // sdc still carries the pool's label, but the mounted pool no longer lists it.
  const sys = server({ mounted: true, missing: true });
  sys.on(BIN.lsblk, () => {
    const disks = vmDisks({
      sdb: { fstype: 'btrfs', label: 'hornbill-storage', uuid: UUID, mountpoints: ['/srv/storage'] },
      sdc: { fstype: 'btrfs', label: 'hornbill-storage', uuid: UUID },
    });
    return { stdout: JSON.stringify(disks) };
  });
  await assert.rejects(storageReplace.run(storageReplace.validate({ devid: 1, device: '/dev/sdb' }), sys), reject('in_use'));
  await assert.rejects(storageReplace.run(storageReplace.validate({ devid: 2, device: '/dev/sdc' }), sys), reject('has_data'));
  await storageReplace.run(storageReplace.validate({ devid: 2, device: '/dev/sdc', eraseExisting: true }), sys);
  const cmds = sys.commands();
  assert.ok(cmds.includes('btrfs replace start -f 2 /dev/sdc /srv/storage'));
  // Erased, and forgotten by the kernel, which otherwise still counts it as an old member.
  assert.ok(cmds.indexOf('wipefs --all /dev/sdc') < cmds.indexOf('btrfs device scan --forget /dev/sdc'));
  assert.ok(cmds.indexOf('btrfs device scan --forget /dev/sdc') < cmds.indexOf('btrfs replace start -f 2 /dev/sdc /srv/storage'));
});

test('after a replace on a pool opened without a drive, storage is opened normally again', async () => {
  const sys = server({ mounted: true, openedDegraded: true });
  sys.on(BIN.systemctl, (args) => {
    if (args[0] === 'show') return { stdout: 'ActiveState=inactive\nDescription=x\n' };
    if (args[0] === 'is-active') return { code: args.includes('smbd.service') ? 3 : 0 };
    return {};
  });
  sys.files.set(DEGRADED_RULE, 'rule');
  // Adding or removing drives waits until then (Linux 6.8 can crash otherwise).
  await assert.rejects(storageRemoveDisk.run({ devid: 2 }, sys), reject('restart_needed'));

  assert.deepEqual(await storageReopen.run(undefined, sys), { reopened: true, restartNeeded: false });
  const steps = sys.calls
    .filter((c) => [BIN.umount, BIN.mount].includes(c.file) || (c.file === BIN.systemctl && ['stop', 'start'].includes(c.args[0]!)))
    .map((c) => [c.file.split('/').pop(), ...c.args].join(' '));
  assert.deepEqual(steps, [
    'systemctl stop docker.socket',
    'systemctl stop docker.service',
    'umount /srv/storage',
    'mount -t btrfs -o noatime,compress=zstd:1 /dev/sdb /srv/storage',
    'systemctl start docker.service',
    'systemctl start docker.socket',
  ]);
  assert.ok(!sys.files.has(DEGRADED_RULE), 'systemd waits for every drive again');
});

test('storage that is busy stays open as it is, and asks for a restart', async () => {
  const sys = server({ mounted: true, openedDegraded: true });
  sys.on(BIN.umount, () => ({ code: 32, stderr: 'target is busy' }));
  assert.deepEqual(await storageReopen.run(undefined, sys), { reopened: false, restartNeeded: true });
  assert.ok(!sys.calls.some((c) => c.file === BIN.mount));
});

test('a pool opened normally needs nothing', async () => {
  const sys = server({ mounted: true });
  assert.deepEqual(await storageReopen.run(undefined, sys), { reopened: false, restartNeeded: false });
  assert.ok(!sys.calls.some((c) => c.file === BIN.umount));
});

test('an old drive plugged back in is set aside, and the pool opens from its current drive', async () => {
  const sys = server({ mounted: false, staleSdc: true });
  sys.on(BIN.systemctl, () => ({ code: 1 })); // no docker
  const result = await storageMountDegraded.run(storageMountDegraded.validate({}), sys);
  assert.deepEqual(result, { degraded: false, staleDrives: ['/dev/sdc'] });
  const cmds = sys.commands();
  assert.ok(cmds.includes('btrfs device scan --forget /dev/sdc'), cmds.join('\n'));
  assert.ok(cmds.includes('mount -t btrfs -o noatime,compress=zstd:1 /dev/sdb /srv/storage'), cmds.join('\n'));
  assert.ok(!cmds.some((c) => c.includes('wipefs')), 'nothing is erased');
  const trigger = cmds.findIndex((c) => c.startsWith('udevadm trigger'));
  assert.ok(trigger >= 0 && trigger < cmds.indexOf('btrfs device scan --forget /dev/sdc'), 'udev would register it again');
  assert.match(sys.files.get(DEGRADED_RULE)!, /SYSTEMD_READY}="1"/);
});

test('a pool that will not open for another reason is not touched', async () => {
  const sys = server({ mounted: false });
  sys.on(BIN.mount, () => ({ code: 32 }));
  await assert.rejects(storageMountDegraded.run(storageMountDegraded.validate({}), sys), reject('command_failed'));
  assert.ok(!sys.commands().some((c) => c.includes('--forget')));
});

test('reads the superblock generation', () => {
  assert.equal(parseGeneration('csum_type\t\t0 (crc32c)\ngeneration\t\t493\nroot\t\t30441472\n'), 493);
  assert.equal(parseGeneration(''), null);
});

test('a pool mounted under a temporary ID (an old drive has the same one) is reopened before a drive is added', async () => {
  const sys = server({ mounted: true });
  let temp = true;
  sys.on(BIN.umount, () => {
    temp = false;
    return {};
  });
  sys.readFile = async (file: string) => {
    if (file.endsWith('/temp_fsid')) return temp ? '1\n' : '0\n';
    throw new Error(`ENOENT ${file}`);
  };
  await storageAddDisk.run(storageAddDisk.validate({ device: '/dev/sdd' }), sys);
  const cmds = sys.commands();
  const at = (c: string) => cmds.indexOf(c);
  assert.ok(at('wipefs --all /dev/sdd') < at('umount /srv/storage'), cmds.join('\n'));
  assert.ok(at('umount /srv/storage') < at('btrfs device add -f /dev/sdd /srv/storage'));
});

test('a drive is added straight away when the pool has its own ID', async () => {
  const sys = server({ mounted: true });
  await storageAddDisk.run(storageAddDisk.validate({ device: '/dev/sdd' }), sys);
  assert.ok(!sys.commands().includes('umount /srv/storage'));
});
