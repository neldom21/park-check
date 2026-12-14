// ACCEPTANCE (live SODA): Clinton Park between Guerrero and Dolores.
//   node --env-file=.env test/acceptance-clinton.mjs
//
// Ground truth from the posted sign, confirmed by the owner on 2026-09-15:
//   SOUTH side -> Thursday 8-10am   (the side you can actually park on)
//   NORTH side -> Monday 9-11am     (no parking there at any time)
//
// This is the regression gate for the side-of-street confidence fix. The car
// reported 0.7m NORTH of the shared centerline while parked on the SOUTH side —
// Tesla map-matches drive_state coordinates onto the road graph, so the sign of
// that offset is noise. Before the fix the app answered "North, Mon 9-11": a
// deadline three days LATE. Heading (83 deg, pointing east -> right curb is
// south) is the signal that survives on a street this narrow.

import { getParkingRules } from '../lib/rules.js';

const LAT = 37.769046;
const LNG = -122.425777;
const HEADING = 83; // as recorded in parking_events #134

let failures = 0;
const check = (label, actual, expected) => {
  const ok = actual === expected;
  if (!ok) failures++;
  console.log(`${ok ? '✅' : '❌'} ${label}: ${JSON.stringify(actual)}${ok ? '' : ` (expected ${JSON.stringify(expected)})`}`);
};

console.log('--- with heading (what the car actually reports) ---');
const r = await getParkingRules(LAT, LNG, { heading: HEADING });
console.log(JSON.stringify(r, null, 2));

check('segment is Clinton Park', /^Clinton Park between/.test(r.segment || ''), true);
check('side', r.side, 'South');
check('side basis', r.sideBasis, 'heading');
check('flagged as a guess', r.ambiguousSide, true);
check('offset is sub-meter', r.sideOffsetMeters < 1, true);
check('sweeping day', r.streetSweeping?.weekday, 'Thu');
check('sweeping start hour', r.streetSweeping?.from, '08:00');
check('alternate side surfaced', r.alternate?.side, 'North');
check('alternate day', r.alternate?.streetSweeping?.weekday, 'Mon');

// The deadline must be the SOUTH (Thursday) sweep — both because that is the
// correct side and because it is the earlier of the two.
const deadline = new Date(r.nextSweepStart);
check('deadline lands on a Thursday',
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }).format(deadline),
  'Thu');
check('deadline side', r.deadlineSide, 'South');
check('move-by is 2h before the sweep',
  (deadline - new Date(r.moveCarBy)) / 3600000, 2);

console.log('\n--- without heading (older payloads / heading missing) ---');
const noHeading = await getParkingRules(LAT, LNG, {});
check('still flags the guess', noHeading.ambiguousSide, true);
check('falls back to geometry', noHeading.sideBasis, 'geometry-weak');
// Even guessing the wrong side, the hedge must surface the earlier deadline so
// the driver is never told to move LATER than the true sweep.
check('hedged deadline is still Thursday',
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }).format(new Date(noHeading.nextSweepStart)),
  'Thu');

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
