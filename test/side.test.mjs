// Side-of-street resolution: the geometry/heading confidence gate.
//
// REGRESSION SOURCE (2026-09-15, parking_events #134): parked on the SOUTH side
// of Clinton Park between Guerrero and Dolores, the reported position landed
// 0.7m NORTH of the shared centerline, so the geometric test returned "North"
// and the alert promised Mon 9-11 sweeping instead of the real Thu 8-10 — three
// days late, in the ticket-earning direction. Tesla's drive_state coordinates are
// map-matched toward the road graph, so sub-meter offsets are noise, not signal.

import test from 'node:test';
import assert from 'node:assert/strict';
import { sideFromHeading, nearestCardinal } from '../lib/geo.js';
import { resolveSide, SIDE_CONFIDENT_OFFSET_METERS } from '../lib/rules.js';

// An east-west centerline, like Clinton Park.
const EW_LINE = {
  type: 'LineString',
  coordinates: [[-122.4267, 37.769], [-122.4245, 37.769]],
};
const M_PER_DEG_LAT = 111320;
const northOf = (meters) => ({ lat: 37.769 + meters / M_PER_DEG_LAT, lng: -122.4256 });
const BOTH = ['South', 'North'];

const EAST = 83;   // heading recorded at the Clinton Park park -> right curb is South
const WEST = 263;  // opposite direction -> right curb is North

test('sideFromHeading applies the US right-hand parking rule', () => {
  assert.equal(sideFromHeading(83), 'South');   // pointing east -> south curb
  assert.equal(sideFromHeading(176), 'West');   // pointing south -> west curb
  assert.equal(sideFromHeading(349), 'East');   // pointing north -> east curb
  assert.equal(sideFromHeading(0), 'East');
  assert.equal(sideFromHeading(270), 'North');
});

test('sideFromHeading: no heading is not a guess', () => {
  assert.equal(sideFromHeading(null), null);
  assert.equal(sideFromHeading(undefined), null);
  assert.equal(sideFromHeading('nope'), null);
});

test('nearestCardinal snaps to the sides SF actually recorded', () => {
  assert.equal(nearestCardinal('South', BOTH), 'South');
  assert.equal(nearestCardinal('SouthEast', ['East', 'West']), 'East');
  assert.equal(nearestCardinal('South', []), null);
  assert.equal(nearestCardinal(null, BOTH), null);
});

test('REGRESSION Clinton Park: 0.7m offset loses to the heading', () => {
  const r = resolveSide({
    pt: northOf(0.7), line: EW_LINE, offsetMeters: 0.7, sides: BOTH, heading: EAST,
  });
  assert.equal(r.side, 'South', 'heading must win when the geometry is sub-meter');
  assert.equal(r.otherSide, 'North');
  assert.equal(r.basis, 'heading');
  assert.equal(r.confident, false);
  assert.equal(r.ambiguous, true, 'a tiebreak is not a reading — the alert must hedge');
});

test('a confident geometric fix is NOT overridden by the heading', () => {
  // 8m off the centerline is a real curb park. Heading says North (parked against
  // the left curb on a one-way, say); geometry is the better evidence here.
  const r = resolveSide({
    pt: northOf(8), line: EW_LINE, offsetMeters: 8, sides: BOTH, heading: EAST,
  });
  assert.equal(r.side, 'North');
  assert.equal(r.basis, 'geometry');
  assert.equal(r.confident, true);
  assert.equal(r.ambiguous, false);
});

test('two signals agreeing is confident even at a tiny offset', () => {
  const r = resolveSide({
    pt: northOf(0.5), line: EW_LINE, offsetMeters: 0.5, sides: BOTH, heading: WEST,
  });
  assert.equal(r.side, 'North');
  assert.equal(r.basis, 'agree');
  assert.equal(r.ambiguous, false);
});

test('no heading and a tiny offset: keep geometry, but admit it is a guess', () => {
  const r = resolveSide({
    pt: northOf(0.7), line: EW_LINE, offsetMeters: 0.7, sides: BOTH, heading: null,
  });
  assert.equal(r.side, 'North');
  assert.equal(r.basis, 'geometry-weak');
  assert.equal(r.ambiguous, true);
});

test('the threshold is exclusive at the boundary', () => {
  const at = resolveSide({
    pt: northOf(SIDE_CONFIDENT_OFFSET_METERS), line: EW_LINE,
    offsetMeters: SIDE_CONFIDENT_OFFSET_METERS, sides: BOTH, heading: EAST,
  });
  assert.equal(at.basis, 'geometry', 'exactly at the threshold counts as confident');
  const below = resolveSide({
    pt: northOf(3.9), line: EW_LINE, offsetMeters: 3.9, sides: BOTH, heading: EAST,
  });
  assert.equal(below.basis, 'heading');
});

test('one recorded side: the choice is forced, never ambiguous', () => {
  const r = resolveSide({
    pt: northOf(0.2), line: EW_LINE, offsetMeters: 0.2, sides: ['South'], heading: WEST,
  });
  assert.equal(r.side, 'South');
  assert.equal(r.otherSide, null);
  assert.equal(r.basis, 'only-side');
  assert.equal(r.ambiguous, false);
});

test('no recorded sides: no side, and nothing to hedge about', () => {
  const r = resolveSide({
    pt: northOf(1), line: EW_LINE, offsetMeters: 1, sides: [null, undefined], heading: EAST,
  });
  assert.equal(r.side, null);
  assert.equal(r.ambiguous, false);
});

// --- How the hedge reaches the phone ---------------------------------------

test('an ambiguous side shows BOTH schedules and flags the guess', async () => {
  const { buildParkingAlert } = await import('../lib/notify.js');
  const { text, buttons } = buildParkingAlert({
    segment: 'Clinton Park between Guerrero St and Dolores St',
    side: 'South',
    ambiguousSide: true,
    sideOffsetMeters: 0.7,
    streetSweeping: { weekday: 'Thu', from: '08:00', to: '10:00', weeksOfMonth: [1, 2, 3, 4, 5] },
    alternate: {
      side: 'North',
      streetSweeping: { weekday: 'Mon', from: '09:00', to: '11:00', weeksOfMonth: [1, 2, 3, 4, 5] },
      nextSweepStart: '2026-09-21T16:00:00.000Z',
      moveCarBy: '2026-09-21T14:00:00.000Z',
    },
    nextSweepStart: '2026-09-17T15:00:00.000Z', // the earlier (South) sweep
    moveCarBy: '2026-09-17T13:00:00.000Z',
    plainEnglish: 'Street sweeping Thursday 8am-10am.',
  });

  assert.match(text, /best guess/, 'a guessed side must not read like a reading');
  assert.match(text, /Side not confirmed/);
  assert.match(text, /0\.7m from the centerline/);
  assert.match(text, /South: Thu 8am-10am/);
  assert.match(text, /North: Mon 9am-11am/, 'the other side must be visible too');
  // The reminder has to match the earlier deadline the text promises.
  assert.match(buttons[0][0].url, /20260917T130000Z/);
});

test('a confident side stays clean — no hedging noise', async () => {
  const { buildParkingAlert } = await import('../lib/notify.js');
  const { text } = buildParkingAlert({
    segment: 'Dolores St between 14th St and Hidalgo Ter',
    side: 'West',
    ambiguousSide: false,
    sideOffsetMeters: 5.3,
    streetSweeping: { weekday: 'Wed', from: '07:00', to: '08:00', weeksOfMonth: [1, 2, 3, 4, 5] },
    alternate: null,
    nextSweepStart: '2026-09-16T14:00:00.000Z',
    moveCarBy: '2026-09-16T12:00:00.000Z',
    plainEnglish: 'Street sweeping Wednesday 7am-8am.',
  });
  assert.equal(/best guess|Side not confirmed/.test(text), false);
  assert.match(text, /Side: West/);
});
