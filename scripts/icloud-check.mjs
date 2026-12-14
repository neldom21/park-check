// Check the iCloud calendar setup end to end, from your machine:
//   node --env-file=.env scripts/icloud-check.mjs          list calendars, find "Parking"
//   node --env-file=.env scripts/icloud-check.mjs --test   + create a test event 3 min out
//                                                          (alarm on your iPhone), then
//   node --env-file=.env scripts/icloud-check.mjs --clean  delete the app's future events
import { connect, deleteFutureEvents } from '../lib/icloud-calendar.js';
import { buildIcs, UID_PREFIX } from '../lib/ical.js';

const conn = await connect().catch((e) => {
  console.error('❌', e.message);
  process.exit(1);
});
console.log('✅ signed in; calendars:', conn.calendars.map((c) => c.displayName).join(', '));
console.log(`✅ using "${conn.calendar.displayName}"`);

if (process.argv.includes('--test')) {
  const start = Date.now() + 3 * 60_000;
  const uid = `${UID_PREFIX}test-${Date.now()}@your-app.vercel.app`;
  const res = await conn.client.createCalendarObject({
    calendar: conn.calendar,
    filename: `${encodeURIComponent(uid)}.ics`,
    iCalString: buildIcs({
      uid, start, end: start + 30 * 60_000,
      summary: '🚗 Test — SF Parking calendar alerts work',
      description: 'Created by scripts/icloud-check.mjs. Safe to delete.',
      alarmsMin: [0],
    }),
  });
  console.log(res.ok ? '✅ test event created — alarm in ~3 min' : `❌ create failed: HTTP ${res.status}`);
}
if (process.argv.includes('--clean')) {
  console.log('🧹 deleted', await deleteFutureEvents(conn), 'future app event(s)');
}
