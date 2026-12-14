// Assembler: given a parked GPS point, return the parking rules for that exact
// blockface + side, what binds the owner, and when to move the car.
// See docs/step5-sf-data-approach.md for the verified approach + acceptance test.

import { fetchSweeping, fetchRegulations } from './sf-data.js';
import { sideOfStreet, sideFromHeading, nearestCardinal, nearestRow } from './geo.js';
import { nextSweeping, fmtLA } from './schedule.js';
import { interpret, USER_PERMIT_AREA } from './regulations.js';
import { fetchCurbNear } from './curb-api.js';
import { applyCurbOverrides } from './curb-overrides.js';
import { selectCurbZones } from './geo.js';
import { evaluateCurb, sweepWindowsFromRows, fmtStay, fmtMoney } from './curb-rules.js';

const pad2 = (n) => String(n).padStart(2, '0');
const hm = (h) => `${pad2(Number(h))}:00`;

// "09:00" -> "9am", matching the wording used elsewhere in the alert.
function hourLabel(hhmm) {
  const n = Number(String(hhmm).split(':')[0]);
  const ampm = n < 12 || n === 24 ? 'am' : 'pm';
  return `${n % 12 === 0 ? 12 : n % 12}${ampm}`;
}

// Perpendicular distance from the centerline below which the GEOMETRIC side is
// not evidence. A real curb park sits 4-8m off the centerline; Tesla's
// map-matched coordinates routinely report 0.2-2m, at which point "which side of
// the line am I on" is a coin flip presented as a fact. Measured across the park
// log: every reading >= 4m agreed with the heading rule, and the disagreements
// (0.7m Clinton Park, 2.0m Ramona Ave) were exactly where the geometry was wrong.
export const SIDE_CONFIDENT_OFFSET_METERS = 4;

// Decide the side of the street, and say how much to trust the answer.
//
//   offset >= SIDE_CONFIDENT_OFFSET_METERS  -> geometry is real evidence, use it
//   offset <  threshold, heading agrees     -> two signals concur, use it
//   offset <  threshold, heading disagrees  -> geometry is noise: follow the
//                                              heading, but flag it ambiguous so
//                                              the caller can hedge
//   offset <  threshold, no heading         -> nothing to break the tie: keep
//                                              geometry, flag it ambiguous
//
// `sides` is the set of blocksides SF actually recorded for this block. With one
// (or zero) recorded side there is nothing to confuse, so no hedging is needed.
export function resolveSide({ pt, line, offsetMeters, sides, heading }) {
  const available = [...new Set((sides || []).filter(Boolean))];
  if (!available.length) {
    return { side: null, otherSide: null, basis: 'none', confident: true, ambiguous: false, offsetMeters };
  }

  const geomSide = nearestCardinal(sideOfStreet(pt, line), available);
  const headingSide = nearestCardinal(sideFromHeading(heading), available);

  // Only one side on record — the choice is forced, and no offset can change it.
  if (available.length === 1) {
    return {
      side: available[0], otherSide: null, basis: 'only-side',
      confident: true, ambiguous: false, offsetMeters,
    };
  }

  const other = (s) => available.find((a) => a !== s) ?? null;

  if (offsetMeters >= SIDE_CONFIDENT_OFFSET_METERS) {
    return { side: geomSide, otherSide: other(geomSide), basis: 'geometry', confident: true, ambiguous: false, offsetMeters };
  }
  if (headingSide && headingSide === geomSide) {
    return { side: geomSide, otherSide: other(geomSide), basis: 'agree', confident: true, ambiguous: false, offsetMeters };
  }
  if (headingSide) {
    return { side: headingSide, otherSide: other(headingSide), basis: 'heading', confident: false, ambiguous: true, offsetMeters };
  }
  return { side: geomSide, otherSide: other(geomSide), basis: 'geometry-weak', confident: false, ambiguous: true, offsetMeters };
}

// Condense a side's sweeping rows into the shape the alert + map expect.
function summarizeSweeping(sideRows, next) {
  const rec = next?.record || sideRows[0];
  if (!rec) return null;
  return {
    weekday: rec.weekday,
    from: hm(rec.fromhour),
    to: hm(rec.tohour),
    weeksOfMonth: [1, 2, 3, 4, 5].filter((w) => String(rec[`week${w}`]) === '1'),
  };
}

export async function getParkingRules(lat, lng, { heading = null, nowMs = Date.now() } = {}) {
  const pt = { lat, lng };
  // The curb API is additive: if it is down, the sweeping alert still goes out.
  const [{ rows: sweepRows }, { rows: regRows }, curbZones] = await Promise.all([
    fetchSweeping(lat, lng),
    fetchRegulations(lat, lng),
    fetchCurbNear(lat, lng).catch((e) => {
      console.error('fetchCurbNear failed:', e.message);
      return null;
    }),
  ]);

  // --- Street sweeping: nearest block, then the matching side ---------------
  let segment = null;
  let side = null;
  let sweeping = null;
  let next = null;
  let sideInfo = null;
  let alternate = null;
  let centerline = null;
  let corridor = null;
  let sweepRowsForCurb = [];

  if (sweepRows.length) {
    const hit = nearestRow(pt, sweepRows, 'line'); // shared centerline for both sides
    const nearest = hit.row;
    const block = sweepRows.filter(
      (r) => r.corridor === nearest.corridor && r.limits === nearest.limits,
    );

    sideInfo = resolveSide({
      pt,
      line: nearest.line,
      offsetMeters: hit.dist,
      sides: block.map((r) => r.blockside),
      heading,
    });
    side = sideInfo.side;
    centerline = nearest.line;
    corridor = nearest.corridor;

    segment = `${nearest.corridor} between ${(nearest.limits || '').replace(/\s+-\s+/, ' and ')}`;

    const sideRows = side ? block.filter((r) => r.blockside === side) : block;
    sweepRowsForCurb = sideInfo.ambiguous ? block : sideRows;
    next = nextSweeping(sideRows, nowMs);
    sweeping = summarizeSweeping(sideRows, next);

    // When the side is a guess, the other side's schedule is just as live a
    // possibility — carry it so the alert can show both and take the earlier
    // deadline. Costs nothing: these rows are already in hand.
    if (sideInfo.ambiguous && sideInfo.otherSide) {
      const otherRows = block.filter((r) => r.blockside === sideInfo.otherSide);
      const otherNext = nextSweeping(otherRows, nowMs);
      alternate = {
        side: sideInfo.otherSide,
        streetSweeping: summarizeSweeping(otherRows, otherNext),
        nextSweepStart: otherNext ? otherNext.start.toISOString() : null,
        moveCarBy: otherNext ? otherNext.moveCarBy.toISOString() : null,
      };
    }
  }

  // --- Regulations: nearest geometry already gives the side -----------------
  const nearestReg = regRows.length ? nearestRow(pt, regRows, 'shape').row : null;
  const timeLimit = interpret(nearestReg);

  // --- Deadline: fail toward moving the car early ---------------------------
  // If we could not pin the side, the honest deadline is the SOONER of the two
  // sides' sweeps. Being told to move a few days early costs nothing; being told
  // to move 3 days late is the ticket we are trying to avoid.
  let deadlineStart = next ? next.start : null;
  let deadlineMoveBy = next ? next.moveCarBy : null;
  let deadlineSide = side;
  if (alternate?.nextSweepStart) {
    const altStart = new Date(alternate.nextSweepStart);
    if (!deadlineStart || altStart < deadlineStart) {
      deadlineStart = altStart;
      deadlineMoveBy = new Date(alternate.moveCarBy);
      deadlineSide = alternate.side;
    }
  }

  // --- Every other curb rule: meters, limits, tow-away, loading -----------
  // Narrowed to the car's own curb: same street, same side (both when the side
  // is a guess -- the worse of the two wins), +-10m along the street.
  let curb = null;
  if (curbZones?.length) {
    const mine = selectCurbZones(applyCurbOverrides(curbZones), {
      pt,
      street: corridor,
      side: sideInfo?.ambiguous ? null : side,
      centerline,
    });
    curb = evaluateCurb(mine, {
      nowMs,
      permitArea: USER_PERMIT_AREA,
      sweepWindows: sweepWindowsFromRows(sweepRowsForCurb),
    });
  }

  // --- The one deadline that matters: earliest reason to move ---------------
  const candidates = [];
  if (deadlineMoveBy) {
    candidates.push({
      at: deadlineMoveBy, kind: 'sweeping', reason: 'street sweeping',
      eventStart: deadlineStart, leadMin: 0,
    });
  }
  if (curb?.moveBy) {
    const m = curb.moveBy;
    candidates.push({
      at: m.at, kind: /limit$/.test(m.reason) ? 'limit' : 'no-parking', reason: m.reason,
      eventStart: m.start, leadMin: /limit$/.test(m.reason) ? 15 : 0, now: m.now,
    });
  }
  candidates.sort((a, b) => a.at - b.at);
  const deadline = candidates[0] || null;

  // --- Plain-English summary ------------------------------------------------
  const parts = [];
  if (curb?.now?.kind === 'no-parking') {
    parts.push(`No parking here right now (${curb.now.reason}).`);
  } else if (curb?.now?.kind === 'meter') {
    // The whole paid run (rates change at 12 and 3; the meter doesn't stop).
    const run = curb.actions.find((a) => a.type === 'pay' && a.now);
    const until = run ? run.end : curb.now.until;
    const price = run && run.rateMax !== run.rateMin
      ? `${fmtMoney(curb.now.rateCents)}/hr now, ${fmtMoney(run.rateMin)}–${fmtMoney(run.rateMax)}/hr until then`
      : `${fmtMoney(curb.now.rateCents)}/hr`;
    const stay = curb.now.maxStayMin ? `, ${fmtStay(curb.now.maxStayMin)} max` : '';
    parts.push(
      `Metered now until ${fmtTime(until)} (${price}${stay}) — pay at the meter/pay station or by phone.`,
    );
  } else {
    const pay = curb?.actions.find((a) => a.type === 'pay');
    if (pay) {
      parts.push(
        `Meter starts ${fmtLA(pay.start, { weekday: 'long' })} ${fmtTime(pay.start)} ` +
          `(${fmtMoney(pay.rateMin)}${pay.rateMax !== pay.rateMin ? `–${fmtMoney(pay.rateMax)}` : ''}/hr).`,
      );
    }
  }
  // The curb API states time limits per curb, with the permit logic applied;
  // the regs dataset's nearest row can belong to the street around the corner.
  if (timeLimit?.hours && !curb) {
    parts.push(
      timeLimit.appliesToMe
        ? `${timeLimit.hours} hour limit applies to you.`
        : `${timeLimit.hours} hour limit, but your Area ${USER_PERMIT_AREA} permit exempts you.`,
    );
  }
  if (sweeping && next) {
    const sweepDay = fmtLA(next.start, { weekday: 'long' });
    parts.push(`Street sweeping ${sweepDay} ${fmtTime(next.start)}-${fmtTime(next.end)}.`);
  } else if (sweeping) {
    parts.push(`Street sweeping ${sweeping.weekday} ${sweeping.from}-${sweeping.to}.`);
  }
  if (sideInfo?.ambiguous && alternate?.streetSweeping) {
    const a = alternate.streetSweeping;
    parts.push(
      `Side not confirmed (${sideInfo.offsetMeters.toFixed(1)}m from the centerline) — ` +
        `the ${alternate.side} side sweeps ${a.weekday} ${hourLabel(a.from)}-${hourLabel(a.to)}.`,
    );
    if (deadlineSide === alternate.side) parts.push('Using the earlier deadline.');
  }
  // One move-by, whichever rule forces it first (sweeping, meter limit, tow...).
  if (deadline && !deadline.now) {
    const why = deadline.kind === 'sweeping' ? '' : ` (${deadline.reason})`;
    parts.push(`Move your car by ${fmtLA(deadline.at, { weekday: 'long' })} ${fmtTime(deadline.at)}${why}.`);
  }

  return {
    segment,
    side,
    sideConfident: sideInfo ? sideInfo.confident : null,
    sideBasis: sideInfo ? sideInfo.basis : null,
    sideOffsetMeters: sideInfo?.offsetMeters != null ? Number(sideInfo.offsetMeters.toFixed(1)) : null,
    ambiguousSide: sideInfo ? sideInfo.ambiguous : false,
    streetSweeping: sweeping,
    timeLimit: timeLimit
      ? { hours: timeLimit.hours, permitArea: timeLimit.permitArea, appliesToMe: timeLimit.appliesToMe }
      : null,
    nextSweepStart: deadlineStart ? deadlineStart.toISOString() : null,
    moveCarBy: deadlineMoveBy ? deadlineMoveBy.toISOString() : null,
    deadlineSide,
    alternate,
    curb: curb
      ? {
          zones: curb.zones,
          now: curb.now,
          rules: curb.rules.map((r) => r.text),
          actions: curb.actions,
        }
      : null,
    deadline: deadline
      ? {
          at: deadline.at.toISOString(),
          kind: deadline.kind,
          reason: deadline.reason,
          eventStart: deadline.eventStart ? new Date(deadline.eventStart).toISOString() : null,
          leadMin: deadline.leadMin,
          now: Boolean(deadline.now),
        }
      : null,
    plainEnglish: parts.join(' '),
  };
}

function fmtTime(date) {
  return fmtLA(date, { hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(':00', '')
    .replace(' ', '')
    .toLowerCase();
}
