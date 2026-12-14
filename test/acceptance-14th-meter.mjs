// Live acceptance gate for the SFMTA Digital Curb API integration.
//
// Ground truth: two "unpaid meter" tickets at this exact spot -- south curb of
// 14th St between Dolores and Landers, by the Landers corner -- on
// Thu 2026-12-10 2:15pm and Fri 2026-12-11 11:17am. No meter head at the space;
// the pay station is at the corner. The alert at the time mentioned only the
// Thursday 8-10 sweeping, because hi6h-neyh carries no meter data.
//
// Hits the live SODA + curb APIs:
//   node --env-file=.env test/acceptance-14th-meter.mjs
import assert from 'node:assert/strict';
import { getParkingRules } from '../lib/rules.js';
import { buildParkingAlert } from '../lib/notify.js';
import { buildReminders } from '../lib/reminders.js';

const LAT = 37.76775; // 37°46'03.9"N
const LNG = -122.427778; // 122°25'40.0"W
const HEADING = 90; // facing east -> right-hand curb is South
const at = (iso) => Date.parse(`${iso}-08:00`);

// 1) Ticket #1: Thu 2:15pm -- the meter is running.
const thu = await getParkingRules(LAT, LNG, { heading: HEADING, nowMs: at('2026-12-10T14:15:00') });
console.log(buildParkingAlert(thu).text, '\n');
assert.match(thu.segment, /^14th St /, 'segment is 14th St');
assert.equal(thu.side, 'South');
assert.equal(thu.streetSweeping.weekday, 'Thu', 'sweeping still comes from the sweeping dataset');
assert.ok(thu.curb, 'curb API data present');
assert.equal(thu.curb.now.kind, 'meter', 'Thu 2:15pm is metered');
assert.ok(thu.curb.now.rateCents > 0);
assert.ok(thu.curb.rules.some((r) => /^Meter /.test(r)), 'the meter is listed among the curb rules');
assert.match(buildParkingAlert(thu).text, /METERED NOW/);

// 2) Ticket #2: parked overnight from Thu evening. Nothing is owed at 8pm, but
// the Friday 9am meter must be both in the alert and a scheduled reminder.
const thuEve = at('2026-12-10T20:00:00');
const eve = await getParkingRules(LAT, LNG, { heading: HEADING, nowMs: thuEve });
assert.notEqual(eve.curb.now.kind, 'meter', 'no meter at 8pm');
const pay = eve.curb.actions.find((a) => a.type === 'pay');
assert.ok(pay, 'a pay action exists');
assert.equal(new Date(pay.start).getTime(), at('2026-12-11T09:00:00'), 'meter starts Fri 9am');
assert.match(eve.plainEnglish, /Meter starts Friday 9am/);
const reminders = buildReminders(eve, thuEve);
console.log('Reminders:', reminders);
assert.ok(
  reminders.some((r) => Date.parse(r.fire_at) === at('2026-12-11T08:30:00') && /Meter starts/.test(r.message)),
  'a reminder fires Fri 8:30am',
);
// The Friday 11:17am ticket time is covered by that metered run.
assert.ok(new Date(pay.end).getTime() > at('2026-12-11T11:17:00'));

console.log('\n✅ ACCEPTANCE PASSED');
