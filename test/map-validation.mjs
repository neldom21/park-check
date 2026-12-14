// Live validation for the /map coloring. Hits the real yhqp-riqs API, builds the
// same block-side GeoJSON the endpoint serves, and colors it with the SAME
// nextSweeping the alert path uses — at pinned "now" instants (America/LA) so the
// three make-or-break cases are reproducible. Run: node --env-file=.env test/map-validation.mjs
import assert from 'node:assert/strict';
import { fetchSweepingBbox } from '../lib/sf-data.js';
import { buildBlockSideFeatures } from '../lib/map-build.js';
import { BBOX } from '../lib/map-config.js';
import { laWallToInstant, fmtLA } from '../lib/schedule.js';
import { bucketFor, moveInfo } from '../lib/map-color.js';
import { sweepPlainEnglish } from '../lib/sweep-format.js';

const weeks = (s) => [1, 2, 3, 4, 5].filter((w) => String(s[`week${w}`]) === '1');
const at = (y, mon, d, h) => laWallToInstant(y, mon, d, h); // LA wall clock -> instant (ms)
const label = (ms) => `${fmtLA(new Date(ms), { weekday: 'short', month: 'short', day: 'numeric' })} ${fmtLA(new Date(ms), { hour: 'numeric', hour12: true })}`;

const rows = await fetchSweepingBbox(BBOX);
const features = buildBlockSideFeatures(rows);
console.log(`Fetched ${rows.length} sweeping rows → ${features.length} block-side features\n`);

// --- Pick the real blocks we validate against ------------------------------
// The Dolores & 14th block that sweeps Wed 7–8am (the known test case).
const doloresWed = features.find(
  (f) => /Dolores/i.test(f.properties.corridor) && /14th/.test(f.properties.limits) &&
    f.properties.sweeps.some((s) => s.weekday === 'Wed' && Number(s.fromhour) === 7),
);
assert.ok(doloresWed, 'found Dolores Wed 7–8am block');
const doloresWedSweep = doloresWed.properties.sweeps.find((s) => s.weekday === 'Wed');

// A block whose ONLY sweep is a partial-week Wednesday (for the week-of-month
// green case). Requiring a single sweep row means an "off" Wed week genuinely
// leaves nothing soon — so the block really is green, not rescued by another day.
const partialWed = features.find(
  (f) =>
    f.properties.sweeps.length === 1 &&
    f.properties.sweeps[0].weekday === 'Wed' &&
    weeks(f.properties.sweeps[0]).length > 0 &&
    weeks(f.properties.sweeps[0]).length < 5,
);
assert.ok(partialWed, 'found a single-sweep partial-week Wed block');
const partialSweep = partialWed.properties.sweeps[0];

// A block whose ONLY sweep day is Saturday (so its next sweep from a Tue night is
// genuinely Saturday, not some other day it also happens to sweep).
const satBlock = features.find(
  (f) => f.properties.sweeps.length && f.properties.sweeps.every((s) => s.weekday === 'Sat'),
);
assert.ok(satBlock, 'found a Saturday-only block');

// ===========================================================================
// CASE 1 — Dolores & 14th, Wed 7–8am block. Time-relative coloring.
// ===========================================================================
console.log('CASE 1  Dolores & 14th — Wed 7–8am block (sweeps weeks ' + weeks(doloresWedSweep).join('&') + ')');
console.log('  ' + sweepPlainEnglish(doloresWed.properties, moveInfo(doloresWed.properties.sweeps, at(2026, 8, 4, 14))));

const tueAfternoon = at(2026, 8, 4, 14); // Tue
const tueNight = at(2026, 8, 4, 22);     // Tue
const b1a = bucketFor(doloresWed.properties.sweeps, tueAfternoon);
const b1b = bucketFor(doloresWed.properties.sweeps, tueNight);
console.log(`  now=${label(tueAfternoon)} → ${b1a.toUpperCase()}`);
console.log(`  now=${label(tueNight)} → ${b1b.toUpperCase()}`);
assert.equal(b1a, 'yellow', 'Tue afternoon (>12h to 5am move) → yellow');
assert.equal(b1b, 'red', 'Tue night (<12h to 5am move) → red');
console.log('  ✅ yellow in the afternoon, red at night (as agreed)\n');

// ===========================================================================
// CASE 2 — week-of-month flags. A partial-week Wed block flips green↔red by week.
// ===========================================================================
console.log(`CASE 2  ${partialWed.properties.corridor} · ${partialWed.properties.limits} · ${partialWed.properties.blockside}`);
console.log(`  Sweeps Wed ${partialSweep.fromhour}–${partialSweep.tohour}, weeks ${weeks(partialSweep).join('&')} only`);
// Each Tuesday of Aug 2026 at 10pm, look at the following Wednesday.
const augTuesdays = [
  [2026, 8, 4], [2026, 8, 11], [2026, 8, 18], [2026, 8, 25],
];
let sawGreen = false, sawRed = false;
for (const [y, m, d] of augTuesdays) {
  const now = at(y, m, d, 22);
  const bucket = bucketFor(partialWed.properties.sweeps, now);
  const nextWedWeek = Math.ceil((d + 1) / 7); // the following day is that Wed
  const flagOn = weeks(partialSweep).includes(nextWedWeek);
  console.log(`  Tue ${label(now)} (next Wed = week ${nextWedWeek}, flag ${flagOn ? 'ON' : 'off'}) → ${bucket.toUpperCase()}`);
  if (!flagOn) { assert.equal(bucket, 'green', 'off week → green'); sawGreen = true; }
  if (flagOn) { assert.equal(bucket, 'red', 'on week → red'); sawRed = true; }
}
assert.ok(sawGreen && sawRed, 'block flips green (off week) and red (on week)');
// And confirm the Dolores every-week block never gets an off-week pass.
const doloresAllWeeks = augTuesdays.every(([y, m, d]) => bucketFor(doloresWed.properties.sweeps, at(y, m, d, 22)) === 'red');
assert.ok(doloresAllWeeks, 'Dolores Wed block is red every Tue night (sweeps every week)');
console.log('  ✅ same block, same weekday: GREEN on off-weeks, RED on on-weeks');
console.log('  ✅ Dolores Wed block (every week) is red every Tuesday night — no false green\n');

// ===========================================================================
// CASE 3 — a Wed block vs a Sat block at the SAME instant read differently.
// ===========================================================================
const now3 = tueNight; // Tue 10pm
const wedBucket = bucketFor(doloresWed.properties.sweeps, now3);
const satSweep = satBlock.properties.sweeps.find((s) => s.weekday === 'Sat');
const satBucket = bucketFor(satBlock.properties.sweeps, now3);
console.log('CASE 3  Same instant, different day → different color');
console.log(`  now=${label(now3)}`);
console.log(`  Wed 7–8am block  → ${wedBucket.toUpperCase()}   (next move ${label(moveInfo(doloresWed.properties.sweeps, now3).moveCarBy.getTime())})`);
console.log(`  ${satBlock.properties.corridor} Sat ${satSweep.fromhour}–${satSweep.tohour}am → ${satBucket.toUpperCase()}   (next move ${label(moveInfo(satBlock.properties.sweeps, now3).moveCarBy.getTime())})`);
assert.notEqual(wedBucket, satBucket, 'Wed and Sat blocks differ on a Tue night');
console.log('  ✅ Wednesday block and Saturday block are clearly distinguishable\n');

// ===========================================================================
// CASE 4 — REGRESSION: both sides of a block are separate features.
// `cnn` is the centerline id and BOTH sides share it, so grouping on cnn alone
// collapsed each block into one line that was labeled with one side but carried
// both sides' sweep days merged. Guard the invariant globally, then pin the
// concrete block that exposed it.
// ===========================================================================
console.log('CASE 4  Both sides of each block render separately');

// Global: one feature per (cnn, blockside) present in the raw rows — no more, no fewer.
const sidesInRows = new Map(); // "cnn|side" -> sorted "Day Hour" list
for (const r of rows) {
  if (!r.line) continue;
  const k = `${r.cnn}|${r.blockside || 'unknown'}`;
  if (!sidesInRows.has(k)) sidesInRows.set(k, []);
  sidesInRows.get(k).push(`${r.weekday} ${r.fromhour}`);
}
assert.equal(features.length, sidesInRows.size,
  `expected one feature per block-side (${sidesInRows.size}), got ${features.length}`);

// And no feature may carry a sweep belonging to the other side of its block.
let leaked = 0;
for (const f of features) {
  const got = f.properties.sweeps.map((sw) => `${sw.weekday} ${sw.fromhour}`).sort().join(',');
  const want = (sidesInRows.get(f.id) || []).sort().join(',');
  if (got !== want) leaked++;
}
assert.equal(leaked, 0, `${leaked} features carry sweeps from the wrong side`);
const twoSided = [...features.reduce((m, f) => m.set(f.properties.cnn, (m.get(f.properties.cnn) || 0) + 1), new Map()).values()].filter((n) => n > 1).length;
console.log(`  ${features.length} features for ${sidesInRows.size} block-sides · ${twoSided} blocks draw 2+ sides · 0 cross-side leaks`);

// Pinned case: Ramona Ave 14th→15th sweeps East on Fri and West on Wed. Before
// the fix this rendered as a single "East side, Wednesday" line — a schedule
// neither side actually has.
const ramona = features.filter((f) => /^Ramona Ave$/i.test(f.properties.corridor || '') && /14th/.test(f.properties.limits || '') && /15th/.test(f.properties.limits || ''));
assert.equal(ramona.length, 2, 'Ramona Ave 14th→15th renders as 2 sides');
const ramonaDays = Object.fromEntries(ramona.map((f) => [f.properties.blockside, f.properties.sweeps.map((sw) => sw.weekday).sort().join(',')]));
for (const f of ramona) console.log(`  ${f.properties.corridor} · ${f.properties.blockside} side → ${f.properties.sweeps.map((sw) => `${sw.weekday} ${sw.fromhour}-${sw.tohour}`).join(', ')}`);
assert.equal(ramonaDays.East, 'Fri', 'Ramona east side sweeps Friday');
assert.equal(ramonaDays.West, 'Wed', 'Ramona west side sweeps Wednesday');
assert.notEqual(ramonaDays.East, ramonaDays.West, 'the two sides must not share a merged schedule');
console.log('  ✅ each side is its own feature, carrying only its own sweep days\n');

console.log('✅ ALL MAP VALIDATION CASES PASSED');
