// iCalendar generation for the iCloud "Parking" calendar (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIcs, fold, calendarEventsFromRules, UID_PREFIX } from '../lib/ical.js';

const unfold = (ics) => ics.replace(/\r\n /g, '');

test('VEVENT with UTC times, escaped text and an alarm at start', () => {
  const ics = buildIcs({
    uid: 'sfpark-1-move@x', start: '2026-12-11T21:00:00.000Z', end: '2026-12-11T21:30:00.000Z',
    summary: 'Move car; now, please', description: 'line1\nline2', alarmsMin: [0], nowMs: 0,
  });
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART:20261211T210000Z\r\n/);
  assert.match(ics, /DTEND:20261211T213000Z\r\n/);
  assert.match(ics, /SUMMARY:Move car\\; now\\, please\r\n/);
  assert.match(ics, /DESCRIPTION:line1\\nline2\r\n/);
  assert.match(ics, /BEGIN:VALARM\r\nACTION:DISPLAY\r\n.*\r\nTRIGGER:PT0M\r\nEND:VALARM/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
});

test('lines fold at 75 octets without splitting an emoji', () => {
  const line = `SUMMARY:${'🚗'.repeat(40)}`;
  const folded = fold(line);
  for (const l of folded.split('\r\n')) assert.ok(new TextEncoder().encode(l).length <= 75);
  assert.equal(folded.replace(/\r\n /g, ''), line);
});

const at = (iso) => Date.parse(`${iso}-08:00`);

test('the 14th St overnight park -> meter-start event (15 min alarm) + move-by event', () => {
  const nowMs = at('2026-12-10T20:00:00');
  const rules = {
    segment: '14th St between Dolores St and Landers St',
    plainEnglish: 'Meter starts Friday 9am ($2.00–$2.25/hr).',
    curb: {
      rules: ['Meter Mon–Sat 9am–6pm'],
      actions: [
        { type: 'pay', now: false, start: new Date(at('2026-12-11T09:00:00')), end: new Date(at('2026-12-11T18:00:00')) },
        { type: 'move', at: new Date(at('2026-12-11T13:00:00')) },
      ],
    },
    deadline: { at: new Date(at('2026-12-11T13:00:00')).toISOString(), kind: 'limit', reason: '4h meter limit', now: false },
  };
  const ev = calendarEventsFromRules(rules, { parkingEventId: 42, lat: 37.76775, lng: -122.427778, nowMs });
  assert.equal(ev.length, 2);
  const [meter, move] = ev.map((e) => unfold(e.ics));
  assert.ok(ev.every((e) => e.uid.startsWith(`${UID_PREFIX}42-`)));
  assert.match(meter, /DTSTART:20261211T170000Z/); // 9am PST
  assert.match(meter, /TRIGGER:-PT15M/);
  assert.match(meter, /Meter starts — pay or move/);
  assert.match(move, /SUMMARY:🚗 Move car — 4h meter limit/);
  assert.match(move, /DTSTART:20261211T210000Z/); // 1pm PST
  assert.match(move, /GEO:37\.767750;-122\.427778/);
  assert.match(move, /• Meter Mon–Sat 9am–6pm/);
});

test('sweeping-only rules (no combined deadline) still get a move-by event', () => {
  const ev = calendarEventsFromRules(
    { segment: 'Dolores St', moveCarBy: '2026-12-16T13:00:00.000Z', nextSweepStart: '2026-12-16T15:00:00.000Z' },
    { parkingEventId: 7, nowMs: at('2026-12-14T12:00:00') },
  );
  assert.equal(ev.length, 1);
  const ics = unfold(ev[0].ics);
  assert.match(ics, /Move car — street sweeping/);
  assert.match(ics, /DTEND:20261216T150000Z/, 'the event runs until the sweep starts');
});

test('"no parking right now" makes no calendar event (the pop-up handles it)', () => {
  const ev = calendarEventsFromRules(
    { curb: { actions: [] }, deadline: { at: new Date().toISOString(), now: true, reason: 'tow-away' } },
    { parkingEventId: 1 },
  );
  assert.equal(ev.length, 0);
});
