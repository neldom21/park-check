// GET/POST /api/cron/poll
// Triggered by an external scheduler (cron-job.org) every ~5 min, since Vercel
// Hobby crons only run once/day. Protected by CRON_SECRET.
//
// The interval is a comfort knob, NOT a correctness one: park detection does not
// depend on catching the P -> D -> P transition (a short drive fits entirely
// between two ticks), only on where the car ends up. Shorter = alerts land
// sooner; longer = less vampire drain from keeping the car awake.
//
// Flow: read refresh token from Supabase -> refresh access token (save rotated
// refresh token back) -> read the car's drive_state -> decide whether the car is
// under new parking rules -> log a parking_events row + notify.

import { refreshAccessToken, listVehicles, getDriveState, VehicleNotAvailable } from '../../lib/tesla.js';
import {
  getRefreshToken,
  saveRefreshToken,
  getVehicleState,
  upsertVehicleState,
  recordParkingEvent,
  markParkingEventNotified,
  getActiveRecipients,
  cancelPendingReminders,
  insertReminders,
  getDueReminders,
  markReminderSent,
} from '../../lib/supabase.js';
import { buildReminders } from '../../lib/reminders.js';
import { calendarEventsFromRules } from '../../lib/ical.js';
import { icloudConfigured, replaceParkingEvents } from '../../lib/icloud-calendar.js';
import { classifyPark, blockfaceChanged } from '../../lib/park.js';
import { getParkingRules } from '../../lib/rules.js';
import { buildParkingAlert, buildParkingPush, sendTelegram } from '../../lib/notify.js';
import { sendPushToAll, notificationFromHtml } from '../../lib/push.js';

// Resolve the SF rules for a point, or null. A Socrata hiccup must never take
// down the poll or, worse, be mistaken for "the blockface did not change".
// `heading` is the parked car's compass heading: it breaks the tie on which side
// of the street we are on when the reported position is too close to the
// centerline for the geometry to mean anything (see resolveSide in lib/rules.js).
async function resolveRules(lat, lng, heading) {
  try {
    return await getParkingRules(lat, lng, { heading });
  } catch (e) {
    console.error('getParkingRules failed:', e.message);
    return null;
  }
}

// Fan-out to every channel: Telegram recipients (owner, partner, ...) and every
// iPhone enrolled for pop-ups. A failure on one never blocks the others.
// Returns true if anyone got it.
async function fanOut(text, buttons, push = notificationFromHtml(text)) {
  let pushed = 0;
  try {
    pushed = await sendPushToAll(push);
  } catch (e) {
    console.error('sendPushToAll failed:', e.message);
  }
  let recipients = [];
  try {
    recipients = await getActiveRecipients();
  } catch (e) {
    console.error('getActiveRecipients failed:', e.message);
  }
  if (!recipients.length && process.env.TELEGRAM_CHAT_ID) {
    recipients = [{ chat_id: process.env.TELEGRAM_CHAT_ID, name: 'env-fallback' }];
  }
  let anySent = false;
  for (const r of recipients) {
    try {
      await sendTelegram(text, { buttons, chatId: r.chat_id });
      anySent = true;
    } catch (e) {
      console.error(`Telegram notify failed for ${r.name} (${r.chat_id}):`, e.message);
    }
  }
  return anySent || pushed > 0;
}

// A reminder this late (pinger outage) is noise -- "the meter starts at 9am" at
// 1pm helps nobody. Dropped rather than sent.
const STALE_REMINDER_MS = 3 * 60 * 60 * 1000;

// Send reminders that are due. Runs before any Tesla call, so it works while
// the car sleeps -- which is exactly when a parked car's meter starts.
async function dispatchDueReminders() {
  const due = await getDueReminders();
  let sent = 0;
  for (const r of due) {
    if (Date.now() - new Date(r.fire_at).getTime() > STALE_REMINDER_MS) {
      await markReminderSent(r.id); // consumed, not delivered
      continue;
    }
    if (await fanOut(`${r.message}\n\n<i>Reminder only — posted signs are the law.</i>`)) {
      await markReminderSent(r.id);
      sent++;
    }
  }
  return sent;
}

function authorized(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const auth = req.headers.authorization || '';
  const bearer = auth.replace(/^Bearer\s+/i, '');
  return bearer === secret || req.query?.secret === secret;
}

export default async function handler(req, res) {
  if (!authorized(req)) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }

  try {
    // 0) Due follow-up reminders. Never let a reminder problem (e.g. the
    // `reminders` table not migrated yet) take down park detection.
    let remindersSent = 0;
    try {
      remindersSent = await dispatchDueReminders();
    } catch (e) {
      console.error('dispatchDueReminders failed:', e.message);
    }

    // 1) Refresh the Tesla access token; persist the rotated refresh token.
    const refreshToken = await getRefreshToken();
    if (!refreshToken) {
      res.status(409).json({ error: 'no_refresh_token', hint: 'run /api/auth/login' });
      return;
    }
    const tokens = await refreshAccessToken({
      refreshToken,
      clientId: process.env.TESLA_CLIENT_ID,
    });
    if (tokens.refresh_token && tokens.refresh_token !== refreshToken) {
      await saveRefreshToken(tokens.refresh_token);
    }

    // 2) Pick the vehicle (single car for now; TESLA_VIN can pin it if set).
    const vehicles = await listVehicles(tokens.access_token);
    if (!vehicles.length) {
      res.status(200).json({ ok: true, note: 'no vehicles on account' });
      return;
    }
    const wantVin = process.env.TESLA_VIN;
    const vehicle = (wantVin && vehicles.find((v) => v.vin === wantVin)) || vehicles[0];

    // 3) Read drive_state. If the car is asleep/offline, do nothing this tick.
    let drive;
    try {
      drive = await getDriveState(tokens.access_token, vehicle.id);
    } catch (err) {
      if (err instanceof VehicleNotAvailable) {
        res.status(200).json({ ok: true, vehicle_state: vehicle.state, note: 'asleep/offline — skipped' });
        return;
      }
      throw err;
    }

    const vehicleId = String(vehicle.vin || vehicle.id);
    const shift = drive.shift_state ?? null; // 'P' | 'D' | 'R' | 'N' | null
    const lat = drive.latitude ?? null;
    const lng = drive.longitude ?? null;
    const heading = drive.heading ?? null; // degrees, 0=N — side-of-street tiebreaker

    // 4) Decide whether this is a new park (pure logic in lib/park.js).
    const prev = await getVehicleState(vehicleId);
    const { newPark, seededBaseline, needsBlockfaceCheck, distFromLastPark, drivingBefore } =
      classifyPark({ shift, lat, lng, prev });

    let parkingEvent = null;
    let rules = null;
    let isNewPark = newPark;
    let movedBlockface = null;
    let calendarSync = null;

    // 4a) Ambiguous distance band (15-50m from the anchor): too far to be GPS
    // drift, too close to be certain. Resolve the blockface and let it decide --
    // a different segment or side means different rules, which is exactly what
    // is worth an alert. One extra Socrata call, and only on these rare ticks.
    if (needsBlockfaceCheck) {
      rules = await resolveRules(lat, lng, heading);
      if (rules) {
        movedBlockface = blockfaceChanged(rules, prev);
        isNewPark = movedBlockface;
      }
      // Unresolvable rules -> stay quiet, same as before. Never guess.
    }

    if (isNewPark) {
      // Enrich with SF rules for this exact blockface + side (step 5).
      if (!rules) rules = await resolveRules(lat, lng, heading);
      parkingEvent = await recordParkingEvent({
        vehicle_id: vehicleId,
        latitude: lat,
        longitude: lng,
        street_name: rules?.segment ?? null,
        side_of_street: rules?.side ?? null,
        regulation: rules?.plainEnglish ?? null,
        next_sweeping: rules?.nextSweepStart ?? null,
        raw: drive,
      });

      // The previous park's reminders no longer apply, whatever happens next.
      try {
        await cancelPendingReminders(vehicleId);
      } catch (e) {
        console.error('cancelPendingReminders failed:', e.message);
      }

      // Fan out the Telegram alert to all active recipients. A failure for one
      // recipient never loses the park log or blocks others.
      if (rules) {
        const { text, buttons } = buildParkingAlert(rules);
        if (await fanOut(text, buttons, buildParkingPush(rules))) await markParkingEventNotified(parkingEvent.id);

        try {
          const due = buildReminders(rules).map((r) => ({
            ...r,
            vehicle_id: vehicleId,
            parking_event_id: parkingEvent.id,
          }));
          await insertReminders(due);
        } catch (e) {
          console.error('insertReminders failed:', e.message);
        }

        // Move-by + meter-start events with alarms in the iCloud "Parking"
        // calendar. Replaces the previous park's future events.
        if (icloudConfigured()) {
          try {
            calendarSync = await replaceParkingEvents(
              calendarEventsFromRules(rules, { parkingEventId: parkingEvent.id, lat, lng }),
            );
          } catch (e) {
            console.error('iCloud calendar sync failed:', e.message);
            calendarSync = { error: e.message };
          }
        }
      }
    }

    // Persist state. Move the last-park anchor when we count a new park OR seed a
    // cold-start baseline; otherwise leave it untouched.
    const stateUpdate = { vehicleId, shiftState: shift, latitude: lat, longitude: lng };
    if (isNewPark || seededBaseline) {
      stateUpdate.lastParkLat = lat;
      stateUpdate.lastParkLng = lng;
    }
    // Keep the blockface baseline in step with the anchor. Also write it when an
    // ambiguous tick resolved to the SAME blockface: that both seeds an empty
    // baseline and refreshes it, so the comparison never drifts from the anchor.
    if (rules?.segment && (isNewPark || seededBaseline || needsBlockfaceCheck)) {
      stateUpdate.lastSegment = rules.segment;
      stateUpdate.lastSide = rules.side;
    }
    await upsertVehicleState(stateUpdate);

    res.status(200).json({
      ok: true,
      vehicle: vehicleId,
      shift_state: shift,
      prev_shift_state: prev?.last_shift_state ?? null,
      new_park: isNewPark,
      seeded_baseline: seededBaseline,
      needs_blockface_check: needsBlockfaceCheck,
      blockface_changed: movedBlockface,
      driving_before: drivingBefore,
      dist_from_last_park_m: distFromLastPark,
      parking_event_id: parkingEvent?.id ?? null,
      rules: rules
        ? {
            segment: rules.segment,
            side: rules.side,
            side_basis: rules.sideBasis,
            side_offset_m: rules.sideOffsetMeters,
            ambiguous_side: rules.ambiguousSide,
            plainEnglish: rules.plainEnglish,
            curb_now: rules.curb?.now ?? null,
            deadline: rules.deadline ?? null,
          }
        : null,
      reminders_sent: remindersSent,
      calendar_sync: calendarSync,
      heading,
      lat,
      lng,
    });
  } catch (err) {
    console.error('poll error:', err);
    res.status(500).json({ error: err.message });
  }
}
