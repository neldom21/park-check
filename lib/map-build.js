// Turn raw street-sweeping rows (yhqp-riqs) into the block-side GeoJSON the /map
// client renders. Server-side (uses turf via lib/geo). Kept separate from the
// HTTP handler so the validation script can exercise the exact same build.

import { offsetLineByCardinal } from './geo.js';
import { OFFSET_METERS, COORD_DECIMALS } from './map-config.js';

// Fields the client needs per sweep row (feeds lib/schedule.js nextSweeping()).
function sweepRow(r) {
  return {
    weekday: r.weekday,
    fromhour: r.fromhour,
    tohour: r.tohour,
    week1: r.week1, week2: r.week2, week3: r.week3, week4: r.week4, week5: r.week5,
    holidays: r.holidays,
  };
}

// Socrata returns full float precision; 6 decimals is ~11cm, far finer than the
// curb offset we draw. Rounding roughly halves the payload the phone downloads.
function roundGeometry(geometry, decimals = COORD_DECIMALS) {
  if (!geometry || decimals == null) return geometry;
  const p = 10 ** decimals;
  const round = (c) => (Array.isArray(c[0]) ? c.map(round) : c.map((n) => Math.round(n * p) / p));
  return { ...geometry, coordinates: round(geometry.coordinates) };
}

// Group rows into one feature per BLOCK SIDE, then offset each side's centerline
// toward its own curb.
//
// `cnn` identifies the CENTERLINE SEGMENT, and both sides of a block share it —
// so cnn alone is NOT a side key. `blockside` (North/South/East/West plus the
// four diagonals) is what separates them. Keying on cnn alone collapsed the two
// sides into one feature that was drawn once, labeled with whichever side sorted
// first, and carried BOTH sides' sweep days merged together. Real example:
// Ramona Ave 14th→15th (cnn 10898000) sweeps East on Fri and West on Wed, and
// rendered as a single "East side, Wednesday" line — a schedule neither side has.
//
// A side may still legitimately sweep on more than one day; those rows share a
// key and stack up in `sweeps`.
export function buildBlockSideFeatures(rows, offsetMeters = OFFSET_METERS) {
  const groups = new Map();
  for (const r of rows) {
    if (!r.line) continue; // no geometry → can't draw
    // Rows with no blockside get their own bucket per cnn; they can't be offset,
    // so they draw as a plain centerline (41 such blocks in the current bbox, all
    // of which are entirely side-less, so nothing overlaps them).
    const side = r.blockside || 'unknown';
    const key = r.cnn ? `${r.cnn}|${side}` : `${r.corridor}|${r.limits}|${side}`;
    let g = groups.get(key);
    if (!g) {
      g = { first: r, sweeps: [] };
      groups.set(key, g);
    }
    g.sweeps.push(sweepRow(r));
  }

  const features = [];
  for (const [key, g] of groups) {
    const r = g.first;
    const geometry = offsetLineByCardinal(r.line, r.blockside, offsetMeters);
    if (!geometry) continue;
    features.push({
      type: 'Feature',
      id: key,
      geometry: roundGeometry(geometry),
      properties: {
        cnn: r.cnn ?? null,
        corridor: r.corridor ?? null,
        limits: r.limits ?? null,
        blockside: r.blockside ?? null,
        sweeps: g.sweeps,
      },
    });
  }
  return features;
}
