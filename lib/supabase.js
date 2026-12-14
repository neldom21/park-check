// Supabase server-side client (uses SERVICE_ROLE key — never expose to a browser).
// Bypasses RLS, so the public/anon key stays locked out of these tables.

import { createClient } from '@supabase/supabase-js';

let _client;

export function getSupabase() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY env var.');
  }
  _client = createClient(url, key, { auth: { persistSession: false } });
  return _client;
}

// --- Tesla token ---------------------------------------------------------

export async function saveRefreshToken(refreshToken, account = 'owner') {
  const { error } = await getSupabase()
    .from('tesla_tokens')
    .upsert({ account, refresh_token: refreshToken, updated_at: new Date().toISOString() });
  if (error) throw new Error(`saveRefreshToken failed: ${error.message}`);
}

export async function getRefreshToken(account = 'owner') {
  const { data, error } = await getSupabase()
    .from('tesla_tokens')
    .select('refresh_token')
    .eq('account', account)
    .single();
  if (error) throw new Error(`getRefreshToken failed: ${error.message}`);
  return data?.refresh_token ?? null;
}

// --- Park-edge detection (used in step 4) --------------------------------

export async function getVehicleState(vehicleId) {
  const { data, error } = await getSupabase()
    .from('vehicle_state')
    .select('*')
    .eq('vehicle_id', vehicleId)
    .maybeSingle();
  if (error) throw new Error(`getVehicleState failed: ${error.message}`);
  return data ?? null;
}

export async function upsertVehicleState({
  vehicleId,
  shiftState,
  latitude,
  longitude,
  lastParkLat,
  lastParkLng,
  lastSegment,
  lastSide,
}) {
  const row = {
    vehicle_id: vehicleId,
    last_shift_state: shiftState,
    latitude,
    longitude,
    updated_at: new Date().toISOString(),
  };
  // Only overwrite the last-park location when the caller provides one.
  if (lastParkLat !== undefined) row.last_park_lat = lastParkLat;
  if (lastParkLng !== undefined) row.last_park_lng = lastParkLng;
  // Same rule for the blockface baseline: only write it when we actually
  // resolved one this tick, so a failed Socrata lookup can't erase it.
  if (lastSegment !== undefined) row.last_segment = lastSegment;
  if (lastSide !== undefined) row.last_side = lastSide;
  const { error } = await getSupabase().from('vehicle_state').upsert(row);
  if (error) throw new Error(`upsertVehicleState failed: ${error.message}`);
}

export async function recordParkingEvent(event) {
  const { data, error } = await getSupabase()
    .from('parking_events')
    .insert(event)
    .select()
    .single();
  if (error) throw new Error(`recordParkingEvent failed: ${error.message}`);
  return data;
}

export async function getActiveRecipients() {
  const { data, error } = await getSupabase()
    .from('recipients')
    .select('chat_id, name')
    .eq('active', true);
  if (error) throw new Error(`getActiveRecipients failed: ${error.message}`);
  return data || [];
}

export async function markParkingEventNotified(id) {
  const { error } = await getSupabase()
    .from('parking_events')
    .update({ notified_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw new Error(`markParkingEventNotified failed: ${error.message}`);
}

// --- Follow-up reminders (lib/reminders.js) ------------------------------

// A new park supersedes the last one's reminders.
export async function cancelPendingReminders(vehicleId) {
  const { error } = await getSupabase()
    .from('reminders')
    .update({ cancelled_at: new Date().toISOString() })
    .eq('vehicle_id', vehicleId)
    .is('sent_at', null)
    .is('cancelled_at', null);
  if (error) throw new Error(`cancelPendingReminders failed: ${error.message}`);
}

export async function insertReminders(rows) {
  if (!rows.length) return;
  const { error } = await getSupabase().from('reminders').insert(rows);
  if (error) throw new Error(`insertReminders failed: ${error.message}`);
}

export async function getDueReminders(now = new Date()) {
  const { data, error } = await getSupabase()
    .from('reminders')
    .select('id, vehicle_id, message, fire_at')
    .lte('fire_at', now.toISOString())
    .is('sent_at', null)
    .is('cancelled_at', null)
    .order('fire_at')
    .limit(20);
  if (error) throw new Error(`getDueReminders failed: ${error.message}`);
  return data || [];
}

export async function markReminderSent(id) {
  const { error } = await getSupabase()
    .from('reminders')
    .update({ sent_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw new Error(`markReminderSent failed: ${error.message}`);
}

// --- Web Push subscriptions (lib/push.js) --------------------------------

export async function savePushSubscription({ endpoint, p256dh, auth, name, userAgent }) {
  const { error } = await getSupabase().from('push_subscriptions').upsert({
    endpoint, p256dh, auth, name: name || null, user_agent: userAgent || null,
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(`savePushSubscription failed: ${error.message}`);
}

export async function getPushSubscriptions() {
  const { data, error } = await getSupabase().from('push_subscriptions').select('endpoint, p256dh, auth, name');
  if (error) throw new Error(`getPushSubscriptions failed: ${error.message}`);
  return data || [];
}

export async function deletePushSubscription(endpoint) {
  const { error } = await getSupabase().from('push_subscriptions').delete().eq('endpoint', endpoint);
  if (error) throw new Error(`deletePushSubscription failed: ${error.message}`);
}

export async function markPushSuccess(endpoint) {
  const { error } = await getSupabase()
    .from('push_subscriptions')
    .update({ last_success_at: new Date().toISOString() })
    .eq('endpoint', endpoint);
  if (error) throw new Error(`markPushSuccess failed: ${error.message}`);
}
