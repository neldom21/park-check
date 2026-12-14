// SF open-data (Socrata / SODA) queries on data.sf.gov (data.sfgov.org now 301-redirects here).
//   Street sweeping: yhqp-riqs (geom `line`)
//   Parking regs:    hi6h-neyh (geom `shape`) -- NOT qbyz-te2i (empty map view)
// Field names verified live 2026-06-16. See docs/step5-sf-data-approach.md.

const BASE = 'https://data.sf.gov/resource';

// WHY intersects() AND NOT within_circle()/within_box()/within_polygon():
// on a LINE column those three match only lines lying ENTIRELY inside the shape.
// A centerline that runs right past the point but extends beyond it is NOT
// returned, so the true blockface silently drops out of the candidate list and
// nearestRow() snaps to a shorter street around the corner.
//
// Verified live 2026-08-31 at 37.767555,-122.4279 (mid-block on Landers St,
// 5m from its centerline): within_circle r=60 -> 0 rows; r=120 -> 28 rows, all
// on 14th/Market/Church, no Landers; Landers St "14th St - 15th St" (152m long)
// only appears at r>=200. That mis-snap sent a Thu 8-10 sweeping alert for
// "14th St between Landers St and Market St" instead of Landers' Fri 9-11.
// intersects() is a true spatial-overlap test and returns it at 5.1m.
//
// Half-width of the query box around the parked point, in degrees (~100m). Big
// enough to cover GPS error + curb offset, small enough to keep the row count
// well under ROW_LIMIT.
const HALF_DEG = 0.0009;

// Rows per request. The candidate set is one intersection's worth of blockfaces
// x one row per sweeping day, which ran to 43 at the Landers/14th corner -- a
// 50-row limit would have started truncating candidates, which is the same class
// of bug as the containment predicate above. Keep plenty of headroom.
const ROW_LIMIT = 500;

// WKT polygon literal for an axis-aligned box. WKT is "lng lat" order.
function boxPolygon({ west, south, east, north }) {
  return `POLYGON((${west} ${south},${east} ${south},${east} ${north},${west} ${north},${west} ${south}))`;
}

function boxAround(lat, lng, half = HALF_DEG) {
  return { west: lng - half, south: lat - half, east: lng + half, north: lat + half };
}

async function soda(datasetId, where, limit = ROW_LIMIT, offset = 0, order = null) {
  const off = offset ? `&$offset=${offset}` : '';
  // A stable $order is REQUIRED whenever we paginate: without it Socrata may skip
  // or duplicate rows across offset pages, silently changing map coverage.
  const ord = order ? `&$order=${encodeURIComponent(order)}` : '';
  const url = `${BASE}/${datasetId}.json?$where=${encodeURIComponent(where)}&$limit=${limit}${off}${ord}`;
  const headers = {};
  if (process.env.SF_APP_TOKEN) headers['X-App-Token'] = process.env.SF_APP_TOKEN;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`SODA ${datasetId} failed (${res.status}): ${await res.text()}`);
  return res.json();
}

// Every row whose geometry overlaps a box around the point. Widens once: with
// intersects() an empty first result means there is genuinely nothing nearby
// (not a containment artifact), but a wider box still helps for a car parked on
// a long block with no cross street inside the default box.
async function nearPoint(datasetId, geomCol, lat, lng) {
  for (const half of [HALF_DEG, HALF_DEG * 2]) {
    const box = boxAround(lat, lng, half);
    const rows = await soda(datasetId, `intersects(${geomCol}, '${boxPolygon(box)}')`);
    if (rows.length) return { rows, halfDeg: half };
  }
  return { rows: [], halfDeg: HALF_DEG * 2 };
}

export function fetchSweeping(lat, lng) {
  return nearPoint('yhqp-riqs', 'line', lat, lng);
}

// All street-sweeping rows whose centerline overlaps a bounding box, for the
// /map cache. Paginates so a wide box isn't silently truncated. `bbox` =
// { west, south, east, north } (lng/lat degrees). Uses intersects() rather than
// within_box() for the reason above -- within_box dropped every blockface that
// crossed the bbox edge, thinning the map along its own borders.
export async function fetchSweepingBbox(bbox, { pageSize = 50000, maxRows = 200000 } = {}) {
  const where = `intersects(line, '${boxPolygon(bbox)}')`;
  // Order by the unique internal row id so offset pagination is deterministic.
  const rows = [];
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const page = await soda('yhqp-riqs', where, pageSize, offset, ':id');
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

export function fetchRegulations(lat, lng) {
  return nearPoint('hi6h-neyh', 'shape', lat, lng);
}
