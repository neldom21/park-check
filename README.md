# 🅿️ Park Check

**My Tesla texts me before street sweeping tickets me.**

San Francisco writes ~$90 street-sweeping tickets to people whose only mistake was parking on the wrong side of a block on the wrong night. This app closes that loop automatically: it watches my car, figures out *exactly* which blockface — and which side of the street — it parked on, cross-references SF's open parking data, and alerts me on my phone with the exact time I need to move the car.

No app to open. No sign to squint at. It just shows up on my phone the moment I park.

**What's new (Dec 2026)**

- **Every curb rule, not just sweeping.** Meters, time limits, tow away and loading zones now come from the SFMTA Digital Curb API. This started with two real meter tickets on 14th St, which are now a test case.
- **iPhone pop-ups.** Alerts arrive as native notifications from the home screen app (Web Push), no Telegram needed.
- **Calendar alarms.** A "Move car" event and "Meter starts" events land in a shared iCloud calendar with alarms.
- **Follow-up reminders.** 30 minutes before a meter starts, and again at the move-by time.

<p>
  <img alt="Node" src="https://img.shields.io/badge/Node-%E2%89%A518-339933?logo=node.js&logoColor=white">
  <img alt="Vercel" src="https://img.shields.io/badge/Vercel-serverless-000000?logo=vercel&logoColor=white">
  <img alt="Supabase" src="https://img.shields.io/badge/Supabase-Postgres-3ECF8E?logo=supabase&logoColor=white">
  <img alt="Tesla Fleet API" src="https://img.shields.io/badge/Tesla-Fleet%20API-CC0000?logo=tesla&logoColor=white">
  <img alt="Web Push" src="https://img.shields.io/badge/iPhone-pop--ups-000000?logo=apple&logoColor=white">
  <img alt="Telegram" src="https://img.shields.io/badge/Telegram-bot-26A5E4?logo=telegram&logoColor=white">
  <img alt="turf.js" src="https://img.shields.io/badge/turf.js-geospatial-1f6feb">
  <img alt="Status" src="https://img.shields.io/badge/status-live%20in%20production-30a46c">
</p>

---

## What an alert looks like

```
🚗 Parked: Dolores St between 14th St and 15th St
Side: West

2 hour limit, but your Area S permit exempts you.
Street sweeping Wednesday 7am–8am.
Move your car by Wednesday 5am.

🧹 Next sweeping: Wed, Sep 16, 7:00 AM
⏰ Move by:       Wed, Sep 16, 5:00 AM

     [ ➕ Add "Move car" reminder ]   ← Google Calendar deep link

Reminder only — posted signs are the law.
```

Two details that make it actually useful:

- **It knows my permit.** I hold an SF *Area S* residential permit, so the posted 2-hour limit doesn't bind me — the app says so instead of crying wolf, and surfaces the sweeping time, which is the thing that actually costs money.
- **It knows which side of the street I'm on.** Sweeping on Dolores is Wednesday on one side and a different day on the other. Getting the side wrong is the same as having no app at all.

---

## 🗺️ Bonus: a "where should I park tonight?" map

A Leaflet PWA at `/map` that colors every block-side in the neighborhood by **hours until you'd be forced to move**, not by day of week:

| Color | Meaning |
|---|---|
| 🔴 Red | You'd have to move within 12 hours — don't park here |
| 🟠 Orange | 12–48 hours of runway |
| 🟢 Green | More than 48 hours — park and forget about it |
| ⚪️ Gray | No sweeping data for this block-side |

Both sides of each street are drawn as separate offset lines, so you can see at a glance that the east curb is fine and the west curb is a ticket. Installable to the iOS home screen, offline-cached by a service worker.

---

## How it works

```mermaid
flowchart LR
    C["cron-job.org<br/>every ~5 min"] -->|Bearer CRON_SECRET| P["/api/cron/poll"]
    P <-->|refresh token rotation| DB[("Supabase<br/>Postgres")]
    P -->|vehicle_data| T["Tesla Fleet API"]
    T -->|"shift_state, lat/lng"| P
    P --> K{"New park?<br/>lib/park.js"}
    K -->|no| Z["do nothing"]
    K -->|yes| S["SF open data<br/>data.sfgov.org"]
    S --> G["turf.js<br/>snap to blockface<br/>+ side of street"]
    G --> R["merge regs + sweeping<br/>→ plain English + move-by time"]
    R --> N["iPhone pop-up<br/>+ iCloud calendar<br/>+ Telegram"]
    R --> DB
```

**The pipeline, step by step:**

1. **Poll.** An external scheduler hits `/api/cron/poll` (Vercel Hobby crons only fire once a day, so the pinger lives outside). The endpoint refreshes the Tesla OAuth token, persists the rotated refresh token, and reads `drive_state`. A sleeping car returns 408 — that tick is skipped rather than waking the battery.
2. **Detect a park.** Not as easy as watching for `shift_state === 'P'` — see below.
3. **Resolve the blockface.** Query SF's street-sweeping (`yhqp-riqs`) and parking-regulation (`hi6h-neyh`) datasets for every centerline geometry overlapping a ~100 m box around the car.
4. **Pick the side — and say how sure you are.** Snap the GPS point to the nearest centerline with turf.js. If the car sits ≥4 m off it, the bearing *from* the snapped point *to* the car is the curb, matched to the dataset's 8-point `blockside` field. Closer than that, the offset is noise and the car's heading breaks the tie instead — and if the two disagree, the alert says so.
5. **Interpret.** Apply the Area S permit exemption to the time limit, compute the next sweeping occurrence (nth-weekday-of-month, DST-correct in `America/Los_Angeles`, no date library), and subtract a 2-hour buffer to get the move-by time.
6. **Notify.** Send the alert to every channel: an iPhone pop-up, "Move car" and "Meter starts" events with alarms in an iCloud calendar, and a detailed Telegram message to every active recipient (add a person without redeploying). One channel failing never drops the log or blocks the others.

---

## 🐛 Three bugs worth reading about

This is a small app, but each of these was a real ticket waiting to happen, and each was found by checking against live data instead of trusting the API docs.

### 1. `within_circle` on a line column is *containment*, not intersection

SF's geodata is centerlines — one row per blockface. Socrata's `within_circle`, `within_box`, and `within_polygon` predicates match only lines lying **entirely inside** the shape. So the block you're literally parked on drops out of the candidate list the moment it extends past the query radius, and the code happily snaps to some shorter stub around the corner.

Measured live, 5 m from the Landers St centerline:

| Query | Rows | Landers St present? |
|---|---|---|
| `within_circle` r=60 m | 0 | ❌ |
| `within_circle` r=120 m | 28 | ❌ (all 14th/Market/Church) |
| `within_circle` r=200 m | — | ✅ finally |
| `intersects(line, POLYGON(…))` | — | ✅ **at 5.1 m** |

This shipped a *wrong* alert: a Thursday 8–10am sweeping time for a street around the corner, instead of the Friday 9–11am on the block the car was actually on. It also explains an earlier bogus conclusion in my notes ("the API needs a ≥60 m radius") — that was never GPS error, it was the predicate. Fixed by switching to `intersects()`, guarded by [`test/acceptance-landers.mjs`](test/acceptance-landers.mjs).

### 2. "Did the car move?" is not a distance question

The obvious dedupe is: if the car is within 50 m of where it last parked, it's the same park, stay quiet. That silently swallowed a real re-park — 37 m away, but **around the corner onto a different street with a different sweeping day.**

So park detection uses two distance bands against the last-park anchor, with an ambiguous zone in the middle:

```
   0 ─────────── 15 m ─────────────── 50 m ──────────→
      same spot       AMBIGUOUS            new park
    (GPS drift,      resolve the         (definitely
     sleep/wake)     blockface and        different)
     stay quiet      compare segment
                     + side to baseline
```

Only in the ambiguous band does it spend an extra Socrata call to ask the question that actually matters: *am I under different rules now?* A change of segment **or side** means yes.

A related trap: you cannot require seeing `D` before `P`. A drive around the block fits entirely between two polls, so the drive state is never observed. Detection depends only on where the car ends up — which is also why the poll interval is a comfort knob, not a correctness one.

### 3. Deciding the side of the street from a 0.7-meter margin

Both sides of a block share **one** centerline geometry in SF's data, so the side you're parked on is never read from the dataset — it's inferred from which side of that line your GPS point falls on. Which works right up until the point lands *on* the line.

On Clinton Park — a street narrow enough that parking is banned on one side — the car reported **0.7 m** north of the centerline while parked on the south side. The app said North with total confidence, and promised Monday 9–11am sweeping instead of the real Thursday 8–10am. Three days late, in the direction that costs $90.

The offsets across the whole park log tell the story:

```
offset   geometric side   heading says      verdict
 0.7m    North            South             geometry wrong  ← Clinton Park
 2.0m    East             West              geometry wrong
 3.0m    East             East              agree
 4.6m    West             West              agree
 5.3m    West             West              agree
 9.6m    South            SouthWest         agree
```

A car actually parked at a curb sits 4–8 m off the centerline. Getting 0.2–2 m says Tesla's `drive_state` coordinates are **map-matched onto the road graph** (`native_location_supported: 1`), which erases the exact signal the geometry depends on.

The fix isn't a better threshold on a dead signal — it's a second signal that doesn't degrade the same way. In the US you park on the right of your direction of travel, so the car's **heading** points at the curb, and heading doesn't care how narrow the street is. So:

- **≥4 m off the centerline** → geometry is real evidence, use it.
- **Under 4 m, heading agrees** → two independent signals concur.
- **Under 4 m, heading disagrees** → follow the heading, but mark the answer *ambiguous*: the alert shows **both** sides' schedules and counts down to whichever sweep comes first.

That last rule is the important one. When the app can't tell, it now says it can't tell and errs toward moving the car early, instead of picking a side and sounding certain. Replaying every logged park through the new resolver flipped exactly two — Clinton Park and the one other sub-threshold reading — and left every confident fix untouched.

---

## Design notes

- **Plain serverless functions, no framework.** Four endpoints in `/api`, all logic in pure, testable modules under `/lib`. No Next.js, no Express, no build step.
- **One source of truth for the move-by buffer.** `MOVE_BUFFER_HOURS` lives in `lib/schedule.js` and feeds *both* the Telegram alert and the map coloring, so the two can never promise different times.
- **Isomorphic config.** `lib/map-config.js` is imported by the server endpoint and shipped verbatim to the browser — thresholds and colors can't drift apart.
- **Honest framing.** SF's dataset is not legal ground truth; the posted sign is. Every alert says so. The goal is a reminder that's right ~always, not a guarantee that's wrong silently.
- **Fail quiet, never fail wrong.** A Socrata hiccup returns `null` rather than being mistaken for "the blockface didn't change." No alert beats a wrong alert.

---

## Tech stack

| Layer | Choice |
|---|---|
| Runtime | Node ≥ 18, ESM, zero build step |
| Hosting | Vercel serverless functions (`/api`), auto-deploy on `main` |
| Scheduler | External pinger (cron-job.org) → `/api/cron/poll`, Bearer-authenticated |
| Database | Supabase Postgres — tokens, vehicle state, park log, recipients (RLS on, service-role only) |
| Car data | Tesla Fleet API (OAuth 2.0 + refresh-token rotation, EC key-pair partner registration) |
| City data | SF Socrata / SODA — `yhqp-riqs` sweeping, `hi6h-neyh` regulations · SFMTA Digital Curb API (meters, limits, tow away, loading) |
| Geospatial | turf.js — nearest-point-on-line snapping, bearings, curb offsets |
| Notifications | Web Push (iPhone pop-ups) · iCloud calendar over CalDAV (tsdav) · Telegram Bot API |
| Front end | Leaflet + vanilla JS PWA (manifest + service worker) |

---

## Repo layout

```
api/
  auth/login.js        Tesla OAuth kickoff
  auth/callback.js     token exchange → persists refresh token
  cron/poll.js         the main loop: poll → detect → resolve → alert
  map/geojson.js       colored block-side GeoJSON for /map
lib/
  tesla.js             Fleet API auth + vehicle_data
  park.js              park detection (the two-band logic above)
  sf-data.js           Socrata queries (intersects, pagination, row limits)
  curb-api.js          SFMTA Digital Curb API client
  curb-rules.js        meters, limits, tow away: what binds you, minute by minute
  curb-overrides.js    owner verified fixes for bad city data
  reminders.js         follow-ups (meter starts, move-by)
  push.js / enroll.js  iPhone pop-ups via Web Push
  ical.js / icloud-calendar.js  calendar events with alarms
  geo.js               turf.js snapping, side-of-street, curb offsets
  rules.js             merges regs + sweeping into one rule set
  regulations.js       permit-area exemption logic
  schedule.js          next sweep occurrence, DST-correct, no date lib
  sweep-format.js      human-readable schedule strings
  notify.js            alert text + fan-out to every channel
  map-*.js             /map config, GeoJSON build, coloring
db/schema.sql          Supabase tables
docs/                  design notes + verified data approach
test/                  unit tests + live-data acceptance gates
map.html               the "park tonight" PWA
```

---

## Running it yourself

```bash
git clone https://github.com/neldom21/park-check.git
cd park-check
npm install

cp .env.example .env     # then fill in the values below
npm test                 # unit tests (no network)

# acceptance gates — these hit the live SF open-data API
node --env-file=.env test/acceptance-dolores.mjs   # known-good ground truth
node --env-file=.env test/acceptance-landers.mjs   # regression gate for bug #1
```

Then run `db/schema.sql` in the Supabase SQL editor, deploy to Vercel, visit `/api/auth/login` once to authorize the car, and point any scheduler at `/api/cron/poll` with an `Authorization: Bearer $CRON_SECRET` header.

### Environment variables

Names only — values live in Vercel and a gitignored local `.env`. Nothing secret is ever committed.

| Variable | Purpose |
|---|---|
| `TESLA_CLIENT_ID` / `TESLA_CLIENT_SECRET` | Tesla Fleet API OAuth app |
| `TESLA_REDIRECT_URI` | OAuth callback (differs local vs. prod) |
| `TESLA_PRIVATE_KEY` | EC (prime256v1) key for partner registration |
| `TESLA_VIN` | *Optional* — pins the vehicle if the account has several |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Database, server-side only |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | Bot + fallback chat |
| `CRON_SECRET` | Shared secret guarding `/api/cron/poll` |
| `SF_APP_TOKEN` | Socrata app token (`X-App-Token`) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push keys for iPhone pop-ups |
| `PUSH_ENROLL_CODE` | Code a phone must enter to receive pop-ups |
| `ICLOUD_USERNAME` / `ICLOUD_APP_PASSWORD` | Apple ID + app specific password for the calendar |
| `USER_PERMIT_AREA` | *Optional* — residential permit area, defaults to `S` |
| `ANTHROPIC_API_KEY` | *Optional* — plain-English regulation rewriting |

---

## Roadmap

- [x] Tesla Fleet API OAuth + token rotation
- [x] Park detection that survives GPS drift, sleep/wake, and corner re-parks
- [x] Blockface + side-of-street resolution against SF open data
- [x] Permit-aware plain-English rules and move-by times
- [x] Telegram alerts with calendar deep links, multi-recipient fan-out
- [x] `/map` "where should I park tonight" PWA
- [x] All curb rules via the SFMTA Digital Curb API (meters, limits, tow away)
- [x] iPhone pop-ups (Web Push) and iCloud calendar alarms
- [x] Follow-up reminders before meters start and at move-by time
- [ ] Phone based park detection (Bluetooth / CarPlay disconnect) so it works with any car, not just a Tesla
- [ ] Adaptive poll backoff to cut vampire drain
- [ ] Escalating reminder the evening before a sweep
- [ ] Temporary no-parking (construction/filming) permits overlay

---

## Disclaimer

This reads SF's published open data, which lags reality and is not the law. **The posted sign is.** Treat every alert as a helpful nudge, not a guarantee — and yes, I still look at the sign.

---

## About this public version

This is a clean copy of the app I run every day. My real tokens, keys, account IDs and home location live only in a private deployment. Domains are replaced with `your-app.vercel.app`, and the test fixtures use public street corners.

## How I built it

I'm not a software engineer. I worked as the PM: I wrote the spec, split the work into small tasks, and built it with Claude Code (`CLAUDE.md` is the project brief it works from). Then I tested every piece against real signs on real SF streets. Every bug above was found that way.

---

<sub>Built for one car and a deep dislike of orange envelopes. 🧹</sub>
