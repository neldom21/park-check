// "Back by" trip mode on /map: is a block-side safe to leave the car on until
// the user returns? Pinned to the real trip that motivated it: leaving Wed
// 2026-11-04, back Mon 2026-11-09 evening. Nov 2026 starts on a Sunday, so
// Thu Nov 5 is the 1st Thursday and Mon Nov 9 / Tue Nov 10 / Wed Nov 11 are 2nd.

import test from 'node:test';
import assert from 'node:assert/strict';
import { laWallToInstant } from '../lib/schedule.js';
import { bucketForBackBy } from '../lib/map-color.js';

const NOW = laWallToInstant(2026, 11, 4, 12);     // Wed noon
const BACK_BY = laWallToInstant(2026, 11, 9, 20); // Mon 8pm

const EVERY = { week1: '1', week2: '1', week3: '1', week4: '1', week5: '1' };
const sweep = (weekday, fromhour, weeks = EVERY) =>
  ({ weekday, fromhour: String(fromhour), tohour: String(fromhour + 2), ...weeks });
const bucket = (...sweeps) => bucketForBackBy(sweeps, BACK_BY, NOW);

test('a sweep while away is red', () => {
  assert.equal(bucket(sweep('Thu', 8)), 'red');
  assert.equal(bucket(sweep('Fri', 9)), 'red');
  assert.equal(bucket(sweep('Mon', 9)), 'red');
});

test("today's sweep already happened, so next week's is the one that counts", () => {
  // Wed 7am: today's is past; next is Wed Nov 11, move by 5am — 33h after return.
  assert.equal(bucket(sweep('Wed', 7)), 'green');
});

test('week-of-month: a 2nd & 4th Thursday block is safe on the 1st Thursday', () => {
  // The case a day-of-week filter gets wrong: excluding "Thursday" hides it.
  const second4th = { week1: '0', week2: '1', week3: '0', week4: '1', week5: '0' };
  assert.equal(bucket(sweep('Thu', 8, second4th)), 'green');
  const first3rd = { week1: '1', week2: '0', week3: '1', week4: '0', week5: '0' };
  assert.equal(bucket(sweep('Thu', 8, first3rd)), 'red');
});

test('safe but tight: forced move within 12h of return is yellow', () => {
  // Tue 6am -> move by Tue 4am, 8h after landing Mon 8pm.
  assert.equal(bucket(sweep('Tues', 6)), 'yellow');
  // Tue noon -> move by Tue 10am, 14h after -> green.
  assert.equal(bucket(sweep('Tues', 12)), 'green');
});

test('any sweep on a multi-day block that falls while away makes it red', () => {
  assert.equal(bucket(sweep('Tues', 12), sweep('Fri', 9)), 'red');
});

test('the 2h buffer counts: a sweep just after return is still red', () => {
  // Mon 9pm sweep -> move by Mon 7pm, an hour before landing.
  assert.equal(bucket(sweep('Mon', 21)), 'red');
});

test('no sweeping data stays gray, never promised as safe', () => {
  assert.equal(bucketForBackBy([], BACK_BY, NOW), 'gray');
  assert.equal(bucketForBackBy(undefined, BACK_BY, NOW), 'gray');
});
