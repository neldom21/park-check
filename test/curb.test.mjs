// Curb-rule interpretation (lib/curb-rules.js) on synthetic CDS policies.
//
// REGRESSION SOURCE: two meter tickets (Thu 2026-12-10 2:15pm, Fri 2026-12-11
// 11:17am) on 14th St south curb, Dolores-Landers, while the alert only knew
// about Thursday sweeping. Live gate: test/acceptance-14th-meter.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCurb, sweepWindowsFromRows } from '../lib/curb-rules.js';
import { buildReminders } from '../lib/reminders.js';

const FOREVER = { start_date: 1420070400000, end_date: 253402214400000 };
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri'];
const span = (days, start, end) => ({ ...FOREVER, days_of_week: days, time_of_day_start: start, time_of_day_end: end, days_of_month: [], months: [] });
const rule = (activity, extra = {}) => ({ activity, rate: [], purposes: [], user_classes: [], user_classes_except: [], ...extra });
const policy = (priority, rules, spans) => ({ curb_policy_id: Math.random().toString(36), priority, rules, time_spans: spans });
const zone = (policies, extra = {}) => ({ curb_zone_id: Math.random().toString(36), street_name: '14TH ST', policies, ...extra });

const meter = (cents, days, start, end) =>
  policy(20, [rule('parking', { rate: [{ rate: cents, rate_unit: 'hour' }], max_stay: 4, max_stay_unit: 'hour' })], [span(days, start, end)]);
const sweep = (days, start, end) =>
  policy(11, [rule('no parking', { purposes: ['street cleaning'] })], [span(days, start, end)]);

// LA instants (PST in December).
const at = (iso) => Date.parse(`${iso}-08:00`);

const METERED = zone([
  meter(200, [...WEEKDAYS, 'sat'], '09:00', '12:00'),
  meter(225, [...WEEKDAYS, 'sat'], '12:00', '18:00'),
  sweep(['thu'], '08:00', '10:00'),
]);

test('metered now: pay now, 4h meter limit is the move-by', () => {
  const out = evaluateCurb([METERED], { nowMs: at('2026-12-11T11:17:00'), permitArea: 'S' });
  assert.equal(out.now.kind, 'meter');
  assert.equal(out.now.rateCents, 200);
  assert.equal(out.actions[0].type, 'pay');
  assert.equal(out.actions[0].now, true);
  assert.equal(out.moveBy.reason, '4h meter limit');
  assert.equal(out.moveBy.at.getTime(), at('2026-12-11T15:17:00'));
});

test('parked overnight: the meter start next morning is an action (the Friday ticket)', () => {
  const out = evaluateCurb([METERED], { nowMs: at('2026-12-10T20:00:00'), permitArea: 'S' });
  assert.equal(out.now.kind, 'ok');
  const pay = out.actions.find((a) => a.type === 'pay');
  assert.equal(pay.start.getTime(), at('2026-12-11T09:00:00'));
  assert.equal(pay.rateMin, 200);
  assert.equal(pay.rateMax, 225);
  // Paid from 9am, the 4h limit lands at 1pm, before the meter ends at 6pm.
  assert.equal(out.moveBy.at.getTime(), at('2026-12-11T13:00:00'));
});

test('Area S permit does NOT exempt you from a meter', () => {
  const z = zone([...METERED.policies, policy(20, [rule('parking', { user_classes: ['residential permit s'] })], [span(WEEKDAYS, '00:00', '23:59')])]);
  const out = evaluateCurb([z], { nowMs: at('2026-12-11T11:17:00'), permitArea: 'S' });
  assert.equal(out.now.kind, 'meter');
});

const RPP_S = zone([
  policy(20, [rule('parking', { max_stay: 2, max_stay_unit: 'hour' })], [span(['mon', 'tue', 'thu', 'fri'], '08:00', '20:00')]),
  // SF's data drops the permit rule on the sweeping day...
  policy(20, [rule('parking', { max_stay: 2, max_stay_unit: 'hour' })], [span(['wed'], '11:00', '20:00')]),
  policy(20, [rule('parking', { user_classes: ['residential permit s'] })], [span(['mon', 'tue', 'thu', 'fri'], '00:00', '23:59')]),
]);

test('Area S permit exempts the 2h limit, even on the day SF dropped the exemption', () => {
  const tue = evaluateCurb([RPP_S], { nowMs: at('2026-12-15T10:00:00'), permitArea: 'S' });
  assert.equal(tue.now.kind, 'ok');
  const wed = evaluateCurb([RPP_S], { nowMs: at('2026-12-16T12:00:00'), permitArea: 'S' });
  assert.equal(wed.now.kind, 'ok');
  assert.equal(wed.moveBy, null);
});

test('without the matching permit the 2h limit binds', () => {
  const out = evaluateCurb([RPP_S], { nowMs: at('2026-12-15T10:00:00'), permitArea: 'I' });
  assert.equal(out.now.kind, 'time-limit');
  assert.equal(out.moveBy.at.getTime(), at('2026-12-15T12:00:00'));
});

test('no parking right now -> move now', () => {
  const z = zone([policy(11, [rule('no parking')], [span(['mon', 'tue', 'wed', 'thu'], '08:00', '10:00')])]);
  const out = evaluateCurb([z], { nowMs: at('2026-12-14T08:30:00'), permitArea: 'S' });
  assert.equal(out.now.kind, 'no-parking');
  assert.equal(out.moveBy.now, true);
});

test('upcoming tow-away: move 2h before it starts', () => {
  const z = zone([policy(11, [rule('no stopping')], [span(WEEKDAYS, '16:00', '19:00')])]);
  const out = evaluateCurb([z], { nowMs: at('2026-12-14T09:00:00'), permitArea: 'S' });
  assert.equal(out.moveBy.reason, 'no stopping');
  assert.equal(out.moveBy.at.getTime(), at('2026-12-14T14:00:00'));
});

test('sweeping already covered by the Socrata dataset is not double-reported', () => {
  const windows = sweepWindowsFromRows([{ weekday: 'Thu', fromhour: '8', tohour: '10' }]);
  const out = evaluateCurb([METERED], { nowMs: at('2026-12-10T20:00:00'), permitArea: 'S', sweepWindows: windows });
  assert.ok(!out.rules.some((r) => /street cleaning/.test(r.text)), JSON.stringify(out.rules));
  const raw = evaluateCurb([METERED], { nowMs: at('2026-12-10T20:00:00'), permitArea: 'S' });
  assert.ok(raw.rules.some((r) => /street cleaning/.test(r.text)));
});

test('a driveway next to the car is not where the car is', () => {
  const driveway = zone([policy(11, [rule('no parking', { purposes: ['driveway'] })], [span([], '00:00', '23:59')])]);
  const out = evaluateCurb([driveway, METERED], { nowMs: at('2026-12-11T11:17:00'), permitArea: 'S' });
  assert.equal(out.now.kind, 'meter');
  assert.equal(out.zones.length, 1);
});

test('overnight span runs past midnight into the next day', () => {
  const z = zone([policy(11, [rule('no parking')], [span(['sun'], '16:30', '08:00')])]);
  const mon7 = evaluateCurb([z], { nowMs: at('2026-12-14T07:00:00'), permitArea: 'S' });
  assert.equal(mon7.now.kind, 'no-parking');
  const mon9 = evaluateCurb([z], { nowMs: at('2026-12-14T09:00:00'), permitArea: 'S' });
  assert.equal(mon9.now.kind, 'ok');
});

test('evening loading zone (18:00-00:00) ends at midnight', () => {
  const z = zone([policy(20, [rule('loading', { user_classes: ['commercial'] })], [span(WEEKDAYS, '18:00', '00:00')])]);
  const out = evaluateCurb([z], { nowMs: at('2026-12-14T19:00:00'), permitArea: 'S' });
  assert.equal(out.now.kind, 'no-parking');
  assert.equal(out.now.until.getTime(), at('2026-12-15T00:00:00'));
});

test('summary groups days and shows the price range', () => {
  const out = evaluateCurb([METERED], { nowMs: at('2026-12-10T20:00:00'), permitArea: 'S' });
  const m = out.rules.find((r) => r.kind === 'meter').text;
  assert.match(m, /Mon–Wed, Fri, Sat 9am–6pm/);
  assert.match(m, /Thu 10am–6pm/); // sweeping 8-10 outranks the meter
  assert.match(m, /\$2\.00–\$2\.25\/hr, 4h max/);
});

test('reminders: meter start 30 min early, then the move-by', () => {
  const nowMs = at('2026-12-10T20:00:00');
  const curb = evaluateCurb([METERED], { nowMs, permitArea: 'S' });
  const rules = {
    segment: '14th St between Dolores St and Landers St',
    curb,
    deadline: { at: curb.moveBy.at.toISOString(), kind: 'limit', reason: curb.moveBy.reason, eventStart: curb.moveBy.start.toISOString(), leadMin: 15 },
  };
  const r = buildReminders(rules, nowMs);
  assert.equal(r.length, 2);
  assert.equal(Date.parse(r[0].fire_at), at('2026-12-11T08:30:00'));
  assert.match(r[0].message, /Meter starts Fri 9:00 AM/);
  assert.equal(Date.parse(r[1].fire_at), at('2026-12-11T12:45:00'));
  assert.match(r[1].message, /Move your car/);
});

// --- Owner-verified corrections (lib/curb-overrides.js) ----------------------

test('overrides drop the bogus Sunday/Thu rules on the Dolores west curb only', async () => {
  const { applyCurbOverrides } = await import('../lib/curb-overrides.js');
  const sunday = policy(11, [rule('no parking')], [span(['sun'], '00:00', '23:59')]);
  const thu = policy(11, [rule('no parking')], [span(['thu'], '07:00', '08:00')]);
  const wed = sweep(['wed'], '07:00', '08:00');
  const westCurb = zone([sunday, thu, wed], {
    street_name: 'DOLORES ST',
    geometry: { type: 'LineString', coordinates: [[-122.426812, 37.76767], [-122.426769, 37.767213]] },
  });
  const median = zone([sunday, thu, wed], {
    street_name: 'DOLORES ST',
    geometry: { type: 'LineString', coordinates: [[-122.426707, 37.76767], [-122.426663, 37.767213]] },
  });
  const [w, m] = applyCurbOverrides([westCurb, median]);
  assert.deepEqual(w.policies.map((p) => p.time_spans[0].days_of_week), [['wed']]);
  assert.equal(m.policies.length, 3, 'median keeps its Sunday rules');
  assert.equal(westCurb.policies.length, 3, 'input not mutated');
  const out = evaluateCurb([w], { nowMs: at('2026-12-19T12:00:00'), permitArea: 'S' }); // a Saturday
  assert.ok(!out.rules.some((r) => /Sun|Thu/.test(r.text)));
});
