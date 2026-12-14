// iPhone pop-ups via Web Push to the home-screen app (iOS 16.4+).
//
// Payload uses the Declarative Web Push shape (iOS 18.4+ displays it with no
// JavaScript), and sw.js reads the same JSON for older iOS -- one format for
// both. Keys: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT (env).
//
// Subscriptions live in Supabase `push_subscriptions`. A 404/410 from the push
// service means the device dropped it (app removed from the home screen,
// permission revoked): delete it, don't retry forever.

import webpush from 'web-push';
import { getPushSubscriptions, deletePushSubscription, markPushSuccess } from './supabase.js';

let configured = false;
export function pushConfigured() {
  if (configured) return true;
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return false;
  webpush.setVapidDetails(VAPID_SUBJECT || 'https://your-app.vercel.app', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  configured = true;
  return true;
}

// HTML (Telegram flavour) -> plain text for a notification.
export function htmlToText(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// A Telegram-style message -> { title, body }: first line is the title.
export function notificationFromHtml(html) {
  const lines = htmlToText(html).split('\n').map((l) => l.trim()).filter(Boolean);
  return { title: lines[0] || 'SF Parking', body: lines.slice(1).join('\n') };
}

export function buildPayload({ title, body, url = '/map', tag }) {
  // iOS truncates long bodies anyway; the payload limit is 4KB.
  const b = body.length > 600 ? `${body.slice(0, 597)}…` : body;
  return JSON.stringify({
    web_push: 8030, // Declarative Web Push marker
    notification: { title, body: b, navigate: new URL(url, 'https://your-app.vercel.app').toString(), ...(tag ? { tag } : {}) },
  });
}

// Send to every registered device. Returns how many accepted it.
export async function sendPushToAll(notification) {
  if (!pushConfigured()) return 0;
  const subs = await getPushSubscriptions();
  const payload = buildPayload(notification);
  let ok = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        payload,
        { TTL: 6 * 3600, urgency: 'high' },
      );
      ok++;
      await markPushSuccess(s.endpoint).catch(() => {});
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) {
        console.warn(`push: dropping expired subscription for ${s.name || '?'}`);
        await deletePushSubscription(s.endpoint).catch(() => {});
      } else {
        console.error(`push to ${s.name || '?'} failed (${e.statusCode || ''}):`, e.body || e.message);
      }
    }
  }
  return ok;
}
