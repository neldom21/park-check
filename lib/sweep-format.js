// Plain-English sweeping description for the /map tap-to-inspect popup.
// Sweeping ONLY (the map ignores RPP hour limits per the Area S exemption).
// ISOMORPHIC (runs in the browser). Reuses fmtLA so wording matches the alerts.

import { fmtLA } from './schedule.js';

const WEEKDAY_LONG = {
  Sun: 'Sunday', Mon: 'Monday', Tues: 'Tuesday', Wed: 'Wednesday',
  Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday',
};

const ORDINAL = ['', '1st', '2nd', '3rd', '4th', '5th'];

// 7 -> "7am", 8 -> "8am", 13 -> "1pm". Whole hours only (dataset is hourly).
function hourLabel(h) {
  const n = Number(h);
  const ampm = n < 12 || n === 24 ? 'am' : 'pm';
  let display = n % 12;
  if (display === 0) display = 12;
  return `${display}${ampm}`;
}

// [1,3] -> "1st & 3rd weeks", [1,2,3,4,5] -> "every week".
function weeksLabel(weeks) {
  if (!weeks.length || weeks.length === 5) return 'every week';
  const names = weeks.map((w) => ORDINAL[w]);
  const joined =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
  return `${joined} week${weeks.length > 1 ? 's' : ''}`;
}

function weeksOfMonth(record) {
  return [1, 2, 3, 4, 5].filter((w) => String(record[`week${w}`]) === '1');
}

// Format a Date in LA like "5am" / "5:30am" (drops :00).
function clockLA(date) {
  return fmtLA(date, { hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(':00', '')
    .replace(' ', '')
    .toLowerCase();
}

// Build the popup text from a block-side's props + the computed move info.
//   props: { blockside, sweeps: [...] }
//   info:  result of moveInfo() (may be null → no upcoming sweep)
// e.g. "East side · sweeping Wed 7–8am, 1st & 3rd weeks · Move by Wed 5am"
export function sweepPlainEnglish(props, info) {
  const rec = info?.record || props.sweeps?.[0];
  if (!rec) return `${props.blockside || 'This'} side · no sweeping data`;

  const day = WEEKDAY_LONG[rec.weekday] || rec.weekday;
  const window = `${hourLabel(rec.fromhour)}–${hourLabel(rec.tohour)}`;
  const weeks = weeksLabel(weeksOfMonth(rec));
  const side = props.blockside ? `${props.blockside} side` : 'This block';

  const parts = [`${side} · sweeping ${day} ${window}, ${weeks}`];
  if (info) {
    const moveDay = fmtLA(info.moveCarBy, { weekday: 'short' });
    parts.push(`Move by ${moveDay} ${clockLA(info.moveCarBy)}`);
  }
  return parts.join(' · ');
}
