# CLAUDE.md — SF Parking Alert

Context for Claude Code sessions. Public copy: deployment IDs are replaced with placeholders. **Never put secret values in this file** (it is committed to git). Secrets are referenced by env var name only.

## What the app does

Personal, single-user app to stop getting SF street-parking tickets. Flow:

1. Detect when the owner's Tesla parks (`shift_state` → `P`) and grab its GPS location.
2. Cross-check that location against SF's public parking regulations + street sweeping schedule.
3. Determine the rules for that exact street segment **and side of the street**.
4. When the driver gets out, send a Telegram notification with the restrictions and a reminder to move the car **at least 2 hours before** the next street sweeping on that block.

Framing: SF's data is **not** legal ground truth (the posted signs are). Output is a helpful reminder, not a guarantee.

## Owner / test case

- Tesla, **SF Area S residential parking permit**.
- Known test case: parked at Dolores St & 14th St (`37.767599, -122.426828`), **right side** of the street.
  - Expected: 2-hour limit *except* Area S permit holders; street sweeping **Wednesdays 7am–8am**.
  - The Area S permit exempts the owner from the 2-hour limit, so **street sweeping time is the thing that actually matters**.

Eventually share with partner (the other driver of this car). No multi-user auth needed yet.

## Stack (chosen)

- **Hosting/cron:** Vercel (Hobby plan). GitHub repo connected, auto-deploy on push to `main`.
- **Architecture:** Plain Vercel serverless functions in `/api` (see recommendation in session — not Next.js, not express).
- **DB:** Supabase — project ref `<project-ref>` (`https://<project-ref>.supabase.co`). Schema in `db/schema.sql` (tables: `tesla_tokens`, `vehicle_state`, `parking_events`). Server uses `SUPABASE_SERVICE_ROLE_KEY` (bypasses RLS; RLS enabled, no policies, so anon is locked out).
- **Car location:** Tesla Fleet API.
- **SF data:** Socrata API on `data.sfgov.org`.
- **Geospatial math:** turf.js (side-of-street detection).
- **Notifications:** Telegram bot (v1).
- **Reminder:** Google Calendar deep link inside the Telegram message.
- **Optional:** Claude API to turn raw SF regulation text into plain English.

## Tesla Fleet API — DONE and working

- App on developer.tesla.com. **Client ID:** `<TESLA_CLIENT_ID>` (public OAuth identifier, not a secret).
- Scopes requested at authorize time: `openid`, `offline_access` (required for a refresh token), `vehicle_device_data`, `vehicle_location`.
- Grant types: `authorization_code` and `client_credentials`.
- EC key pair (prime256v1) generated. Public key served at:
  `https://your-app.vercel.app/.well-known/appspecific/com.tesla.3p.public-key.pem`
  (content-type set via `vercel.json`).
- **Partner account registered** (`POST /api/1/partner_accounts`): domain `your-app.vercel.app`, account_id `<account-id>`.
- **User OAuth flow DONE** (`api/auth/login.js` + `api/auth/callback.js`, helpers in `lib/tesla.js`):
  - Authorize: `https://auth.tesla.com/oauth2/v3/authorize` · Token: `https://auth.tesla.com/oauth2/v3/token`
  - Audience (NA Fleet API base): `https://fleet-api.prd.na.vn.cloud.tesla.com`
  - Refresh token is persisted to `tesla_tokens` (account=`owner`) in Supabase.
  - Tesla registration fields: the OAuth `redirect_uri` must be in **Allowed Redirect URI(s)** (NOT "Allowed Returned URL(s)"). Both `https://your-app.vercel.app/api/auth/callback` and `<TESLA_REDIRECT_URI>` are registered. Config changes take ~10 min to propagate across Tesla's auth nodes.

## Vercel

- Production URL: `https://your-app.vercel.app`.
- **Auto-deploys on push to `main`.** Steps 1-6 + `/map` are LIVE in production.
- **Cron:** Vercel Hobby crons only run once/day, so polling is driven by an EXTERNAL pinger: **cron-job.org** hits `https://your-app.vercel.app/api/cron/poll` with header `Authorization: Bearer $CRON_SECRET`. (Do NOT add a sub-daily cron to `vercel.json` — Hobby rejects the deploy.) Target interval **~5 min**; it was found running at 10 min on 2026-09-04. The interval is a comfort knob, not a correctness one — detection no longer depends on catching the `P -> D -> P` edge (see park detection below), so shorter only means alerts land sooner, at the cost of keeping the car awake.
- **`drive_state` coordinates are map-matched.** Tesla snaps the reported lat/lng toward the road graph (`native_location_supported: 1`), so the curb offset that side-of-street detection depends on is largely erased — measured 0.2-2.0m across the park log where a true curb park is 4-8m. Use `heading` for side-of-street on narrow streets; it does not degrade as the street narrows.
- Vampire-drain note: frequent `vehicle_data` polls can keep the car awake; reading a sleeping car returns 408 and is skipped. Tune interval / add adaptive backoff if battery drain shows up.
- Env vars set in Vercel (Production + Preview, marked Sensitive): see the env var table below — all non-optional ones are set.
  - `TESLA_REDIRECT_URI` (Vercel) = `https://your-app.vercel.app/api/auth/callback`.

## Local

- `.env` exists locally (gitignored) with `TESLA_CLIENT_ID`, `TESLA_CLIENT_SECRET`,
  `TESLA_REDIRECT_URI=<TESLA_REDIRECT_URI>`.
- `.gitignore` excludes `.env` and `private-key.pem`.

## Env vars (names only — values live in Vercel / local `.env`)

| Name | Purpose | Status |
|------|---------|--------|
| `TESLA_CLIENT_ID` | Tesla Fleet OAuth client id | set |
| `TESLA_CLIENT_SECRET` | Tesla Fleet OAuth client secret | set |
| `TESLA_REDIRECT_URI` | OAuth callback URL (differs local vs prod) | set |
| `TESLA_PRIVATE_KEY` | EC private key (prime256v1); registration/signing only, not read by app code | set in Vercel |
| `TESLA_VIN` | Optional — pins which vehicle to poll if the account has more than one | optional |
| `SUPABASE_URL` | Supabase project URL | set |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key, server-side only | set |
| `TELEGRAM_BOT_TOKEN` | Telegram bot token from BotFather | set |
| `TELEGRAM_CHAT_ID` | Fallback Telegram chat id (normal fan-out reads the `recipients` table) | set |
| `CRON_SECRET` | Shared secret authorizing calls to `/api/cron/poll` | set |
| `SF_APP_TOKEN` | Socrata app token, sent as `X-App-Token` | set |
| `USER_PERMIT_AREA` | Residential permit area; defaults to `'S'` in `lib/regulations.js` | optional |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Web Push keys for iPhone pop-ups (`lib/push.js`); public one is served by `/api/push/key` | set in Vercel (Production only) |
| `VAPID_SUBJECT` | Web Push contact URL (`https://your-app.vercel.app`) | set in Vercel (Production only) |
| `PUSH_ENROLL_CODE` | Code a phone must enter to enroll for pop-ups (else anyone could receive the car's location) | set in Vercel (Production only) |
| `ICLOUD_USERNAME` / `ICLOUD_APP_PASSWORD` | Apple ID + **app-specific** password for writing to the iCloud "Parking" calendar over CalDAV (`lib/icloud-calendar.js`) | set in Vercel (Production only) + local `.env` |
| `ICLOUD_CALENDAR` | Optional — calendar display name, default `Parking` | optional |
| `ANTHROPIC_API_KEY` | Optional — plain-English regulation text | not used yet |

## SF open datasets (field names verified live 2026-06-16)

- **Street Sweeping:** `yhqp-riqs` (geom `line`). Authoritative. Not `n8xs-xfw6` (under maintenance).
- **Parking Regs:** use **`hi6h-neyh`** (geom `shape`), NOT `qbyz-te2i` — the latter is a map view returning empty `{}` rows. Permit area field is `rpparea1` (not `permitarea`); exemption text in `exceptions`; regs has no street-name field (label comes from sweeping `corridor`+`limits`).
- **Use `intersects(<geom>, 'POLYGON(...)')`, NOT `within_circle` / `within_box` / `within_polygon`.** On a *line* column those three match only lines lying ENTIRELY inside the shape, so the blockface you're parked on drops out of the candidate list whenever it extends past the shape and the code snaps to a shorter street around the corner. (This — not GPS error — is why an earlier note claimed "radius ≥60m; 40m returns nothing": at 40m no whole block fits. Caused a real mis-alert on 2026-08-31: Landers St mid-block reported as 14th St around the corner, wrong sweeping day.)
- **Both sides of a block share ONE centerline geometry** (same `cnn`), with one row per `blockside`. So the side of the street is never read from the data — it is inferred from the parked position/heading, which is why `resolveSide` exists.
- Socrata app token → env `SF_APP_TOKEN`, sent as `X-App-Token`. Base domain is now **`data.sf.gov`** (`data.sfgov.org` 301-redirects there since ~Dec 2026).
- **Parking meter inventory:** `8vzz-qzz9` (geom `shape`) — meter posts + pay stations (`meter_type` SS/MS). Not used by the app; handy to cross-check a meter question.
- **Full merged design for the data module is in `docs/step5-sf-data-approach.md`** (geometry reality, side-detection algorithm, output contract, acceptance gate).

## SFMTA Digital Curb API (all restrictions — meters, limits, tow-away, loading)

- `https://services.sfmta.com/streets/curbs` — CDS 1.1, public, no key. Docs: https://www.sfmta.com/digital-curb-api-documentation. Client: `lib/curb-api.js`; interpretation: `lib/curb-rules.js`.
- **Zones are CURB lines** (one per side, split into 1-50m stretches), not centerlines, so their side of the street is real geometry. `selectCurbZones` (geo.js) keeps same street + the side `resolveSide` chose (both sides when ambiguous → worst-of) + ±10m along the street.
- Verified live 2026-12-14, contradicting the docs: `/zones` **is paginated** (`links.next` cursor, 500/page) — follow it; one policy id cited by ~every zone **404s** — skip missing; `/policies` with no ids returns **empty**; `location_references[].side` always null; **no week-of-month** (alternating-week sweeping arrives as "every <day>") — so sweeping stays on `yhqp-riqs` and curb no-parking spans that duplicate a Socrata sweep window are dropped.
- Area S: `user_classes: ['residential permit s']`. The permit exempts plain time limits for the whole zone (SF's data drops the permit rule on single days, e.g. Landers Wed) but **never meters**.
- Data quality is uneven (e.g. meter hours with gaps: 14th St Thu 9-12). **Owner-verified corrections live in `lib/curb-overrides.js`** (street + tight bbox around ONE curb + spans to drop, with who/when verified), applied in `getParkingRules` before zone selection. First entry: Dolores W curb 14th→Hidalgo — SF attached the median's Sunday rules and a non-existent Thu 7-8 ban to it (verified against signs 2026-12-14; the median's Sunday rules are real and must stay). Fix bad data there, not in `curb-rules.js`. Output stays "reminder, not a guarantee".
- Origin: two real meter tickets (Thu 2026-12-10 2:15pm, Fri 2026-12-11 11:17am) at 14th St south curb, Dolores→Landers — `test/acceptance-14th-meter.mjs`.

## Constraints

- Never hardcode secrets — read from env / `.env`.
- Keep it simple: single user (owner), then owner + partner. No general multi-user auth yet.
- SF DB is not legal ground truth — frame output as a reminder, not a guarantee.
- Always handle the **Area S permit exemption** when interpreting regulation text.

## Current repo state (updated 2026-12-14)

Node ESM (`"type": "module"`), Node >= 18. Deps: `@supabase/supabase-js`, `@turf/turf`, `web-push`, `tsdav`. `npm test` runs `node --test test/*.test.mjs`.

**Endpoints (`/api`, plain Vercel serverless):**
- `api/auth/login.js` / `api/auth/callback.js` — Tesla OAuth; persists refresh token.
- `api/cron/poll.js` — the main loop. Called by cron-job.org every 2-3 min; detects park, resolves rules, sends alerts.
- `api/map/geojson.js` — colored street segments for the `/map` view.

**Library (`/lib`):**
- `tesla.js` — Fleet API auth + `vehicle_data`.
- `supabase.js` — token/state/event/recipient persistence.
- `park.js` — park detection. TWO distance bands against the last-park anchor: `<= JITTER_METERS` (15) is the same space (GPS drift / sleep-wake, stay quiet); `> NEW_PARK_METERS` (50) is definitely a new park; **in between is ambiguous** and the caller must resolve the blockface and compare `segment + side` against `vehicle_state.last_segment/last_side` (`blockfaceChanged`). A single 50m guard silently swallowed a real 37m re-park around a corner on 2026-09-04. `drivingBefore` decides ONLY when there is no anchor yet — never let it gate a distance decision, and never require it: a short drive fits entirely between two polls.
- `sf-data.js` — Socrata fetches (`yhqp-riqs` sweeping, `hi6h-neyh` regs).
- `geo.js` — turf.js segment snapping + side-of-street, plus `sideFromHeading` (US right-hand parking rule) and `nearestCardinal` (snap a cardinal to the sides SF recorded).
- `rules.js` / `regulations.js` — merge regs + sweeping into the rule set for a segment side. `resolveSide` gates the side-of-street answer on `SIDE_CONFIDENT_OFFSET_METERS` (4m): **the geometric side is only evidence when the point is >=4m off the centerline.** Tesla map-matches `drive_state` coordinates onto the road graph, so a parked car reports 0.2-2m off the centerline where a real curb park is 4-8m — below the threshold the sign of that offset is noise. Under 4m the car's `heading` breaks the tie (right-hand parking rule); if the two disagree the heading wins but the result is marked `ambiguousSide`, and the alert then shows BOTH sides' schedules and takes the EARLIER deadline. Caused a real mis-alert on 2026-09-15: Clinton Park south side (Thu 8-10) reported as north side (Mon 9-11), 3 days late.
- `schedule.js` — next sweep occurrence; forced-move time = sweep start - `MOVE_BUFFER_HOURS`.
- `sweep-format.js` — human-readable schedule strings.
- `notify.js` — Telegram fan-out + Google Calendar deep link (points at the combined earliest `deadline`).
- `curb-api.js` / `curb-rules.js` — SFMTA Digital Curb API fetch + per-minute weekly grid of what binds the owner (no-parking > meter > time limit > ok), timeline, `actions` (pay / move) and the weekly rule summary. `getParkingRules` returns `curb` + `deadline` (earliest of sweeping move-by and curb move-by); `moveCarBy`/`nextSweepStart` stay sweeping-only.
- `reminders.js` — follow-up reminders built at park time (meter starts → 30 min before; move-by). Stored in `reminders`, sent by `poll.js` **before** the Tesla call (a sleeping car must not block them); a new park cancels pending ones; >3h stale ones are dropped.
- `push.js` / `enroll.js` — iPhone pop-ups via Web Push to the home-screen app (iOS 16.4+). Declarative Web Push payload (`web_push: 8030`, iOS 18.4+ shows it with no JS); `sw.js` `push` handler covers older iOS with the same JSON. Subscriptions in `push_subscriptions`; 404/410 → row deleted. `poll.js` `fanOut` sends every alert/reminder to Telegram AND push (`buildParkingPush` in notify.js = condensed park alert). Enrollment: 🔔 button in `/map` → code (`PUSH_ENROLL_CODE`) → `/api/push/subscribe`; `/api/push/test` sends a test. **Only works from the Home Screen icon** (iOS keeps a separate storage/permission for the standalone app); `sw.js` must not cache `/api/*` (it bypasses them).
- `ical.js` / `icloud-calendar.js` — iCloud calendar events over CalDAV (tsdav): a "🚗 Move car — {reason}" event (alarm at the move-by) + "💰 Meter starts" events (alarm −15 min) in the owner-created iCloud calendar **Parking** (shareable with the partner). On each new park, `poll.js` deletes the app's own FUTURE events (UID prefix `sfpark-`; hand-made events untouched) and writes the new ones. **iCloud returns 401 to a PUT at a resource name DELETEd moments before** — file names are unique per write (uid + timestamp); the UID inside stays stable. Check setup: `node --env-file=.env scripts/icloud-check.mjs [--test|--clean]` (note `--clean` and any new park also delete the `--test` event).
- `map-config.js` (isomorphic: server + browser), `map-build.js`, `map-color.js` — `/map` config, GeoJSON build, hours-until-forced-move coloring.

**Front end:** `index.html` (placeholder), `map.html` (Leaflet "where to park tonight", rewritten from `/map` in `vercel.json`), PWA files `manifest.webmanifest`, `sw.js`, `icons/`.

**Other:** `db/schema.sql` (tables `tesla_tokens`, `vehicle_state` — incl. `last_segment`/`last_side`, the blockface baseline for the ambiguous band —, `parking_events`, `push_subscriptions` (one row per enrolled iPhone), `reminders` (follow-ups; **run the `reminders` block of `db/schema.sql` in Supabase** — poll.js tolerates its absence), `recipients` — recipients lets you add/remove Telegram targets without a redeploy), `docs/step5-sf-data-approach.md`, `public-key.pem` + `private-key.pem` (gitignored) + `.well-known/appspecific/com.tesla.3p.public-key.pem`, `vercel.json` (rewrites + content-type headers).

**Tests (`/test`):** `park.test.mjs`, `side.test.mjs`, `curb.test.mjs`, `push.test.mjs`, `ical.test.mjs`, `back-by.test.mjs` (all run by `npm test`), plus manual scripts `acceptance-dolores.mjs` (Dolores & 14th ground-truth gate), `acceptance-landers.mjs` (Landers St mid-block — regression gate for the Socrata containment bug), `acceptance-14th-meter.mjs` (14th St meter tickets — curb API gate), `acceptance-clinton.mjs` (Clinton Park — regression gate for the side-of-street confidence fix; narrow street, sub-meter offset) and `map-validation.mjs`. The acceptance scripts hit the live SODA API: `node --env-file=.env test/acceptance-clinton.mjs`.

**Status (2026-12-14):** all live in production —
- steps 1-6 (poll -> detect -> rules -> alert) and the `/map` PWA;
- **all curb restrictions** (meters, time limits, tow-away, loading) via the SFMTA Digital Curb API, plus follow-up reminders — PR #8;
- **iPhone pop-ups** (Web Push to the home-screen app) — PR #9;
- **iCloud "Parking" calendar events** with alarms — PR #10.
Every alert goes to three channels: pop-up, iCloud calendar (move-by / meter-start events), Telegram (most detailed). Owner confirmed pop-up + calendar alarm on the iPhone. Ideas not started: Scriptable home-screen widget, turning Telegram off once the others prove reliable, partner enrollment (home-screen app + code; share the Parking calendar).
