// Map coloring, built ENTIRELY on the shared next-sweep computation so the map
// and the Telegram alert can never disagree. ISOMORPHIC (runs in the browser).

import { nextSweeping } from './schedule.js';
import { RED_HOURS, YELLOW_HOURS, BACK_BY_TIGHT_HOURS } from './map-config.js';

// The soonest upcoming sweep + forced-move time for a block-side, or null if the
// block has no upcoming sweep (→ gray). `sweeps` = the block-side's sweep rows
// ({ weekday, fromhour, tohour, week1..week5 }); moveCarBy already has the buffer.
export function moveInfo(sweeps, nowMs = Date.now()) {
  if (!sweeps || !sweeps.length) return null;
  return nextSweeping(sweeps, nowMs); // { start, end, moveCarBy, record } | null
}

// Hours from `nowMs` until the forced-move time (negative = already past-due).
export function hoursUntilMove(info, nowMs = Date.now()) {
  if (!info) return null;
  return (info.moveCarBy.getTime() - nowMs) / 3_600_000;
}

// 'red' | 'yellow' | 'green' | 'gray'. Past-due and <RED_HOURS both read red.
export function bucketFor(sweeps, nowMs = Date.now()) {
  const info = moveInfo(sweeps, nowMs);
  if (!info) return 'gray';
  const h = hoursUntilMove(info, nowMs);
  if (h < RED_HOURS) return 'red';
  if (h < YELLOW_HOURS) return 'yellow';
  return 'green';
}

// "Back by" (trip) mode: can the car sit untouched until `backByMs`?
// 'red' = a forced move falls before you're back; 'yellow' = safe, but the move
// is due within BACK_BY_TIGHT_HOURS of your return; 'green' = safe; 'gray' = no
// data. Same nextSweeping as everything else, so week-of-month schedules (e.g.
// 2nd & 4th Thu only), the sweep hour, and the move buffer are all accounted for
// — which is why this beats a plain day-of-week filter.
export function bucketForBackBy(sweeps, backByMs, nowMs = Date.now()) {
  const info = moveInfo(sweeps, nowMs);
  if (!info) return 'gray'; // same as bucketFor: no data is never promised as safe
  const marginH = (info.moveCarBy.getTime() - backByMs) / 3_600_000;
  if (marginH < 0) return 'red';
  if (marginH < BACK_BY_TIGHT_HOURS) return 'yellow';
  return 'green';
}
