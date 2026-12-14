// iCalendar (RFC 5545) events for the iCloud "Parking" calendar.
//
// Pure: builds VEVENTs with a VALARM so the iPhone / Apple Watch alarm comes
// from the Calendar app itself -- a second, independent channel next to the
// Web Push pop-ups, and one that keeps working if the poller stops.

const MIN = 60_000;
const DOMAIN = 'your-app.vercel.app';
export const UID_PREFIX = 'sfpark-';

// UTC basic format: 20261211T210000Z
const icsDate = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

// TEXT escaping (RFC 5545 3.3.11).
function esc(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

// Fold content lines at 75 octets, never splitting a UTF-8 character (emoji).
export function fold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

// One VCALENDAR with one VEVENT. alarmsMin = minutes BEFORE start (0 = at start).
export function buildIcs({ uid, start, end, summary, description, location, lat, lng, url, alarmsMin = [0], nowMs = Date.now() }) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//park-check//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${icsDate(nowMs)}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${esc(summary)}`,
  ];
  if (description) lines.push(`DESCRIPTION:${esc(description)}`);
  if (location) lines.push(`LOCATION:${esc(location)}`);
  if (lat != null && lng != null) lines.push(`GEO:${Number(lat).toFixed(6)};${Number(lng).toFixed(6)}`);
  if (url) lines.push(`URL:${url}`);
  for (const m of alarmsMin) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${esc(summary)}`,
      `TRIGGER:${m ? `-PT${m}M` : 'PT0M'}`,
      'END:VALARM',
    );
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

// getParkingRules() output -> the calendar events for this park.
//   * the move-by deadline (sweeping, meter limit, tow-away...), alarm at its time
//   * each meter start before that deadline, alarm 15 min early
export function calendarEventsFromRules(rules, { parkingEventId, lat, lng, nowMs = Date.now() } = {}) {
  if (!rules) return [];
  const where = rules.segment || 'your parked car';
  const location = rules.segment ? `${rules.segment}, San Francisco, CA` : null;
  const mapUrl = lat != null && lng != null ? `https://maps.apple.com/?ll=${lat},${lng}&q=Parked%20car` : null;
  const notes = [rules.plainEnglish, ...(rules.curb?.rules || []).map((r) => `• ${r}`), 'Reminder only — posted signs are the law.']
    .filter(Boolean)
    .join('\n');
  const id = parkingEventId ?? nowMs;
  const events = [];

  const dl = rules.deadline && !rules.deadline.now
    ? rules.deadline
    : !rules.deadline && rules.moveCarBy
      ? { at: rules.moveCarBy, eventStart: rules.nextSweepStart, reason: 'street sweeping' }
      : null;
  const dlMs = dl ? new Date(dl.at).getTime() : Infinity;

  for (const [i, a] of (rules.curb?.actions || []).entries()) {
    if (a.type !== 'pay' || a.now) continue;
    const startMs = new Date(a.start).getTime();
    if (startMs >= dlMs || startMs <= nowMs) continue;
    const uid = `${UID_PREFIX}${id}-meter-${i}@${DOMAIN}`;
    events.push({
      uid,
      ics: buildIcs({
        uid, nowMs, lat, lng, location, url: mapUrl,
        start: startMs, end: startMs + 30 * MIN,
        summary: `💰 Meter starts — pay or move (${where})`,
        description: notes, alarmsMin: [15],
      }),
    });
  }

  if (dl && dlMs > nowMs) {
    const evMs = dl.eventStart ? new Date(dl.eventStart).getTime() : null;
    const uid = `${UID_PREFIX}${id}-move@${DOMAIN}`;
    events.push({
      uid,
      ics: buildIcs({
        uid, nowMs, lat, lng, location, url: mapUrl,
        start: dlMs, end: evMs && evMs > dlMs ? evMs : dlMs + 30 * MIN,
        summary: `🚗 Move car — ${dl.reason}`,
        description: notes, alarmsMin: [0],
      }),
    });
  }
  return events;
}
