import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchTimezones } from '../src/api/settings.ts';

const zones = [
  'America/Argentina/Buenos_Aires',
  'America/New_York',
  'America/North_Dakota/New_Salem',
  'Asia/Kolkata',
  'Europe/London',
  'Europe/Paris',
  'UTC',
];

test('time zone search matches words in any order, ignoring _ and /', () => {
  assert.deepEqual(searchTimezones(zones, 'new york'), ['America/New_York']);
  assert.deepEqual(searchTimezones(zones, 'york america'), ['America/New_York']);
  assert.deepEqual(searchTimezones(zones, 'buenos'), ['America/Argentina/Buenos_Aires']);
  assert.deepEqual(searchTimezones(zones, 'KOLKATA'), ['Asia/Kolkata']);
  assert.deepEqual(searchTimezones(zones, 'nowhere'), []);
  assert.deepEqual(searchTimezones(zones, '  '), zones);
});

test('time zone search puts city matches before region matches', () => {
  assert.deepEqual(searchTimezones(zones, 'new'), ['America/New_York', 'America/North_Dakota/New_Salem']);
  assert.deepEqual(searchTimezones(zones, 'europe'), ['Europe/London', 'Europe/Paris']);
  assert.equal(searchTimezones(Array.from({ length: 80 }, (_, i) => `Etc/Zone${i}`), 'zone').length, 50);
});
