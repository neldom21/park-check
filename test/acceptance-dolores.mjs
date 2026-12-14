// Live acceptance test for the SF rules engine against the known Dolores & 14th
// case. Hits the real SF SODA API. Run: node test/acceptance-dolores.mjs
import assert from 'node:assert/strict';
import { getParkingRules } from '../lib/rules.js';

const LAT = 37.767599;
const LNG = -122.426828;

const out = await getParkingRules(LAT, LNG);
console.log(JSON.stringify(out, null, 2));

assert.match(out.segment, /Dolores St/, 'segment should be Dolores St');
assert.equal(out.side, 'West', 'side should be West');
assert.equal(out.streetSweeping.weekday, 'Wed', 'sweeping weekday Wed');
assert.equal(out.streetSweeping.from, '07:00', 'sweeping from 07:00');
assert.equal(out.streetSweeping.to, '08:00', 'sweeping to 08:00');
assert.equal(out.timeLimit.hours, 2, 'time limit 2h');
assert.equal(out.timeLimit.permitArea, 'S', 'permit area S');
assert.equal(out.timeLimit.appliesToMe, false, 'Area S exempts me');
assert.ok(out.nextSweepStart, 'has nextSweepStart');
assert.ok(out.moveCarBy, 'has moveCarBy');

// moveCarBy must be exactly 2h before nextSweepStart, and the sweep is a Wed 7am.
const start = new Date(out.nextSweepStart);
const move = new Date(out.moveCarBy);
assert.equal(start - move, 2 * 60 * 60 * 1000, 'moveCarBy = start - 2h');
const laHour = Number(
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', hour12: false }).format(start),
);
assert.equal(laHour, 7, 'next sweep starts at 7am PT');
const laDow = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }).format(start);
assert.equal(laDow, 'Wed', 'next sweep is a Wednesday');

// Curb API layer, with the owner-verified corrections (lib/curb-overrides.js):
// the west curb has NO Sunday rule (that belongs to the median) and NO Thu 7-8
// rule -- only Wed 7-8 sweeping, reported from the sweeping dataset.
const heading = await getParkingRules(LAT, LNG, { heading: 176 }); // facing south -> west curb
assert.ok(heading.curb, 'curb API data present');
assert.ok(!heading.curb.rules.some((r) => /Sun|Thu/.test(r)), `no Sun/Thu rules: ${JSON.stringify(heading.curb.rules)}`);
assert.equal(heading.deadline.kind, 'sweeping', 'the only deadline is Wednesday sweeping');

console.log('\n✅ ACCEPTANCE PASSED');
