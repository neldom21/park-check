// Tunable constants for the /map "where should I park tonight" view.
// ISOMORPHIC: imported by the server endpoint (api/map/geojson.js) AND shipped
// verbatim to the browser (import '/lib/map-config.js'). Keep it dependency-free.
//
// Coloring is by HOURS-FROM-NOW until you'd be forced to move the car (the next
// sweep start minus MOVE_BUFFER_HOURS), NOT by day of week. See lib/schedule.js.

// --- Color thresholds (hours until forced move) --------------------------
// Forced-move time = nextSweepStart − MOVE_BUFFER_HOURS (from lib/schedule.js).
export const RED_HOURS = 12; // must move within this many hours → avoid
export const YELLOW_HOURS = 48; // 12–48h out → acceptable if nothing better
// > YELLOW_HOURS → green. No sweep data / no upcoming sweep → gray.

// --- "Back by" (trip) mode -------------------------------------------------
// When the user sets a return time, coloring switches from hours-from-now to
// "does the forced move fall before I'm back?": before → red, after → green.
// A forced move within this many hours AFTER the return is yellow: safe while
// you're away, but you'll have to move it soon after you land.
export const BACK_BY_TIGHT_HOURS = 12;

export const COLORS = {
  red: '#e5484d',
  yellow: '#f5a623',
  green: '#30a46c',
  gray: '#9aa0a6',
};

// --- Rendering -----------------------------------------------------------
// Perpendicular offset of each block-side line from the shared centerline, in
// the blockside cardinal direction. BOTH sides of a block are drawn, so the gap
// between them is 2x this. At 5m the 10m gap was ~2.6px at zoom 15 — thinner
// than the lines themselves, so the two sides overlapped into one stripe. 8m
// puts them ~16m apart (~4px at z15, ~17px at z17) and is close to a real curb
// offset on a wide SF street.
export const OFFSET_METERS = 8;

export const LINE_WEIGHT = 4; // px — slimmer so the paired sides stay distinct

// Bumped whenever the SHAPE or CORRECTNESS of the served GeoJSON changes (not
// when SF edits a schedule — that flows through normally). The client appends it
// to the fetch URL, which makes the new build a different cache key in BOTH the
// service worker cache and the Vercel CDN, so a code fix reaches phones instead
// of sitting behind a week-old `s-maxage` entry.
//
// BUMPING THIS ALONE IS NOT ENOUGH: this file is itself precached cache-first by
// the service worker, so a phone keeps the OLD DATA_VERSION until sw.js's CACHE
// name changes too. Always bump CACHE in sw.js in the same commit.
//   v2 — one feature per block side (was: both sides collapsed onto one line)
//   v3 — SODA query uses intersects(), not within_box(): within_box matched only
//        centerlines lying ENTIRELY inside the bbox, so every blockface crossing
//        the bbox edge was missing (+225 block-sides restored)
export const DATA_VERSION = 3;

// Coordinate decimals kept in the served GeoJSON. 6 ≈ 11cm, far finer than the
// curb offset. Drawing both sides doubles the feature count, so this keeps the
// payload in check. null = don't round.
export const COORD_DECIMALS = 6;

// How often the open page recomputes colors against the current time.
export const RECOLOR_MS = 5 * 60 * 1000; // 5 min

// --- Coverage area -------------------------------------------------------
// Bounding box to fetch + cache sweeping rows for. Roughly the Mission and
// nearby. Widen to cover more.
export const BBOX = {
  west: -122.435,
  south: 37.74,
  east: -122.4,
  north: 37.776,
};

// Map initial view (center + zoom).
export const HOME = { lat: 37.7596, lng: -122.4269, zoom: 15 }; // Dolores Park
