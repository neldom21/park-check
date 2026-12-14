# Step 5 — SF data + segment/side matching (merged approach, verified live)

Status: **designed, not built.** This is the agreed plan for the core data module.
All field names and behaviors below were confirmed against the live SODA API on
2026-06-16 around the test point `37.767599, -122.426828` (Dolores St near 14th).

## Datasets (use exactly these ids)

| Purpose | Dataset id | Geometry field | Notes |
|---|---|---|---|
| Street sweeping | `yhqp-riqs` | `line` (LineString) | Authoritative. Do NOT use `n8xs-xfw6` (routes map, under maintenance). |
| Parking regs | **`hi6h-neyh`** | `shape` (MultiLineString) | `qbyz-te2i` is a map VIEW that returns empty `{}` rows — never query it. `hi6h-neyh` is its backing table (7,788 rows). |

### Confirmed field names (API differs from human-readable schema)

Sweeping (`yhqp-riqs`): `cnn`, `corridor` (street name), `limits` (cross streets, e.g. "14th St  -  Hidalgo Ter"), `cnnrightleft` (L/R), `blockside` (CARDINAL: North/South/East/West/NorthEast…), `weekday` ("Wed"), `fromhour`/`tohour` (ints, 24h), `week1`..`week5` (1/0 = which weeks of month), `holidays` (1/0), `blocksweepid`, `line`.

Regs (`hi6h-neyh`): `regulation` (type), `days`, `hours`, `hrs_begin`/`hrs_end`, `hrlimit` (max hours unless RPP), **`rpparea1`** (RPP area, e.g. "S" — NOT `permitarea`), `exceptions` (text, e.g. "Yes. RPP holders are exempt from time limits."), `from_time`/`to_time`, `shape`. **No street-name / cross-street / `name` field** — get the human-readable segment label from the sweeping dataset (`corridor` + `limits`).

## Connection

- Pattern: `https://data.sfgov.org/resource/{id}.json?$where=intersects(<geom>,'POLYGON((...))')&$limit=...`
- Register a free Socrata app token → env `SF_APP_TOKEN`, send as `X-App-Token` header (avoids throttling; the cron polls often).
- **`within_circle` / `within_box` / `within_polygon` are CONTAINMENT tests on a line column — they match only centerlines lying ENTIRELY inside the shape.** A block that merely runs past your point is NOT returned. Use **`intersects(<geom>, '<WKT polygon>')`** (true spatial overlap) with a ~±100m box; widen once on empty. WKT is `lng lat` order.
  - Verified 2026-08-31 at `37.767555,-122.4279`, 5m from the Landers St centerline: `within_circle` r=60 → **0 rows**; r=120 → 28 rows on 14th/Market/Church with **no Landers**; Landers St `14th St - 15th St` (152m long) only appears at r≥200. `intersects` with a ±100m box returns it at 5.1m. This shipped a wrong-day sweeping alert.
  - The old "radius ≥60m, 40m returns zero" note was this bug, not GPS/curb offset: at 40m no whole SF block fits inside the circle.
  - Same trap on the `/map` bbox: `within_box` silently dropped 225 block-sides that crossed the bbox edge.
  - Keep `$limit` generous (500 for a point query): one intersection returned 43 sweeping rows, so a 50-row cap truncates candidates — the same class of bug.
- Data is near-static; query live per park event, no caching needed for v1. bbox filter is a nice-to-have fallback only.

## Geometry reality (drives the side algorithm) — verified

- **Sweeping: both sides share the SAME centerline.** L/R records differ only by `cnn`/`cnnrightleft`/`blockside`. → Nearest-line cannot tell the side; must compute side-of-line geometrically.
- **Regs: each side has its OWN curb-offset geometry.** → Nearest geometry gives the side "for free"; use it as a cross-check on the sweeping side.

## Algorithm (per parked point P)

1. **Sweeping (`yhqp-riqs`):**
   - `intersects(line, '<±100m box>')` (widen once if empty).
   - turf: pick nearest blockface centerline (the street you're on).
   - Side: `turf.nearestPointOnLine` → segment bearing vs. bearing-from-nearest-point-to-P → left/right → convert to 8-point cardinal → **match `blockside`** (tolerance ±45°). Distrust `cnnrightleft` (relative to digitization direction).
   - Read winning side's `weekday`, `fromhour`/`tohour`, `week1..5`, `holidays`.
2. **Regs (`hi6h-neyh`):**
   - `intersects(shape, '<±100m box>')`.
   - turf: pick nearest geometry → side/blockface directly. Read `regulation`, `hrlimit`, `rpparea1`, `exceptions`.
3. The two datasets are NOT joined (regs has no `cnn`); match each independently to P.

## Area S exemption

- Config constant `USER_PERMIT_AREA = "S"` (single source, don't scatter).
- If a regs row has `rpparea1 == "S"` AND an `hrlimit` (cross-check `exceptions` mentions RPP exempt) → that hour limit does NOT bind me → `timeLimit.appliesToMe = false`.
- If `rpparea1` is a different area, or a time limit with no RPP exemption → it DOES bind me → surface prominently.
- Net: the binding constraint is almost always street sweeping.

## Next sweep + reminder (America/Los_Angeles)

From winning sweeping row: `weekday` + `week1..5` + `fromhour`.
1. Soonest future date whose weekday matches AND whose occurrence-in-month (1st/2nd/3rd…) has `weekX == 1`.
2. `nextSweepStart` = that date at `fromhour:00` PT.
3. `moveCarBy` = `nextSweepStart` − 2h.
4. `holidays == 0` → sweeping skipped on official holidays. Known edge case; do NOT block v1 on a full SF holiday calendar.

## Output contract

```js
{
  segment: "Dolores St between 14th St and Hidalgo Ter", // from sweeping corridor+limits
  side: "West",                       // cardinal
  streetSweeping: { weekday: "Wed", from: "07:00", to: "08:00", weeksOfMonth: [1,2,3,4,5] },
  timeLimit: { hours: 2, permitArea: "S", appliesToMe: false },
  nextSweepStart: "<ISO, America/Los_Angeles>",
  moveCarBy: "<nextSweepStart minus 2h, ISO>",
  plainEnglish: "2 hour limit, but your Area S permit exempts you. Street sweeping Wednesday 7-8am. Move your car by 5am Wednesday."
}
```
`plainEnglish` optionally via Claude API (`ANTHROPIC_API_KEY`).

## Module split

`lib/sf-data.js` (SODA queries) · `lib/geo.js` (turf side-of-street) · `lib/schedule.js` (next-sweep) · `lib/regulations.js` (Area S interpretation + optional Claude) → assembled into the output object above.

## Acceptance gate (must reproduce before wiring into notifications)

Test point `37.767599, -122.426828` →
- segment Dolores St, 14th St – Hidalgo Ter
- side **West** (the R record)
- sweeping **Wed 07:00–08:00**
- `hrlimit 2`, `rpparea1 "S"`, `appliesToMe = false`
- `nextSweepStart` = upcoming valid Wed 07:00 PT, `moveCarBy` = 05:00 PT

## Disclaimer

SF says regs are not comprehensively vetted. Output is a helpful reminder, not legal truth — the posted signs are the legal authority.
