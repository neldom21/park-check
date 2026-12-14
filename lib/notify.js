// Telegram notification + Google Calendar deep link for the "move car" reminder.

import { fmtLA } from './schedule.js';

// Send an HTML message to a chat (defaults to TELEGRAM_CHAT_ID), with optional buttons.
export async function sendTelegram(text, { buttons, chatId } = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  chatId = chatId || process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) throw new Error('Missing TELEGRAM_BOT_TOKEN or chat id');
  const body = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (buttons) body.reply_markup = { inline_keyboard: buttons };
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!json.ok) throw new Error(`Telegram sendMessage failed: ${JSON.stringify(json)}`);
  return json;
}

// Google Calendar "create event" template URL. start/end are Date|ISO (UTC).
export function googleCalendarLink({ title, start, end, details, location }) {
  const fmt = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const params = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${fmt(start)}/${fmt(end)}` });
  if (details) params.set('details', details);
  if (location) params.set('location', location);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

const dayTime = (iso) =>
  `${fmtLA(new Date(iso), { weekday: 'short', month: 'short', day: 'numeric' })}, ` +
  fmtLA(new Date(iso), { hour: 'numeric', minute: '2-digit', hour12: true });

// "Thu 8-10" from a streetSweeping summary, for the side-by-side comparison.
function windowLabel(s) {
  if (!s) return 'no sweeping on record';
  return `${s.weekday} ${trimHour(s.from)}-${trimHour(s.to)}`;
}

// "08:00" -> "8am"
function trimHour(hhmm) {
  const n = Number(String(hhmm).split(':')[0]);
  const ampm = n < 12 || n === 24 ? 'am' : 'pm';
  return `${n % 12 === 0 ? 12 : n % 12}${ampm}`;
}

// Build the alert text + inline calendar button from a getParkingRules() result.
export function buildParkingAlert(rules) {
  const lines = [`🚗 <b>Parked: ${esc(rules.segment || 'Unknown block')}</b>`];
  if (rules.side) {
    // Never show a guessed side as though it were a reading.
    const qualifier = rules.ambiguousSide ? ' <i>(best guess)</i>' : '';
    lines.push(`Side: ${esc(rules.side)}${qualifier}`);
  }
  lines.push('');
  // What would earn a ticket in the next few minutes goes first, loudly.
  if (rules.curb?.now?.kind === 'no-parking') {
    lines.push(`🚫 <b>NO PARKING HERE RIGHT NOW</b> — ${esc(rules.curb.now.reason)}`);
    lines.push('');
  } else if (rules.curb?.now?.kind === 'meter') {
    lines.push('💰 <b>METERED NOW — PAY</b> at the pay station or by phone');
    lines.push('');
  }
  if (rules.plainEnglish) lines.push(esc(rules.plainEnglish));

  if (rules.curb?.rules?.length) {
    lines.push('');
    lines.push('📋 <b>Rules on this curb</b> (SFMTA data):');
    for (const r of rules.curb.rules) lines.push(`  • ${esc(r)}`);
  }

  // When the side could not be pinned down, show BOTH sides' schedules rather
  // than quietly picking one. The deadline below is already the earlier of the
  // two, so the message and the reminder agree.
  if (rules.ambiguousSide && rules.alternate) {
    lines.push('');
    lines.push(
      `⚠️ <b>Side not confirmed</b> — ${rules.sideOffsetMeters}m from the centerline, ` +
        'too close to tell. Both schedules:',
    );
    lines.push(`  • ${esc(rules.side)}: ${esc(windowLabel(rules.streetSweeping))}`);
    lines.push(`  • ${esc(rules.alternate.side)}: ${esc(windowLabel(rules.alternate.streetSweeping))}`);
    lines.push('<i>Going with whichever comes first.</i>');
  }

  if (rules.nextSweepStart || rules.deadline) lines.push('');
  if (rules.nextSweepStart) lines.push(`🧹 Next sweeping: <b>${dayTime(rules.nextSweepStart)}</b>`);
  if (rules.deadline && !rules.deadline.now) {
    const why = rules.deadline.kind === 'sweeping' ? '' : ` — ${esc(rules.deadline.reason)}`;
    lines.push(`⏰ Move by: <b>${dayTime(rules.deadline.at)}</b>${why}`);
  } else if (!rules.deadline && rules.moveCarBy) {
    lines.push(`⏰ Move by: <b>${dayTime(rules.moveCarBy)}</b>`);
  }
  lines.push('');
  lines.push('<i>Reminder only — posted signs are the law.</i>');

  let buttons;
  // No combined deadline (curb data unavailable) -> the sweeping one.
  const dl = rules.deadline
    ? (rules.deadline.now ? null : rules.deadline)
    : rules.moveCarBy
      ? { at: rules.moveCarBy, eventStart: rules.nextSweepStart, reason: 'street sweeping' }
      : null;
  if (dl) {
    const start = new Date(dl.at);
    const end = dl.eventStart && new Date(dl.eventStart) > start
      ? new Date(dl.eventStart)
      : new Date(start.getTime() + 30 * 60 * 1000);
    const url = googleCalendarLink({
      title: `Move car — ${dl.reason}`,
      start,
      end,
      details: rules.plainEnglish || '',
      location: rules.segment || '',
    });
    buttons = [[{ text: '➕ Add “Move car” reminder', url }]];
  }
  return { text: lines.join('\n'), buttons };
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// The same park alert, condensed for an iPhone pop-up (plain text; the lock
// screen shows ~4 lines). Most urgent first: what to do now, then move-by.
export function buildParkingPush(rules) {
  const where = rules.segment ? rules.segment.replace(/ between /, ' · ') : 'Unknown block';
  const side = rules.side ? ` (${rules.side}${rules.ambiguousSide ? '?' : ''})` : '';
  const lines = [];
  const now = rules.curb?.now;
  if (now?.kind === 'no-parking') lines.push(`🚫 No parking here right now — ${now.reason}`);
  else if (now?.kind === 'meter') {
    const pay = rules.curb.actions.find((a) => a.type === 'pay' && a.now);
    const until = pay ? fmtLA(new Date(pay.end), { hour: 'numeric', minute: '2-digit', hour12: true }) : null;
    lines.push(`💰 Metered now — pay${until ? ` (until ${until})` : ''}`);
  } else {
    const pay = rules.curb?.actions?.find((a) => a.type === 'pay');
    if (pay) lines.push(`💰 Meter starts ${dayTime(new Date(pay.start).toISOString())}`);
  }
  const dl = rules.deadline && !rules.deadline.now ? rules.deadline : null;
  if (dl) lines.push(`⏰ Move by ${dayTime(dl.at)}${dl.kind === 'sweeping' ? '' : ` — ${dl.reason}`}`);
  else if (!rules.deadline && rules.moveCarBy) lines.push(`⏰ Move by ${dayTime(rules.moveCarBy)}`);
  if (rules.nextSweepStart && dl?.kind !== 'sweeping') lines.push(`🧹 Sweeping ${dayTime(rules.nextSweepStart)}`);
  return { title: `🚗 Parked: ${where}${side}`, body: lines.join('\n') || 'No restrictions found for this spot.', tag: 'park' };
}
