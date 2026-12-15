import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foldersCreate, foldersMove, foldersSetMembers, folderPath } from '../src/actions/folders.ts';
import { HOSTNAME, updateHosts } from '../src/actions/system.ts';
import { usersEnsure, usersRemove, usersSetSharePassword } from '../src/actions/users.ts';
import { BIN } from '../src/constants.ts';
import { FakeSys } from './fake-sys.ts';

const reject = (code: string) => (err: unknown) => (err as { code?: string }).code === code;

/** A server with: nandu (installer account, adopted), asha (made by HornbillOS), and system users. */
function server() {
  const passwd: Record<string, string> = {
    root: 'root:x:0:0:root:/root:/bin/bash',
    nandu: 'nandu:x:1000:1000:Nandu:/home/nandu:/bin/bash',
    asha: 'asha:x:1001:1500:Asha [hornbillos]:/nonexistent:/usr/sbin/nologin',
    stranger: 'stranger:x:1002:1002:Someone:/home/stranger:/bin/bash',
  };
  const groups: Record<string, string> = {
    nandu: 'nandu sudo hornbill-users',
    asha: 'hornbill-users',
    stranger: 'stranger',
  };
  const sys = new FakeSys();
  sys
    .on(BIN.getent, ([db, name]) =>
      db === 'passwd' ? (passwd[name!] ? { stdout: passwd[name!] + '\n' } : { code: 2 }) : { stdout: `${name}:x:999:\n` },
    )
    .on(BIN.id, ([, name]) => ({ stdout: (groups[name!] ?? '') + '\n' }))
    .on(BIN.findmnt, () => ({ stdout: 'btrfs\n' }));
  return sys;
}

test('new users get an account that cannot log in to the server', async () => {
  const sys = server();
  sys.on(BIN.getent, ([, name]) =>
    sys.commands().some((c) => c.startsWith('useradd')) && name === 'ravi'
      ? { stdout: 'ravi:x:1003:1500:Ravi [hornbillos]:/nonexistent:/usr/sbin/nologin\n' }
      : { code: 2 },
  );
  const result = await usersEnsure.run(usersEnsure.validate({ username: 'ravi', fullName: 'Ravi K' }), sys);
  assert.deepEqual(result, { uid: 1003, managed: true });
  const useradd = sys.commands().find((c) => c.startsWith('useradd'))!;
  assert.match(useradd, /--shell \/usr\/sbin\/nologin/);
  assert.match(useradd, /--comment Ravi K \[hornbillos\]/);
});

test('the installer account is adopted, not changed', async () => {
  const sys = server();
  const result = await usersEnsure.run(usersEnsure.validate({ username: 'nandu', fullName: 'Nandu M' }), sys);
  assert.deepEqual(result, { uid: 1000, managed: false });
  assert.deepEqual(sys.commands().filter((c) => c.startsWith('use')), ['usermod --append --groups hornbill-users nandu']);
});

test('system accounts are never adopted', async () => {
  await assert.rejects(usersEnsure.run(usersEnsure.validate({ username: 'root', fullName: 'X' }), server()), reject('system_user'));
});

test('removing an adopted user keeps their Linux account', async () => {
  const sys = server();
  assert.deepEqual(await usersRemove.run(usersRemove.validate({ username: 'nandu' }), sys), { deletedAccount: false });
  assert.ok(!sys.commands().some((c) => c.startsWith('userdel')));
  assert.ok(sys.commands().includes('gpasswd --delete nandu hornbill-users'));
});

test('removing a HornbillOS user deletes their account', async () => {
  const sys = server();
  assert.deepEqual(await usersRemove.run(usersRemove.validate({ username: 'asha' }), sys), { deletedAccount: true });
  assert.ok(sys.commands().includes('userdel asha'));
});

test('accounts outside HornbillOS cannot be touched', async () => {
  const sys = server();
  await assert.rejects(usersRemove.run(usersRemove.validate({ username: 'stranger' }), sys), reject('not_managed'));
  await assert.rejects(
    usersSetSharePassword.run(usersSetSharePassword.validate({ username: 'stranger', password: 'password123' }), sys),
    reject('not_managed'),
  );
});

test('share passwords go through stdin, never the command line', async () => {
  const sys = server();
  await usersSetSharePassword.run(usersSetSharePassword.validate({ username: 'asha', password: 'tiger lily 9' }), sys);
  const call = sys.calls.find((c) => c.file === BIN.smbpasswd)!;
  assert.deepEqual(call.args, ['-a', '-s', 'asha']);
  assert.equal(call.input, 'tiger lily 9\ntiger lily 9\n');
  assert.throws(() => usersSetSharePassword.validate({ username: 'asha', password: 'two\nlines!' }), reject('invalid_params'));
});

test('folder names cannot escape the storage folder', () => {
  for (const name of ['..', '.hidden', 'a/b', 'Photos/../../etc', ' Photos', 'Photos.', 'Personal', 'lost+found', '']) {
    assert.throws(
      () => foldersCreate.validate({ id: 1, location: { kind: 'shared', name } }),
      reject('invalid_params'),
      JSON.stringify(name),
    );
  }
  for (const name of ['Photos', 'Family Photos', "Asha's Music", 'Backups (2026)', 'Fotos-Familie', 'ファイル']) {
    const { location } = foldersCreate.validate({ id: 1, location: { kind: 'shared', name } });
    assert.equal(folderPath(location), `/srv/storage/${name}`);
  }
  const personal = foldersCreate.validate({ id: 2, location: { kind: 'personal', username: 'asha' } });
  assert.equal(folderPath(personal.location), '/srv/storage/Personal/asha');
});

test('a new folder is a subvolume that only its access groups can open', async () => {
  const sys = server();
  await foldersCreate.run(foldersCreate.validate({ id: 7, location: { kind: 'shared', name: 'Photos' } }), sys);
  const cmds = sys.commands();
  assert.ok(cmds.includes('btrfs subvolume create /srv/storage/Photos'));
  assert.ok(cmds.includes('chmod 0770 /srv/storage/Photos'));
  const acl = 'u::rwx,g::---,o::---,g:hbf7-edit:rwx,g:hbf7-view:r-x,m::rwx';
  assert.ok(cmds.includes(`setfacl --set ${acl} /srv/storage/Photos`));
  assert.ok(cmds.includes(`setfacl --default --set ${acl} /srv/storage/Photos`));
});

test('changing access replaces group members and touches no files', async () => {
  const sys = server();
  await foldersSetMembers.run(foldersSetMembers.validate({ id: 7, edit: ['nandu'], view: ['asha'] }), sys);
  const cmds = sys.commands();
  assert.ok(cmds.includes('gpasswd -M nandu hbf7-edit'));
  assert.ok(cmds.includes('gpasswd -M asha hbf7-view'));
  assert.ok(!cmds.some((c) => c.startsWith('setfacl') || c.startsWith('chmod') || c.startsWith('chown')));
  assert.throws(() => foldersSetMembers.validate({ id: 7, edit: ['asha'], view: ['asha'] }), reject('invalid_params'));
  await assert.rejects(
    foldersSetMembers.run(foldersSetMembers.validate({ id: 7, edit: ['stranger'], view: [] }), sys),
    reject('not_managed'),
  );
});

test('folders can only move to a shared folder name', () => {
  assert.throws(
    () => foldersMove.validate({ from: { kind: 'shared', name: 'A' }, to: { kind: 'personal', username: 'asha' } }),
    reject('invalid_params'),
  );
});

test('server names work on Windows networks', () => {
  for (const ok of ['hornbill', 'nas-1', 'a']) assert.ok(HOSTNAME.test(ok), ok);
  for (const bad of ['Hornbill', '-nas', 'nas-', 'a-very-long-server-name', 'my nas', 'nas.local']) {
    assert.ok(!HOSTNAME.test(bad), bad);
  }
  assert.equal(updateHosts('127.0.0.1 localhost\n127.0.1.1 old\n', 'new'), '127.0.0.1 localhost\n127.0.1.1 new\n');
  assert.equal(updateHosts('127.0.0.1 localhost', 'new'), '127.0.0.1 localhost\n127.0.1.1 new\n');
});

test('an empty folder left by an interrupted attempt is taken over', async () => {
  const sys = server();
  sys.dirs.add('/srv/storage/Photos');
  sys.on('/usr/bin/stat', () => ({ stdout: 'directory\n' }));
  await foldersCreate.run(foldersCreate.validate({ id: 8, location: { kind: 'shared', name: 'Photos' } }), sys);
  const cmds = sys.commands();
  assert.ok(!cmds.includes('btrfs subvolume create /srv/storage/Photos'));
  assert.ok(cmds.some((c) => c.startsWith('setfacl --set') && c.endsWith('/srv/storage/Photos')));
});

test('an existing folder with files, or a link, is never taken over', async () => {
  const withFiles = server();
  withFiles.dirs.add('/srv/storage/Photos');
  withFiles.on('/usr/bin/stat', () => ({ stdout: 'directory\n' }));
  withFiles.on('/usr/bin/find', () => ({ stdout: '/srv/storage/Photos/cat.jpg\n' }));
  await assert.rejects(
    foldersCreate.run(foldersCreate.validate({ id: 8, location: { kind: 'shared', name: 'Photos' } }), withFiles),
    reject('exists'),
  );

  const link = server();
  link.dirs.add('/srv/storage/Photos');
  link.on('/usr/bin/stat', () => ({ stdout: 'symbolic link\n' }));
  await assert.rejects(
    foldersCreate.run(foldersCreate.validate({ id: 8, location: { kind: 'shared', name: 'Photos' } }), link),
    reject('exists'),
  );
  assert.ok(!link.commands().some((c) => c.startsWith('setfacl') || c.startsWith('chown')));
});
