// Unit tests for the park-detection decision. Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyPark, blockfaceChanged, JITTER_METERS, NEW_PARK_METERS } from '../lib/park.js';

const SPOT_A = { lat: 37.7596, lng: -122.4269 };
// ~300m away (clearly a different block).
const AWAY = { lat: 37.767599, lng: -122.426828 };

// The 2026-09-04 miss, to the meter: parked on Landers St, then moved around the
// corner onto 14th St — 37.4m, inside the old single 50m guard.
const LANDERS = { lat: 37.767555, lng: -122.4279 };
const CORNER = { lat: 37.767745, lng: -122.428251 };

const parkedAt = (p) => ({ last_shift_state: 'P', last_park_lat: p.lat, last_park_lng: p.lng });

test('drove (D) then parked at a fresh spot -> new park', () => {
  const prev = { last_shift_state: 'D', last_park_lat: null, last_park_lng: null };
  const r = classifyPark({ shift: 'P', ...AWAY, prev });
  assert.equal(r.newPark, true);
  assert.equal(r.seededBaseline, false);
});

test('cold start, already parked, no history -> seed baseline, no alert', () => {
  const r = classifyPark({ shift: 'P', ...SPOT_A, prev: null });
  assert.equal(r.newPark, false);
  assert.equal(r.seededBaseline, true);
  assert.equal(r.needsBlockfaceCheck, false);
});

test('woke from sleep at same spot (null -> P, same loc) -> not a new park', () => {
  const prev = { last_shift_state: null, last_park_lat: SPOT_A.lat, last_park_lng: SPOT_A.lng };
  const r = classifyPark({ shift: 'P', ...SPOT_A, prev });
  assert.equal(r.newPark, false);
  assert.equal(r.seededBaseline, false);
  assert.equal(r.needsBlockfaceCheck, false);
  assert.ok(r.sameSpot);
});

test('appeared parked far from last park, no driving seen (sleep gap) -> new park', () => {
  const prev = parkedAt(SPOT_A); // last known park was SPOT_A
  const r = classifyPark({ shift: 'P', ...AWAY, prev });
  assert.equal(r.newPark, true);
});

test('GPS jitter within the jitter band -> not a new park, no lookup', () => {
  const prev = parkedAt(SPOT_A);
  const jitter = { lat: SPOT_A.lat + 0.0001, lng: SPOT_A.lng + 0.0001 }; // ~14m
  const r = classifyPark({ shift: 'P', ...jitter, prev });
  assert.ok(r.distFromLastPark <= JITTER_METERS, 'fixture must sit inside the jitter band');
  assert.equal(r.newPark, false);
  assert.equal(r.needsBlockfaceCheck, false, 'no Socrata call for plain GPS drift');
});

test('still driving (D) -> nothing', () => {
  const r = classifyPark({ shift: 'D', ...AWAY, prev: parkedAt(SPOT_A) });
  assert.equal(r.newPark, false);
  assert.equal(r.seededBaseline, false);
  assert.equal(r.needsBlockfaceCheck, false);
});

test('parked but no location -> nothing', () => {
  const r = classifyPark({ shift: 'P', lat: null, lng: null, prev: parkedAt(SPOT_A) });
  assert.equal(r.newPark, false);
  assert.equal(r.seededBaseline, false);
  assert.equal(r.needsBlockfaceCheck, false);
});

test('drove away then returned to the same space -> not a new park (rules unchanged)', () => {
  // Previously named "driving signal wins", which contradicted its own assertion.
  // The driving signal deliberately does NOT override the jitter guard: back in
  // the same space means the same rules, so there is nothing new to say.
  const prev = { last_shift_state: 'D', last_park_lat: SPOT_A.lat, last_park_lng: SPOT_A.lng };
  const r = classifyPark({ shift: 'P', ...SPOT_A, prev });
  assert.equal(r.sameSpot, true);
  assert.equal(r.newPark, false);
  assert.equal(r.needsBlockfaceCheck, false);
});

// --- The 2026-09-04 regression -------------------------------------------

test('REGRESSION: 37m move around the corner is ambiguous, not silently dropped', () => {
  const prev = parkedAt(LANDERS);
  const r = classifyPark({ shift: 'P', ...CORNER, prev });
  assert.equal(r.distFromLastPark, 37, 'the real distance that was swallowed');
  assert.ok(r.distFromLastPark < NEW_PARK_METERS, 'still inside the old 50m guard');
  assert.equal(r.sameSpot, false, 'must NOT be written off as a sleep-wake duplicate');
  assert.equal(r.newPark, false, 'distance alone cannot prove it either');
  assert.equal(r.needsBlockfaceCheck, true, 'the blockface must decide');
});

test('REGRESSION: the missed drive does not change the outcome either way', () => {
  // At a multi-minute poll interval a whole short drive fits between two ticks.
  // The classification must not depend on having seen D.
  const seen = classifyPark({ shift: 'P', ...CORNER, prev: { ...parkedAt(LANDERS), last_shift_state: 'D' } });
  const missed = classifyPark({ shift: 'P', ...CORNER, prev: parkedAt(LANDERS) });
  assert.deepEqual({ ...seen, drivingBefore: null }, { ...missed, drivingBefore: null });
  assert.equal(seen.needsBlockfaceCheck, true);
  assert.equal(missed.needsBlockfaceCheck, true);
});

// --- blockfaceChanged -----------------------------------------------------

const baseline = { last_segment: 'Landers St between 14th St and 15th St', last_side: 'West' };

test('blockfaceChanged: different street -> changed', () => {
  const now = { segment: '14th St between Landers St and Market St', side: 'South' };
  assert.equal(blockfaceChanged(now, baseline), true);
});

test('blockfaceChanged: same street, other side -> changed (different sweep day)', () => {
  const now = { segment: baseline.last_segment, side: 'East' };
  assert.equal(blockfaceChanged(now, baseline), true);
});

test('blockfaceChanged: same blockface and side -> unchanged (shuffled along the curb)', () => {
  const now = { segment: baseline.last_segment, side: baseline.last_side };
  assert.equal(blockfaceChanged(now, baseline), false);
});

test('blockfaceChanged: no baseline yet -> not a change (seed it, never guess)', () => {
  const now = { segment: '14th St between Landers St and Market St', side: 'South' };
  assert.equal(blockfaceChanged(now, { last_segment: null, last_side: null }), false);
  assert.equal(blockfaceChanged(now, null), false);
});

test('blockfaceChanged: rules unresolved -> not a change', () => {
  assert.equal(blockfaceChanged({ segment: null, side: null }, baseline), false);
});
