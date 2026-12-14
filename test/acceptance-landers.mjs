// Live acceptance test for the Socrata containment bug fixed in lib/sf-data.js.
// Ground truth: on 2026-08-31 the car parked mid-block on the WEST side of
// Landers St between 15th St and 14th St, whose sweeping is Fridays. The alert
// that actually went out named "14th St between Landers St and Market St"
// (Thu 8-10) -- the block around the corner -- because within_circle() matches
// only centerlines lying ENTIRELY inside the circle, so Landers St (152m long)
// was never in the candidate set at r=60 or r=120.
//
// Hits the real SF SODA API. Run: node test/acceptance-landers.mjs
import assert from 'node:assert/strict';
import { getParkingRules } from '../lib/rules.js';

// Exact coordinates recorded for parking_events id 112.
const LAT = 37.767555;
const LNG = -122.4279;

const out = await getParkingRules(LAT, LNG);
console.log(JSON.stringify(out, null, 2));

assert.match(out.segment, /^Landers St /, 'segment should be Landers St, not the 14th St block around the corner');
assert.match(out.segment, /14th St and 15th St/, 'segment should be the 14th-15th block');
assert.equal(out.side, 'West', 'side should be West');
assert.equal(out.streetSweeping.weekday, 'Fri', 'sweeping weekday Fri');
assert.equal(out.streetSweeping.from, '09:00', 'sweeping from 09:00');
assert.equal(out.streetSweeping.to, '11:00', 'sweeping to 11:00');
assert.equal(out.timeLimit.hours, 2, 'time limit 2h');
assert.equal(out.timeLimit.permitArea, 'S', 'permit area S');
assert.equal(out.timeLimit.appliesToMe, false, 'Area S exempts me');

// The next sweep must be a Friday 9am PT, and moveCarBy exactly 2h before it.
const start = new Date(out.nextSweepStart);
const move = new Date(out.moveCarBy);
assert.equal(start - move, 2 * 60 * 60 * 1000, 'moveCarBy = start - 2h');
const laHour = Number(
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', hour12: false }).format(start),
);
assert.equal(laHour, 9, 'next sweep starts at 9am PT');
const laDow = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }).format(start);
assert.equal(laDow, 'Fri', 'next sweep is a Friday');

console.log('\n✅ ACCEPTANCE PASSED');
