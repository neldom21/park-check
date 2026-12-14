// Follow-up reminders after a park: "the meter starts at 9am" and "move now".
//
// WHY. The park alert fires once, when the car parks. The second 14th St ticket
// (Fri 2026-12-11 11:17am) was for a car parked since Thursday: nothing was
// owed overnight, the meter started at 9am, and no message told anyone. These
// rows are written at park time and sent by the poller when due -- BEFORE it
// talks to Tesla, so a sleeping car (408) cannot swallow them.

import { fmtLA } from './schedule.js';
import { fmtMoney, fmtStay, PAY_REMINDER_LEAD_MIN } from './curb-rules.js';

const MIN = 60_000;
// Don't schedule something that would fire right on top of the park alert.
const MIN_LEAD_MS = 10 * MIN;

const when = (d) =>
  `${fmtLA(new Date(d), { weekday: 'short' })} ${fmtLA(new Date(d), { hour: 'numeric', minute: '2-digit', hour12: true })}`;

// rules = getParkingRules() output. Returns [{ fire_at: ISO, message: HTML }].
export function buildReminders(rules, nowMs = Date.now()) {
  if (!rules) return [];
  const where = rules.segment ? ` on ${rules.segment}` : '';
  const out = [];
  const deadlineMs = rules.deadline ? new Date(rules.deadline.at).getTime() : Infinity;

  // Every future meter start before the car has to move anyway.
  for (const a of rules.curb?.actions || []) {
    if (a.type !== 'pay' || a.now) continue;
    const startMs = new Date(a.start).getTime();
    if (startMs >= deadlineMs) continue;
    const fire = startMs - PAY_REMINDER_LEAD_MIN * MIN;
    if (fire < nowMs + MIN_LEAD_MS) continue;
    const price = a.rateMin === a.rateMax ? fmtMoney(a.rateMin) : `${fmtMoney(a.rateMin)}–${fmtMoney(a.rateMax)}`;
    const stay = a.maxStayMin ? `, ${fmtStay(a.maxStayMin)} max` : '';
    out.push({
      fire_at: new Date(fire).toISOString(),
      message:
        `💰 <b>Meter starts ${when(a.start)}</b>${esc(where)}\n` +
        `${price}/hr${stay}. Pay at the pay station or by phone — or move the car.`,
    });
  }

  if (rules.deadline && !rules.deadline.now) {
    const fire = deadlineMs - (rules.deadline.leadMin || 0) * MIN;
    if (fire >= nowMs + MIN_LEAD_MS) {
      const ev = rules.deadline.eventStart && rules.deadline.eventStart !== rules.deadline.at
        ? ` (${esc(rules.deadline.reason)} at ${when(rules.deadline.eventStart)})`
        : ` (${esc(rules.deadline.reason)})`;
      out.push({
        fire_at: new Date(fire).toISOString(),
        message: `⏰ <b>Move your car${esc(where)}</b> by ${when(rules.deadline.at)}${ev}.`,
      });
    }
  }
  return out.sort((a, b) => a.fire_at.localeCompare(b.fire_at));
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
