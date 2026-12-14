// Geospatial math.
// - haversineMeters: lightweight distance, used by the cron for park dedupe
//   (no heavy turf import on the hot path).
// - turf-based segment + side-of-street matching comes in step 5.

// Great-circle distance between two {lat,lng} points, in meters.
export function haversineMeters(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

import { point as turfPoint, lineString, nearestPointOnLine, bearing, transformTranslate } from '@turf/turf';

const CARDINALS = ['North', 'NorthEast', 'East', 'SouthEast', 'South', 'SouthWest', 'West', 'NorthWest'];

// Compass bearing (0-360, 0=N, 90=E) -> 8-point cardinal matching the dataset's
// `blockside` spelling (e.g. 'SouthEast').
export function bearingToCardinal(deg) {
  const idx = Math.round(((deg % 360) + 360) % 360 / 45) % 8;
  return CARDINALS[idx];
}

// Cardinal name -> compass bearing in degrees (North=0, East=90). null if unknown.
export function cardinalToBearing(name) {
  const i = CARDINALS.indexOf(name);
  return i < 0 ? null : i * 45;
}

// Shift a centerline geometry a few meters toward its curb (the `blockside`
// cardinal direction), so the two sides of a block render as separate lines.
// Returns a GeoJSON LineString geometry (or the input geom if it can't offset).
export function offsetLineByCardinal(geom, blockside, meters) {
  const line = toLine(geom);
  if (!line) return null;
  const deg = cardinalToBearing(blockside);
  if (deg == null || !meters) return line.geometry;
  return transformTranslate(line, meters, deg, { units: 'meters' }).geometry;
}

// Angular distance (deg) between two cardinal names, e.g. 'West' vs 'NorthWest' = 45.
export function cardinalDistance(a, b) {
  const ia = CARDINALS.indexOf(a);
  const ib = CARDINALS.indexOf(b);
  if (ia < 0 || ib < 0) return 180;
  let d = Math.abs(ia - ib) * 45;
  if (d > 180) d = 360 - d;
  return d;
}

// turf LineString from a GeoJSON geometry that is either LineString (sweeping
// `line`) or MultiLineString (regs `shape`). Returns the first part.
function toLine(geom) {
  if (!geom) return null;
  if (geom.type === 'LineString') return lineString(geom.coordinates);
  if (geom.type === 'MultiLineString') return lineString(geom.coordinates[0]);
  return null;
}

// Meters from a point to a candidate's geometry (nearest point on the line).
export function distanceToGeom({ lat, lng }, geom) {
  const line = toLine(geom);
  if (!line) return Infinity;
  const snapped = nearestPointOnLine(line, turfPoint([lng, lat]), { units: 'meters' });
  return snapped.properties.dist;
}

// Which cardinal side of the centerline the point sits on: snap to the nearest
// point on the line, then take the bearing FROM that point TO the parked point.
// That direction IS the curb side, and matches the `blockside` field.
export function sideOfStreet({ lat, lng }, geom) {
  const line = toLine(geom);
  if (!line) return null;
  const p = turfPoint([lng, lat]);
  const snapped = nearestPointOnLine(line, p, { units: 'meters' });
  const b = bearing(snapped, p);
  return bearingToCardinal(b);
}

// Of `rows` (each with a geometry under `geomKey`), the one nearest to the point.
export function nearestRow(pt, rows, geomKey) {
  let best = null;
  for (const r of rows) {
    const dist = distanceToGeom(pt, r[geomKey]);
    if (!best || dist < best.dist) best = { row: r, dist };
  }
  return best;
}

// Which curb you are parked against, inferred from the car's HEADING rather than
// its position: in the US you park on the right-hand side of your direction of
// travel, so the curb lies 90 degrees clockwise of where the car points.
//
// WHY THIS EXISTS. sideOfStreet() decides the side from which side of the
// centerline the GPS point falls on — but Tesla's drive_state coordinates are
// map-matched toward the road graph, so the parked car reports 0.2-2m from the
// centerline where a real curb park is 4-8m. Below a few meters that sign is
// noise, and on 2026-09-15 it flipped: 0.7m north of the Clinton Park centerline
// produced "North side, Mon 9-11" for a car parked on the South side (Thu 8-10),
// a 3-day error in the ticket-earning direction.
//
// Heading does not degrade as the street narrows, which is exactly when the
// geometric margin vanishes. It is not an oracle either — on a one-way street
// you may legally park against the left curb, facing the same way — so it is
// used as a TIEBREAKER for low-offset readings, never as an override of a
// confident geometric fix. See resolveSide() in lib/rules.js.
export function sideFromHeading(heading) {
  if (heading == null || !Number.isFinite(Number(heading))) return null;
  return bearingToCardinal((Number(heading) + 90) % 360);
}

// Snap a computed cardinal to the closest one actually present in the dataset
// (a block's rows carry only the sides SF recorded, e.g. ['South','North']).
// Returns null if there is nothing to choose from.
export function nearestCardinal(target, candidates) {
  if (!target || !candidates?.length) return null;
  return candidates.reduce(
    (best, c) => (cardinalDistance(target, c) < cardinalDistance(target, best) ? c : best),
    candidates[0],
  );
}

// --- Curb-zone selection (SFMTA Digital Curb API) ---------------------------

// "14th St" (Socrata corridor) vs "14TH ST" (curb API street_name).
export function normStreet(s) {
  return String(s || '').toUpperCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
}

// Meters along `geom` to the point's projection onto it.
function alongMeters(pt, line) {
  return nearestPointOnLine(line, turfPoint([pt.lng, pt.lat]), { units: 'meters' }).properties.location;
}

// Of the curb zones near the car, the ones it can plausibly be parked in.
//
// Curb zones are CURB lines (each side of a block is its own zone), so unlike
// the parked point -- which Tesla map-matches onto the centerline -- their side
// of the centerline is real geometry, 5-15m out. So: same street, same side as
// resolveSide() chose (or both when that is ambiguous), and overlapping a window
// of `windowMeters` either way along the street from the car's projection.
// Falls back to plain distance when there is no centerline to measure along.
export function selectCurbZones(zones, { pt, street, side, centerline, windowMeters = 10 }) {
  const want = normStreet(street);
  let onStreet = street ? zones.filter((z) => normStreet(z.street_name) === want) : zones;
  if (!onStreet.length) onStreet = zones;

  const line = toLine(centerline);
  if (!line) {
    return onStreet.filter((z) => distanceToGeom(pt, z.geometry) <= windowMeters + 5);
  }
  const carAt = alongMeters(pt, line);
  return onStreet.filter((z) => {
    const coords = z.geometry?.coordinates;
    if (!coords?.length) return false;
    if (side) {
      const mid = coords[Math.floor(coords.length / 2)];
      const midPt = coords.length === 2
        ? { lng: (coords[0][0] + coords[1][0]) / 2, lat: (coords[0][1] + coords[1][1]) / 2 }
        : { lng: mid[0], lat: mid[1] };
      const zoneSide = sideOfStreet(midPt, centerline);
      if (cardinalDistance(zoneSide, side) > 45) return false;
    }
    const a = alongMeters({ lng: coords[0][0], lat: coords[0][1] }, line);
    const b = alongMeters({ lng: coords.at(-1)[0], lat: coords.at(-1)[1] }, line);
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    return hi >= carAt - windowMeters && lo <= carAt + windowMeters;
  });
}
