// iPhone pop-ups: message shaping + enrollment gate (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { htmlToText, notificationFromHtml, buildPayload } from '../lib/push.js';
import { buildParkingPush } from '../lib/notify.js';
import { validEnrollCode } from '../lib/enroll.js';

test('Telegram HTML becomes a plain-text pop-up: first line is the title', () => {
  const n = notificationFromHtml(
    '💰 <b>Meter starts Fri 9:00 AM</b> on 14th St &amp; Landers\n$2.00/hr, 4h max.\n\n<i>Reminder only</i>',
  );
  assert.equal(n.title, '💰 Meter starts Fri 9:00 AM on 14th St & Landers');
  assert.equal(n.body, '$2.00/hr, 4h max.\nReminder only');
  assert.equal(htmlToText('a &lt;b&gt;'), 'a <b>');
});

test('payload is Declarative Web Push (iOS 18.4+) with an absolute in-scope URL', () => {
  const p = JSON.parse(buildPayload({ title: 'T', body: 'B', tag: 'park' }));
  assert.equal(p.web_push, 8030);
  assert.equal(p.notification.title, 'T');
  assert.equal(p.notification.navigate, 'https://your-app.vercel.app/map');
  assert.equal(p.notification.tag, 'park');
  const long = JSON.parse(buildPayload({ title: 'T', body: 'x'.repeat(5000) }));
  assert.ok(long.notification.body.length <= 600, 'stays well under the 4KB push limit');
});

test('park pop-up leads with "metered now", then the move-by', () => {
  const n = buildParkingPush({
    segment: '14th St between Dolores St and Landers St',
    side: 'South',
    curb: {
      now: { kind: 'meter', rateCents: 225 },
      actions: [{ type: 'pay', now: true, start: '2026-12-10T22:15:00.000Z', end: '2026-12-11T02:00:00.000Z' }],
    },
    deadline: { at: '2026-12-11T21:00:00.000Z', kind: 'limit', reason: '4h meter limit', now: false },
    nextSweepStart: '2026-12-17T16:00:00.000Z',
  });
  assert.equal(n.title, '🚗 Parked: 14th St · Dolores St and Landers St (South)');
  const lines = n.body.split('\n');
  assert.match(lines[0], /Metered now — pay \(until 6:00 PM\)/);
  assert.match(lines[1], /Move by Fri, Dec 11, 1:00 PM — 4h meter limit/);
  assert.match(lines[2], /Sweeping Thu, Dec 17/);
});

test('sweeping-only park pop-up (curb data unavailable) still has the move-by', () => {
  const n = buildParkingPush({
    segment: 'Dolores St between 14th St and Hidalgo Ter',
    side: 'West',
    curb: null,
    moveCarBy: '2026-12-16T13:00:00.000Z',
    nextSweepStart: '2026-12-16T15:00:00.000Z',
  });
  assert.match(n.body, /Move by Wed, Dec 16, 5:00 AM/);
});

test('enrollment code: exact match only', () => {
  process.env.PUSH_ENROLL_CODE = 'abc123XYZ';
  assert.equal(validEnrollCode('abc123XYZ'), true);
  assert.equal(validEnrollCode(' abc123XYZ '), true);
  assert.equal(validEnrollCode('abc123XY'), false);
  assert.equal(validEnrollCode(undefined), false);
  delete process.env.PUSH_ENROLL_CODE;
  assert.equal(validEnrollCode('abc123XYZ'), false, 'no code configured -> nobody enrolls');
});
