import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foldersCreate, foldersSetMembers } from '../src/actions/folders.ts';
import { parseSmbstatus, renderSmbConf, sharingApply, sharingStatus } from '../src/actions/sharing.ts';
import { BIN } from '../src/constants.ts';
import { FakeSys } from './fake-sys.ts';

const reject = (code: string) => (err: unknown) => (err as { code?: string }).code === code;

const config = {
  hostname: 'hornbill',
  personal: true,
  shares: [
    { id: 2, name: 'Photos', guest: false, timeMachine: false },
    { id: 3, name: 'Media', guest: true, timeMachine: false },
    { id: 4, name: 'Backups', guest: false, timeMachine: true },
  ],
};

/** Lines of one [section] of an smb.conf. */
function section(conf: string, name: string): string[] {
  const start = conf.indexOf(`[${name}]\n`);
  assert.ok(start >= 0, `no [${name}] section`);
  const rest = conf.slice(start + name.length + 3);
  const end = rest.indexOf('\n[');
  return (end < 0 ? rest : rest.slice(0, end)).split('\n').map((l) => l.trim()).filter(Boolean);
}

test('each shared folder is a share open to its own groups only', () => {
  const conf = renderSmbConf(config);
  const photos = section(conf, 'Photos');
  assert.ok(photos.includes('path = /srv/storage/Photos'));
  assert.ok(photos.includes('valid users = +hbf2-edit +hbf2-view'));
  assert.ok(photos.includes('read list = +hbf2-view'));
  assert.ok(photos.includes('write list = +hbf2-edit'));
  assert.ok(photos.includes('guest ok = no'));
  assert.ok(photos.includes('recycle:repository = Recently deleted'));
});

test('guests are only allowed where a folder says so, and never by default', () => {
  const conf = renderSmbConf(config);
  assert.ok(section(conf, 'global').includes('map to guest = Bad User'));
  assert.ok(section(conf, 'Media').includes('guest ok = yes'));
  const none = renderSmbConf({ ...config, shares: config.shares.map((s) => ({ ...s, guest: false })) });
  assert.ok(section(none, 'global').includes('map to guest = Never'));
  assert.ok(section(none, 'global').includes('server min protocol = SMB2_10'));
});

test('Time Machine folders are marked for Macs and skip the recycle bin', () => {
  const backups = section(renderSmbConf(config), 'Backups');
  assert.ok(backups.includes('fruit:time machine = yes'));
  assert.ok(!backups.some((l) => l.startsWith('recycle:')));
});

test('everyone sees their own private folder as "My files"', () => {
  const mine = section(renderSmbConf(config), 'My files');
  assert.ok(mine.includes('path = /srv/storage/Personal/%U'));
  assert.ok(mine.includes('valid users = %U'));
  assert.ok(mine.includes('guest ok = no'));
  assert.ok(!renderSmbConf({ ...config, personal: false }).includes('[My files]'));
});

test('share names that Windows or Samba would misread are refused', () => {
  const apply = (name: string) =>
    sharingApply.validate({ enabled: true, hostname: 'hornbill', personal: false, shares: [{ id: 1, name }] });
  for (const name of ['My files', 'global', 'Homes', 'a,b', 'a+b', '100%', 'x]\n[global', 'Recently deleted']) {
    assert.throws(() => apply(name), reject('invalid_params'), JSON.stringify(name));
  }
  assert.throws(
    () => sharingApply.validate({ enabled: true, hostname: 'Bad Name!', personal: false, shares: [] }),
    reject('invalid_params'),
  );
  assert.throws(() => foldersCreate.validate({ id: 1, location: { kind: 'shared', name: 'Mine, yours' } }), reject('invalid_params'));
});

function sambaServer({ mounted = true, testparmOk = true } = {}) {
  const sys = new FakeSys();
  sys.files.set(BIN.smbd, '');
  sys.files.set('/etc/samba/smb.conf', '# Ubuntu default\n');
  sys
    .on(BIN.findmnt, () => (mounted ? { stdout: 'btrfs\n' } : { code: 1 }))
    .on(BIN.testparm, () => (testparmOk ? {} : { code: 1, stderr: 'Unknown parameter encountered\n' }))
    .on(BIN.systemctl, (args) => (args[0] === 'list-unit-files' ? { stdout: `${args[2]} enabled enabled\n` } : {}));
  return sys;
}

test('applying sharing checks the file, keeps the original, and starts the services', async () => {
  const sys = sambaServer();
  const result = await sharingApply.run(sharingApply.validate({ enabled: true, ...config }), sys);
  assert.deepEqual(result, { running: true });
  assert.equal(sys.files.get('/etc/samba/smb.conf.hornbillos-orig'), '# Ubuntu default\n');
  assert.match(sys.files.get('/etc/samba/smb.conf')!, /\[Photos\]/);
  assert.ok(sys.files.has('/etc/hornbillos/sharing-managed'));
  const cmds = sys.commands();
  assert.ok(cmds.includes('testparm --suppress-prompt /etc/samba/smb.conf.hornbillos-new'));
  assert.ok(cmds.includes('systemctl enable --now smbd.service'));
  assert.ok(cmds.includes('systemctl disable --now nmbd.service'));
  assert.ok(cmds.includes('systemctl enable --now wsdd-server.service'));
  assert.ok(cmds.includes('systemctl enable --now avahi-daemon.service'));
});

test('uses wsdd.service where there is no wsdd-server.service', async () => {
  const sys = sambaServer();
  sys.on(BIN.systemctl, (args) =>
    args[0] === 'list-unit-files' ? { stdout: args[2] === 'wsdd-server.service' ? '' : `${args[2]} enabled enabled\n` } : {},
  );
  await sharingApply.run(sharingApply.validate({ enabled: true, ...config }), sys);
  const cmds = sys.commands();
  assert.ok(cmds.includes('systemctl enable --now wsdd.service'));
  assert.ok(!cmds.some((c) => c.includes('enable --now wsdd-server')));
});

test('a file Samba rejects never replaces the working one', async () => {
  const sys = sambaServer({ testparmOk: false });
  await assert.rejects(sharingApply.run(sharingApply.validate({ enabled: true, ...config }), sys), reject('invalid_config'));
  assert.equal(sys.files.get('/etc/samba/smb.conf'), '# Ubuntu default\n');
  assert.ok(!sys.commands().some((c) => c.startsWith('systemctl')));
});

test('sharing off, or no storage, stops Samba and shares nothing', async () => {
  const off = sambaServer();
  assert.deepEqual(await sharingApply.run(sharingApply.validate({ ...config, enabled: false }), off), { running: false });
  assert.ok(off.commands().includes('systemctl disable --now smbd.service'));
  assert.ok(!off.files.get('/etc/samba/smb.conf')!.includes('[Photos]'));

  const noStorage = sambaServer({ mounted: false });
  assert.deepEqual(await sharingApply.run(sharingApply.validate({ ...config, enabled: true }), noStorage), { running: false });
  assert.ok(!noStorage.files.get('/etc/samba/smb.conf')!.includes('[My files]'));
});

test('a guest folder adds the guest account to its view group', async () => {
  const sys = new FakeSys();
  sys
    .on(BIN.getent, ([db, name]) =>
      db === 'passwd'
        ? { stdout: `${name}:x:1001:1500:${name === 'hornbill-guest' ? 'Guest' : 'Asha [hornbillos]'}:/nonexistent:/usr/sbin/nologin\n` }
        : { stdout: `${name}:x:999:\n` },
    )
    .on(BIN.id, () => ({ stdout: 'hornbill-users\n' }));
  await foldersSetMembers.run(foldersSetMembers.validate({ id: 3, edit: ['asha'], view: [], guest: true }), sys);
  assert.ok(sys.commands().includes('gpasswd -M hornbill-guest hbf3-view'));
});

test('connected people are read from smbstatus', () => {
  const json = JSON.stringify({
    sessions: {
      '3': { username: 'asha', remote_machine: '192.168.1.40', hostname: 'ipv4:192.168.1.40:51234' },
      '4': { username: '', remote_machine: '192.168.1.41' },
    },
    tcons: {
      a: { service: 'Photos', session_id: '3' },
      b: { service: 'IPC$', session_id: '3' },
      c: { service: 'My files', session_id: '3' },
    },
  });
  assert.deepEqual(parseSmbstatus(json), [
    { username: 'asha', machine: '192.168.1.40', shares: ['My files', 'Photos'] },
  ]);
  assert.deepEqual(parseSmbstatus('not json'), []);
});

test('status reports when Samba is not installed', async () => {
  assert.deepEqual(await sharingStatus.run({}, new FakeSys()), { installed: false, running: false, connections: [] });
});
