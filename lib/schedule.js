// Compute the next street-sweeping datetime for a set of sweeping records on a
// blockside. Handles nth-weekday-of-month (week1..week5) and America/Los_Angeles
// (incl. DST) without external date libs.

const TZ = 'America/Los_Angeles';

// Hours before a sweep starts that we tell the driver to move the car. Single
// source of truth for BOTH the Telegram alert path and the /map coloring, so the
// two can never promise different move-by times.
export const MOVE_BUFFER_HOURS = 2;

const WEEKDAY = { Sun: 0, Mon: 1, Tues: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// Offset (ms) that `tz` had at a given UTC instant: (wall clock as UTC) - utc.
function tzOffsetMs(utcMs, tz = TZ) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const m = {};
  for (const p of parts) m[p.type] = p.value;
  const asUTC = Date.UTC(+m.year, +m.month - 1, +m.day, +m.hour, +m.minute, +m.second);
  return asUTC - utcMs;
}

// LA wall-clock (y, m, d, h) -> UTC instant (ms), DST-correct via two passes.
export function laWallToInstant(y, mon, d, h, min = 0) {
  const guess = Date.UTC(y, mon - 1, d, h, min, 0);
  let inst = guess - tzOffsetMs(guess);
  inst = guess - tzOffsetMs(inst); // refine across DST boundaries
  return inst;
}

// Calendar date (y,m,d) in LA for "now + dayOffset" days.
export function laDateParts(nowMs, dayOffset = 0) {
  const m = {};
  for (const p of new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(nowMs))) m[p.type] = p.value;
  // Shift by whole days using UTC calendar arithmetic.
  const base = Date.UTC(+m.year, +m.month - 1, +m.day + dayOffset);
  const dt = new Date(base);
  return { y: dt.getUTCFullYear(), mon: dt.getUTCMonth() + 1, d: dt.getUTCDate(), dow: dt.getUTCDay() };
}

// Earliest future sweeping start across `records`. Returns { start, end, record }
// or null. Each record: { weekday, fromhour, tohour, week1..week5 }.
export function nextSweeping(records, nowMs = Date.now(), horizonDays = 60) {
  let best = null;
  for (let off = 0; off <= horizonDays; off++) {
    const { y, mon, d, dow } = laDateParts(nowMs, off);
    const weekOfMonth = Math.ceil(d / 7); // 1st/2nd/... occurrence of this weekday
    for (const r of records) {
      const wd = WEEKDAY[r.weekday];
      if (wd === undefined || wd !== dow) continue;
      if (String(r[`week${weekOfMonth}`]) !== '1') continue;
      const startMs = laWallToInstant(y, mon, d, Number(r.fromhour), 0);
      if (startMs <= nowMs) continue;
      if (!best || startMs < best.startMs) {
        const endMs = laWallToInstant(y, mon, d, Number(r.tohour), 0);
        best = { startMs, endMs, record: r };
      }
    }
    if (best) break; // first day with any match holds the earliest
  }
  if (!best) return null;
  return {
    start: new Date(best.startMs),
    end: new Date(best.endMs),
    moveCarBy: new Date(best.startMs - MOVE_BUFFER_HOURS * 60 * 60 * 1000),
    record: best.record,
  };
}

// Format a Date in LA as e.g. "Wed 7:00am" or full ISO with offset.
export function fmtLA(date, opts = {}) {
  return new Intl.DateTimeFormat('en-US', { timeZone: TZ, ...opts }).format(date);
}
