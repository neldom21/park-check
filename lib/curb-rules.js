// Interpret SFMTA Digital Curb API zones (lib/curb-api.js) for the owner: what
// binds THIS car on THIS stretch of curb, minute by minute, and what to do next.
//
// Pure: no network. Everything is computed on a 7-day x 1440-minute grid of LA
// wall-clock minutes ("minute of week", Sun 00:00 = 0), which makes overnight
// spans, overlapping policies and "the meter hours have a gap on Thursday" all
// fall out of the same code instead of special cases.
//
// REGRESSION SOURCE (2026-12-10 / 12-11): two "unpaid meter" tickets on the south
// curb of 14th St between Dolores and Landers. The app only knew about sweeping
// (hi6h-neyh has no meters), so the alert said "street sweeping Thu 8-10" and
// nothing about the Mon-Sat 9-6 meter paid at the pay station on the corner.
// See test/acceptance-14th-meter.mjs.

import { laDateParts, laWallToInstant, MOVE_BUFFER_HOURS } from './schedule.js';

export const WEEK_MIN = 7 * 1440;
const DOW = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// Socrata sweeping weekday spellings (yhqp-riqs) -> dow.
const SWEEP_DOW = { Sun: 0, Mon: 1, Tue: 2, Tues: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// Minutes before a meter starts that the follow-up reminder fires.
export const PAY_REMINDER_LEAD_MIN = 30;

export function permitClass(area) {
  return area ? `residential permit ${String(area).toLowerCase()}` : null;
}

// "HH:MM" -> minutes. `isEnd` maps "23:59" and a midnight end to 1440 (CDS
// writes all-day spans as 00:00-23:59, and evening ones as e.g. 18:00-00:00).
function toMin(hhmm, isEnd = false) {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  const v = h * 60 + (m || 0);
  if (isEnd && (v === 1439 || v === 0)) return 1440;
  return v;
}

const MS = { minute: 60_000, hour: 3_600_000 };
function maxStayMin(rule) {
  if (rule.max_stay == null) return null;
  return rule.max_stay_unit === 'hour' ? rule.max_stay * 60 : rule.max_stay;
}
function rateCentsPerHour(rule) {
  const r = (rule.rate || [])[0];
  if (!r || r.rate == null) return 0;
  return r.rate_unit === 'minute' ? r.rate * 60 : r.rate;
}

// Fill `fn(minuteOfWeek)` for every minute a time span covers.
function eachMinute(span, fn) {
  const days = span.days_of_week?.length ? span.days_of_week.map((d) => DOW[d]) : [0, 1, 2, 3, 4, 5, 6];
  const start = toMin(span.time_of_day_start);
  let end = toMin(span.time_of_day_end, true);
  if (start === 0 && end === 0) end = 1440;
  for (const d of days) {
    if (d === undefined) continue;
    if (end > start) {
      for (let m = start; m < end; m++) fn(d * 1440 + m);
    } else {
      // Overnight: the named day's evening, then the next morning.
      for (let m = start; m < 1440; m++) fn(d * 1440 + m);
      for (let m = 0; m < end; m++) fn(((d + 1) % 7) * 1440 + m);
    }
  }
}

function spanLive(span, nowMs) {
  const s = span.start_date ?? -Infinity;
  const e = span.end_date ?? Infinity;
  return nowMs >= s && nowMs < e;
}

const isBan = (a) => a === 'no parking' || a === 'no stopping';

// A span that duplicates a Socrata sweeping window (same weekday + hours). The
// curb API has no week-of-month, so its copy of "1st & 3rd Thu" reads as every
// Thursday; the sweeping dataset is authoritative and is reported separately.
function isSweepDuplicate(span, sweepWindows) {
  if (!sweepWindows?.length) return false;
  const start = toMin(span.time_of_day_start);
  const end = toMin(span.time_of_day_end, true);
  const days = (span.days_of_week || []).map((d) => DOW[d]);
  if (!days.length) return false;
  return days.every((d) =>
    sweepWindows.some((w) => w.dow === d && w.start === start && w.end === end),
  );
}

// Socrata sweeping rows -> [{ dow, start, end }] in minutes.
export function sweepWindowsFromRows(rows) {
  const out = [];
  for (const r of rows || []) {
    const dow = SWEEP_DOW[r.weekday];
    if (dow === undefined) continue;
    out.push({ dow, start: Number(r.fromhour) * 60, end: Number(r.tohour) * 60 });
  }
  return out;
}

// Per-zone minute grid of what binds the owner.
function zoneGrid(zone, { nowMs, myClass, sweepWindows }) {
  const ban = new Array(WEEK_MIN).fill(null); // reason string
  const banPri = new Int16Array(WEEK_MIN).fill(32767);
  const meterRate = new Int32Array(WEEK_MIN);
  const meterMax = new Int32Array(WEEK_MIN);
  const limit = new Int32Array(WEEK_MIN); // general max stay, minutes
  const general = new Uint8Array(WEEK_MIN); // anyone may park
  const mine = new Uint8Array(WEEK_MIN); // my permit may park
  const reserved = new Array(WEEK_MIN).fill(null); // parking only for other classes
  const loading = new Array(WEEK_MIN).fill(null);

  // The RPP exemption is a property of the curb, but SF's data drops it on
  // single days (Landers St: "2h Wed 11-20" with no permit rule on Wed, while
  // the sign says "except Area S"). If the zone grants my permit at all, treat
  // its plain time limits as not binding me. Meters are never exempted.
  const permitZone = zone.policies.some((p) =>
    p.rules.some((r) => r.activity === 'parking' && myClass && r.user_classes?.includes(myClass)),
  );

  for (const p of zone.policies) {
    const spans = (p.time_spans || []).filter((s) => spanLive(s, nowMs));
    for (const r of p.rules || []) {
      const classes = r.user_classes || [];
      const exceptMe = myClass && (r.user_classes_except || []).includes(myClass);
      const forMe = !exceptMe && (!classes.length || (myClass && classes.includes(myClass)));
      for (const s of spans) {
        if (isBan(r.activity)) {
          if (!forMe || isSweepDuplicate(s, sweepWindows)) continue;
          const reason = r.purposes?.[0] || (r.activity === 'no stopping' ? 'no stopping' : 'no parking');
          eachMinute(s, (m) => {
            if (p.priority < banPri[m]) { banPri[m] = p.priority; ban[m] = reason; }
          });
        } else if (r.activity === 'loading') {
          const who = classes.length ? classes.join('/') : 'loading';
          eachMinute(s, (m) => { loading[m] = loading[m] || who; });
        } else if (r.activity === 'parking') {
          const rate = rateCentsPerHour(r);
          const stay = maxStayMin(r);
          if (!classes.length) {
            eachMinute(s, (m) => {
              general[m] = 1;
              if (rate) {
                meterRate[m] = Math.max(meterRate[m], rate);
                if (stay) meterMax[m] = meterMax[m] ? Math.min(meterMax[m], stay) : stay;
              } else if (stay && !permitZone) {
                limit[m] = limit[m] ? Math.min(limit[m], stay) : stay;
              }
            });
          } else if (forMe) {
            eachMinute(s, (m) => { mine[m] = 1; });
          } else {
            eachMinute(s, (m) => { reserved[m] = reserved[m] || classes.join('/'); });
          }
        }
      }
    }
  }

  // Collapse to one state per minute. Precedence = what gets you a ticket first.
  const state = new Array(WEEK_MIN);
  for (let m = 0; m < WEEK_MIN; m++) {
    if (ban[m]) state[m] = { kind: 'no-parking', reason: ban[m] };
    else if (loading[m] && !meterRate[m]) state[m] = { kind: 'no-parking', reason: `loading zone (${loading[m]})` };
    else if (meterRate[m]) state[m] = { kind: 'meter', rateCents: meterRate[m], maxStayMin: meterMax[m] || null };
    else if (limit[m] && !mine[m]) state[m] = { kind: 'time-limit', maxStayMin: limit[m] };
    else if (reserved[m] && !general[m] && !mine[m]) state[m] = { kind: 'no-parking', reason: `reserved for ${reserved[m]}` };
    else state[m] = OK;
  }
  return state;
}

const OK = Object.freeze({ kind: 'ok' });
const SEVERITY = { 'no-parking': 3, meter: 2, 'time-limit': 1, ok: 0 };

// Worst-of across zones: when the car's exact stretch is uncertain, the most
// restrictive candidate is the one that would cost a ticket.
function worst(a, b) {
  if (SEVERITY[b.kind] > SEVERITY[a.kind]) return b;
  if (SEVERITY[b.kind] < SEVERITY[a.kind]) return a;
  if (a.kind === 'meter') {
    return {
      kind: 'meter',
      rateCents: Math.max(a.rateCents, b.rateCents),
      maxStayMin: [a.maxStayMin, b.maxStayMin].filter(Boolean).sort((x, y) => x - y)[0] || null,
    };
  }
  if (a.kind === 'time-limit') return a.maxStayMin <= b.maxStayMin ? a : b;
  return a;
}

// A curb you can never park at (driveway, crosswalk, red zone).
function neverParkable(grid) {
  return grid.every((s) => s.kind === 'no-parking');
}

const sameState = (a, b) =>
  a.kind === b.kind && a.reason === b.reason && a.rateCents === b.rateCents && a.maxStayMin === b.maxStayMin;

// Walk LA wall-clock days from now and emit intervals of constant state.
// Instants are computed only at state boundaries: laWallToInstant builds Intl
// formatters, and doing it for all ~11k minutes made a single poll take seconds.
function timeline(grid, nowMs, horizonDays) {
  const intervals = [];
  let cur = null;
  const nowMinOfDay = laMinuteOfDay(nowMs);
  for (let off = 0; off <= horizonDays; off++) {
    const { y, mon, d, dow } = laDateParts(nowMs, off);
    for (let min = off === 0 ? nowMinOfDay : 0; min < 1440; min++) {
      const s = grid[dow * 1440 + min];
      if (cur && sameState(cur.state, s)) continue;
      const at = cur ? laWallToInstant(y, mon, d, Math.floor(min / 60), min % 60) : nowMs;
      if (cur) { cur.end = new Date(at); intervals.push(cur); }
      cur = { state: s, start: new Date(Math.max(at, nowMs)) };
    }
  }
  if (cur) { cur.end = new Date(laWallToInstant(...endOf(nowMs, horizonDays))); intervals.push(cur); }
  return intervals;
}
const LA_HM = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
});
function laMinuteOfDay(ms) {
  const p = Object.fromEntries(LA_HM.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}
function endOf(nowMs, horizonDays) {
  const { y, mon, d } = laDateParts(nowMs, horizonDays + 1);
  return [y, mon, d, 0, 0];
}

// From the intervals, what the driver must do and when, in order. Stops at the
// first "move": after that the car is somewhere else and the rest is moot.
function deriveActions(intervals, nowMs) {
  const actions = [];
  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i];
    const s = iv.state;
    if (s.kind === 'no-parking') {
      const isNow = iv.start.getTime() <= nowMs;
      const at = isNow ? new Date(nowMs) : new Date(Math.max(nowMs, iv.start - MOVE_BUFFER_HOURS * MS.hour));
      actions.push({ type: 'move', at, reason: s.reason, start: iv.start, end: iv.end, now: isNow });
      break;
    }
    if (s.kind === 'meter' || s.kind === 'time-limit') {
      // One contiguous paid / limited run (meter rates change mid-day: 9-12,
      // 12-3, 3-6 are separate intervals of the same run).
      let j = i;
      while (j + 1 < intervals.length && intervals[j + 1].state.kind === s.kind) j++;
      const run = intervals.slice(i, j + 1);
      const runStart = iv.start;
      const runEnd = intervals[j].end;
      const stay = Math.min(...run.map((r) => r.state.maxStayMin || Infinity));
      if (s.kind === 'meter') {
        const rates = run.map((r) => r.state.rateCents);
        actions.push({
          type: 'pay', at: runStart, now: runStart.getTime() <= nowMs, start: runStart, end: runEnd,
          rateMin: Math.min(...rates), rateMax: Math.max(...rates), maxStayMin: Number.isFinite(stay) ? stay : null,
        });
      }
      if (Number.isFinite(stay)) {
        const limitAt = new Date(runStart.getTime() + stay * MS.minute);
        if (limitAt < runEnd) {
          actions.push({
            type: 'move', at: limitAt, reason: s.kind === 'meter' ? `${fmtStay(stay)} meter limit` : `${fmtStay(stay)} limit`,
            start: limitAt, end: runEnd, now: false,
          });
          break;
        }
      }
      i = j;
    }
  }
  return actions;
}

// --- Human-readable weekly summary -------------------------------------------

export function fmtStay(min) {
  if (!min) return '';
  return min % 60 === 0 ? `${min / 60}h` : `${min}min`;
}
export function fmtClock(min) {
  const m = min % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (min === 1440) return 'midnight';
  const ampm = h < 12 ? 'am' : 'pm';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return mm ? `${h12}:${String(mm).padStart(2, '0')}${ampm}` : `${h12}${ampm}`;
}
export const fmtMoney = (c) => `$${(c / 100).toFixed(2)}`;

// Minute ranges within one day where pred holds -> "9am-6pm, 8pm-10pm".
function dayRanges(grid, dow, pred) {
  const out = [];
  let s = null;
  for (let m = 0; m <= 1440; m++) {
    const on = m < 1440 && pred(grid[dow * 1440 + m]);
    if (on && s === null) s = m;
    if (!on && s !== null) { out.push([s, m]); s = null; }
  }
  return out;
}

function dayList(days) {
  // Mon-first ordering; collapse consecutive runs.
  const order = [1, 2, 3, 4, 5, 6, 0];
  const idx = days.map((d) => order.indexOf(d)).sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < idx.length; i++) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1] === idx[j] + 1) j++;
    const a = DAY_NAMES[order[idx[i]]];
    const b = DAY_NAMES[order[idx[j]]];
    parts.push(j - i >= 2 ? `${a}–${b}` : j > i ? `${a}, ${b}` : a);
    i = j;
  }
  return parts.join(', ');
}

// "Mon–Fri 9am–6pm; Sat 9am–12pm" for the minutes where pred holds.
function weeklyLabel(grid, pred) {
  const groups = new Map();
  for (const d of [1, 2, 3, 4, 5, 6, 0]) {
    const r = dayRanges(grid, d, pred);
    if (!r.length) continue;
    if (r.length === 1 && r[0][0] === 0 && r[0][1] === 1440) {
      const key = 'all day';
      groups.set(key, [...(groups.get(key) || []), d]);
      continue;
    }
    const key = r.map(([a, b]) => `${fmtClock(a)}–${fmtClock(b)}`).join(', ');
    groups.set(key, [...(groups.get(key) || []), d]);
  }
  return [...groups].map(([hours, days]) => `${dayList(days)} ${hours}`).join('; ');
}

function summarize(grid) {
  const lines = [];
  const meters = grid.filter((s) => s.kind === 'meter');
  if (meters.length) {
    const rates = meters.map((s) => s.rateCents);
    const lo = Math.min(...rates);
    const hi = Math.max(...rates);
    const stays = [...new Set(meters.map((s) => s.maxStayMin).filter(Boolean))];
    const price = lo === hi ? `${fmtMoney(lo)}/hr` : `${fmtMoney(lo)}–${fmtMoney(hi)}/hr`;
    const stay = stays.length ? `, ${fmtStay(Math.min(...stays))} max` : '';
    lines.push({ kind: 'meter', text: `Meter ${weeklyLabel(grid, (s) => s.kind === 'meter')} (${price}${stay})` });
  }
  const limits = new Set(grid.filter((s) => s.kind === 'time-limit').map((s) => s.maxStayMin));
  for (const l of limits) {
    lines.push({ kind: 'time-limit', text: `${fmtStay(l)} limit ${weeklyLabel(grid, (s) => s.kind === 'time-limit' && s.maxStayMin === l)}` });
  }
  const reasons = new Set(grid.filter((s) => s.kind === 'no-parking').map((s) => s.reason));
  for (const r of reasons) {
    const label = r === 'no parking' || r === 'no stopping' ? cap(r) : `No parking — ${r}`;
    lines.push({ kind: 'no-parking', text: `${label} ${weeklyLabel(grid, (s) => s.kind === 'no-parking' && s.reason === r)}` });
  }
  return lines;
}
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// --- Entry point -------------------------------------------------------------

// zones: [{ ...zone, policies: [...] }] already narrowed to the car's curb.
// Returns null when there is nothing to say (no zones).
export function evaluateCurb(zones, {
  nowMs = Date.now(),
  permitArea = null,
  sweepWindows = [],
  horizonDays = 7,
} = {}) {
  if (!zones?.length) return null;
  const myClass = permitClass(permitArea);
  const grids = zones.map((z) => ({ zone: z, grid: zoneGrid(z, { nowMs, myClass, sweepWindows }) }));

  // Driveways / crosswalks / red curbs next to the car are not where it is
  // parked -- unless they are all there is.
  const parkable = grids.filter((g) => !neverParkable(g.grid));
  const used = parkable.length ? parkable : grids;

  const grid = used[0].grid.slice();
  for (const g of used.slice(1)) for (let m = 0; m < WEEK_MIN; m++) grid[m] = worst(grid[m], g.grid[m]);

  const intervals = timeline(grid, nowMs, horizonDays);
  const actions = deriveActions(intervals, nowMs);
  return {
    zones: used.map((g) => ({
      id: g.zone.curb_zone_id,
      street: g.zone.street_name,
      from: g.zone.cross_street_start_name,
      to: g.zone.cross_street_end_name,
    })),
    now: intervals[0] ? { ...intervals[0].state, until: intervals[0].end } : OK,
    rules: summarize(grid),
    actions,
    moveBy: actions.find((a) => a.type === 'move') || null,
  };
}
