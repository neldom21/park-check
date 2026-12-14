// Pure park-detection decision, separated from I/O so it's unit-testable.
//
// Given the current drive_state reading and the previously stored vehicle_state,
// decide whether this is a NEW park worth acting on. We combine the live shift
// transition with a location threshold to survive Tesla's quirks:
//   - shift_state goes null when the car sleeps, and the car can wake in place
//   - first observation after deploy has no history
//   - the poll runs every few minutes, so a short drive can start AND finish
//     between two ticks — the P -> D -> P edge is often never observed
//
// WHY TWO DISTANCE BANDS. A single 50m "same spot" radius was wrong in a dense
// grid: on 2026-09-04 the car moved 37.4m from Landers St around the corner onto
// 14th St — a different blockface with a different sweeping day (Fri 9-11 vs
// Thu 8-10) — and the alert was suppressed as a sleep-wake duplicate. Note the
// drive was never seen either, but that was NOT the cause: the old code checked
// `!sameSpot` BEFORE it consulted the driving signal, so `drivingBefore` could
// never override the distance guard. Distance alone cannot answer "is this a
// different parking situation" — only the resolved blockface + side can.
//
// So:
//   dist <= JITTER_METERS        -> same space for sure (GPS drift / sleep-wake)
//   dist >  NEW_PARK_METERS      -> different place for sure -> new park
//   in between                   -> AMBIGUOUS: the caller must resolve the
//                                   blockface and compare (needsBlockfaceCheck)
//
// Cases:
//   now P, no anchor, but seen driving        -> new park
//   now P, no anchor, no driving seen         -> seed baseline, do not alert
//   within jitter of the anchor               -> not new (woke from sleep)
//   far from the anchor                       -> new park
//   in the ambiguous band                     -> caller checks the blockface
//   not parked                                -> nothing

import { haversineMeters } from './geo.js';

// Beyond this, a reading is a real move rather than GPS noise. Tesla's reported
// position wanders a few meters while parked; 15m clears that with margin and is
// far below the width of a city block.
export const JITTER_METERS = 15;

// Beyond this, the car is definitely somewhere else and no blockface lookup is
// needed to prove it.
export const NEW_PARK_METERS = 50;

export function classifyPark(
  { shift, lat, lng, prev },
  { thresholdMeters = NEW_PARK_METERS, jitterMeters = JITTER_METERS } = {},
) {
  const prevShift = prev?.last_shift_state ?? null;
  const isParked = shift === 'P';
  const hasLoc = lat != null && lng != null;

  const lastPark =
    prev?.last_park_lat != null && prev?.last_park_lng != null
      ? { lat: prev.last_park_lat, lng: prev.last_park_lng }
      : null;
  const distFromLastPark = hasLoc && lastPark ? haversineMeters({ lat, lng }, lastPark) : null;

  const sameSpot = distFromLastPark != null && distFromLastPark <= jitterMeters;
  const movedFar = distFromLastPark != null && distFromLastPark > thresholdMeters;

  // Only decisive when there is no anchor to measure against (below). Once an
  // anchor exists, distance + blockface settle it and this is diagnostics: at a
  // multi-minute poll interval its ABSENCE proves nothing, because a whole short
  // drive fits between two ticks. Never let it gate a distance decision.
  const drivingBefore = prevShift === 'D' || prevShift === 'R' || prevShift === 'N';

  let newPark = false;
  let seededBaseline = false;
  let needsBlockfaceCheck = false;

  if (isParked && hasLoc) {
    if (distFromLastPark == null) {
      // No anchor to compare against. Having seen the car in gear is the only
      // evidence available that it genuinely just parked; without it this is a
      // cold start, so seed the anchor and stay quiet.
      if (drivingBefore) newPark = true;
      else seededBaseline = true;
    } else if (sameSpot) {
      // Same space. Nothing to say.
    } else if (movedFar) {
      newPark = true;
    } else {
      needsBlockfaceCheck = true; // 15m < dist <= 50m — only the rules can tell
    }
  }

  return {
    newPark,
    seededBaseline,
    needsBlockfaceCheck,
    sameSpot,
    drivingBefore,
    distFromLastPark: distFromLastPark != null ? Math.round(distFromLastPark) : null,
  };
}

// Did the car end up on a different blockface (or a different side of the same
// one) than the anchor? That — not distance — is what changes the parking rules.
// A null baseline means we have never recorded one, so we cannot claim a change:
// seed it and stay quiet rather than fire a bogus alert.
export function blockfaceChanged({ segment, side }, prev) {
  if (!segment) return false;
  if (prev?.last_segment == null) return false;
  return segment !== prev.last_segment || side !== prev.last_side;
}
