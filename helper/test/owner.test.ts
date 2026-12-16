import assert from 'node:assert/strict';
import { test } from 'node:test';
import { usersMakeOwner, usersRemove, usersSetEnabled, usersSetLoginPassword } from '../src/actions/users.ts';
import { BIN, OWNER_FILE } from '../src/constants.ts';
import { FakeSys } from './fake-sys.ts';

const reject = (code: string) => (err: unknown) => (err as { code?: string }).code === code;

/** asha: made by HornbillOS (no login); nandu: an existing login account; sam: another HornbillOS user. */
function server() {
  const passwd: Record<string, string> = {
    asha: 'asha:x:1001:1500:Asha [hornbillos]:/nonexistent:/usr/sbin/nologin',
    nandu: 'nandu:x:1000:1000:Nandu:/home/nandu:/bin/bash',
    sam: 'sam:x:1002:1500:Sam [hornbillos]:/nonexistent:/usr/sbin/nologin',
  };
  const sys = new FakeSys();
  sys
    .on(BIN.getent, ([, name]) => (passwd[name!] ? { stdout: passwd[name!] + '\n' } : { code: 2 }))
    .on(BIN.id, () => ({ stdout: 'hornbill-users\n' }));
  return sys;
}

const owner = (username: string, password = 'a-good-password') =>
  usersMakeOwner.validate({ username, password });

test('the first administrator becomes a Linux login with sudo and the same password', async () => {
  const sys = server();
  const result = await usersMakeOwner.run(owner('asha'), sys);
  assert.deepEqual(result, { ok: true, home: '/home/asha' });
  const cmds = sys.commands();
  assert.ok(cmds.includes('usermod --append --groups sudo --shell /bin/bash --home /home/asha asha'));
  assert.ok(cmds.includes('mkhomedir_helper asha 0077'));
  const chpasswd = sys.calls.find((c) => c.file === BIN.chpasswd)!;
  assert.deepEqual(chpasswd.args, [], 'the password is never on the command line');
  assert.equal(chpasswd.input, 'asha:a-good-password\n');
  assert.equal(sys.files.get(OWNER_FILE), 'asha\n');
});

test('an existing login account keeps its own shell and home', async () => {
  const sys = server();
  sys.dirs.add('/home/nandu');
  await usersMakeOwner.run(owner('nandu'), sys);
  assert.ok(sys.commands().includes('usermod --append --groups sudo nandu'));
  assert.ok(!sys.commands().some((c) => c.startsWith('mkhomedir_helper')));
});

test('there is only one owner, and only the owner gets a login password', async () => {
  const sys = server();
  await usersMakeOwner.run(owner('asha'), sys);
  await usersMakeOwner.run(owner('asha', 'another-password'), sys); // repeating is fine
  await assert.rejects(usersMakeOwner.run(owner('sam'), sys), reject('exists'));
  await assert.rejects(
    usersSetLoginPassword.run(usersSetLoginPassword.validate({ username: 'sam', password: 'sam-password' }), sys),
    reject('not_owner'),
  );
  await usersSetLoginPassword.run(usersSetLoginPassword.validate({ username: 'asha', password: 'new-password!' }), sys);
  assert.equal(sys.calls.filter((c) => c.file === BIN.chpasswd).at(-1)!.input, 'asha:new-password!\n');
  assert.throws(() => usersMakeOwner.validate({ username: 'asha', password: 'x\nroot:pw' }), reject('invalid_params'));
});

test('the owner can never be removed or locked out through HornbillOS', async () => {
  const sys = server();
  await usersMakeOwner.run(owner('asha'), sys);
  await assert.rejects(usersRemove.run({ username: 'asha' }, sys), reject('owner'));
  await assert.rejects(usersSetEnabled.run({ username: 'asha', enabled: false }, sys), reject('owner'));
  assert.ok(!sys.commands().some((c) => c.startsWith('userdel') || c.startsWith('smbpasswd')));
  await usersRemove.run({ username: 'sam' }, sys);
  assert.ok(sys.commands().includes('userdel sam'));
});
