import assert from 'node:assert/strict';
import test from 'node:test';
import { realSys } from '../src/sys.ts';

// Runs real programs, so only where they exist.
const unix = process.platform !== 'win32';

test('a program that exits without reading its input does not crash the helper', { skip: !unix }, async () => {
  // `true` exits at once; writing a large input to it hits a closed pipe (EPIPE).
  const result = await realSys.run('/bin/true', [], { input: 'x'.repeat(1 << 20) });
  assert.equal(result.code, 0);
});

test('programs without input get no stdin pipe', { skip: !unix }, async () => {
  const result = await realSys.run('/bin/cat', []);
  assert.equal(result.stdout, '');
});
