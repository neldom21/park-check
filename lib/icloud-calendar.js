// Write parking events straight into an iCloud calendar over CalDAV.
//
// Auth: Apple ID + an APP-SPECIFIC password (account.apple.com -> Sign-In and
// Security -> App-Specific Passwords), never the real Apple ID password.
//   ICLOUD_USERNAME      Apple ID email
//   ICLOUD_APP_PASSWORD  app-specific password (revocable)
//   ICLOUD_CALENDAR      calendar display name, default "Parking"
//
// The calendar is dedicated to this app and created by the owner in the
// Calendar app (so it can be shared with the partner). On every new park the
// app deletes ITS OWN future events there (UID prefix "sfpark-") and writes the
// new ones -- events the owner adds by hand are never touched.

import { DAVClient } from 'tsdav';
import { UID_PREFIX } from './ical.js';

const DAY = 86_400_000;

export function icloudConfigured() {
  return Boolean(process.env.ICLOUD_USERNAME && process.env.ICLOUD_APP_PASSWORD);
}

const calName = () => process.env.ICLOUD_CALENDAR || 'Parking';
const nameOf = (c) => (typeof c.displayName === 'string' ? c.displayName : '');

export async function connect() {
  const client = new DAVClient({
    serverUrl: 'https://caldav.icloud.com',
    credentials: { username: process.env.ICLOUD_USERNAME, password: process.env.ICLOUD_APP_PASSWORD },
    authMethod: 'Basic',
    defaultAccountType: 'caldav',
  });
  await client.login();
  const calendars = await client.fetchCalendars();
  const calendar = calendars.find((c) => nameOf(c).trim().toLowerCase() === calName().toLowerCase());
  if (!calendar) {
    const have = calendars.map(nameOf).filter(Boolean).join(', ');
    throw new Error(`iCloud calendar "${calName()}" not found (have: ${have}). Create it in the Calendar app.`);
  }
  return { client, calendar, calendars };
}

const isOurs = (o) => typeof o.data === 'string' && o.data.includes(`UID:${UID_PREFIX}`);

// Delete this app's events that haven't happened yet. Returns how many.
export async function deleteFutureEvents({ client, calendar }, nowMs = Date.now()) {
  const objs = await client.fetchCalendarObjects({
    calendar,
    timeRange: { start: new Date(nowMs).toISOString(), end: new Date(nowMs + 120 * DAY).toISOString() },
  });
  let n = 0;
  for (const o of objs.filter(isOurs)) {
    await client.deleteCalendarObject({ calendarObject: o });
    n++;
  }
  return n;
}

// A new park: the old park's pending events go, the new ones arrive.
export async function replaceParkingEvents(events, nowMs = Date.now()) {
  const conn = await connect();
  const deleted = await deleteFutureEvents(conn, nowMs);
  let created = 0;
  for (const e of events) {
    const res = await conn.client.createCalendarObject({
      calendar: conn.calendar,
      // Unique per write: iCloud answers 401 to a PUT at a resource name that
      // was DELETEd moments before (seen live 2026-12-14), which is exactly what
      // re-syncing the same park would do. The UID inside stays stable.
      filename: `${e.uid.replace(/[^A-Za-z0-9-]/g, '_')}-${nowMs.toString(36)}.ics`,
      iCalString: e.ics,
    });
    if (!res.ok) throw new Error(`iCloud PUT failed (${res.status}) for ${e.uid}`);
    created++;
  }
  return { deleted, created };
}
