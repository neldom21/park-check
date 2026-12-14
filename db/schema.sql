-- SF Parking Alert — Supabase schema
-- Run this in the Supabase SQL Editor (Dashboard → SQL Editor → New query → Run).
--
-- Single-user for now (owner), with room for the partner later via the `account`
-- label. All access is server-side using the SERVICE_ROLE key, which bypasses
-- RLS. We still enable RLS with no policies so the anon/public key can't read
-- these tables.

-- 1) Tesla OAuth refresh token (rotates on each refresh; we upsert in place).
create table if not exists tesla_tokens (
  account       text primary key default 'owner',
  refresh_token text not null,
  updated_at    timestamptz not null default now()
);

-- 2) Last known shift state + last *park* location per vehicle, for park-edge
--    detection. We dedupe by location (not just the shift edge) so that a car
--    waking at the same spot after sleeping doesn't look like a new park.
create table if not exists vehicle_state (
  vehicle_id        text primary key,
  last_shift_state  text,
  latitude          double precision,   -- last observed location
  longitude         double precision,
  last_park_lat     double precision,   -- location of the last counted park
  last_park_lng     double precision,
  last_segment      text,               -- blockface resolved at the anchor
  last_side         text,               -- ...and which side of it
  updated_at        timestamptz not null default now()
);

-- Migration for an existing vehicle_state table (safe to re-run):
alter table vehicle_state add column if not exists last_park_lat double precision;
alter table vehicle_state add column if not exists last_park_lng double precision;
-- last_segment/last_side are the baseline for the ambiguous-distance band in
-- lib/park.js: between 15m and 50m from the anchor, only a change of blockface
-- (or side) proves the car is under different parking rules. Distance alone once
-- swallowed a real 37m re-park around a corner.
alter table vehicle_state add column if not exists last_segment text;
alter table vehicle_state add column if not exists last_side text;

-- 3) Log of detected park events + the rules/notification we derived.
create table if not exists parking_events (
  id              bigint generated always as identity primary key,
  vehicle_id      text,
  latitude        double precision not null,
  longitude       double precision not null,
  occurred_at     timestamptz not null default now(),
  street_name     text,            -- derived in step 5
  side_of_street  text,            -- 'left' | 'right', derived in step 5
  regulation      text,            -- raw/interpreted regulation, step 5
  next_sweeping   timestamptz,     -- computed in step 6
  notified_at     timestamptz,     -- set when Telegram alert sent, step 6
  raw             jsonb            -- full drive_state snapshot for debugging
);

create index if not exists parking_events_occurred_at_idx
  on parking_events (occurred_at desc);

-- 4) Telegram recipients (fan-out). Add/remove people without redeploying.
create table if not exists recipients (
  chat_id    text primary key,
  name       text,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

-- 5) Follow-up reminders (meter starts, move-by), written at park time and sent
--    by /api/cron/poll when due. A new park cancels the previous park's pending
--    rows. Safe to re-run.
create table if not exists reminders (
  id                bigint generated always as identity primary key,
  vehicle_id        text not null,
  parking_event_id  bigint references parking_events(id) on delete cascade,
  fire_at           timestamptz not null,
  message           text not null,
  sent_at           timestamptz,
  cancelled_at      timestamptz,
  created_at        timestamptz not null default now()
);
create index if not exists reminders_due_idx
  on reminders (fire_at) where sent_at is null and cancelled_at is null;
alter table reminders enable row level security;

-- 6) iPhone pop-ups: Web Push subscriptions from the home-screen app (one row
--    per device). Enrolled via /api/push/subscribe with PUSH_ENROLL_CODE; rows
--    the push service reports gone (404/410) are deleted by lib/push.js.
create table if not exists push_subscriptions (
  endpoint         text primary key,
  p256dh           text not null,
  auth             text not null,
  name             text,
  user_agent       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  last_success_at  timestamptz
);
alter table push_subscriptions enable row level security;

-- Lock out anon/public; service role bypasses RLS so the server still has full access.
alter table tesla_tokens   enable row level security;
alter table vehicle_state  enable row level security;
alter table parking_events enable row level security;
alter table recipients     enable row level security;
