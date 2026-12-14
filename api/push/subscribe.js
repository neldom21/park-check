// POST   /api/push/subscribe { code, name, subscription }  -> enroll this device
// DELETE /api/push/subscribe { code, endpoint }            -> remove it
// `code` must equal PUSH_ENROLL_CODE (see lib/enroll.js).
import { validEnrollCode } from '../../lib/enroll.js';
import { savePushSubscription, deletePushSubscription } from '../../lib/supabase.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  if (!validEnrollCode(body.code)) return res.status(401).json({ error: 'bad_code' });

  try {
    if (req.method === 'POST') {
      const sub = body.subscription;
      if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
        return res.status(400).json({ error: 'bad_subscription' });
      }
      await savePushSubscription({
        endpoint: sub.endpoint,
        p256dh: sub.keys.p256dh,
        auth: sub.keys.auth,
        name: String(body.name || '').slice(0, 40) || null,
        userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
      });
      return res.status(200).json({ ok: true });
    }
    if (req.method === 'DELETE') {
      if (!body.endpoint) return res.status(400).json({ error: 'missing_endpoint' });
      await deletePushSubscription(body.endpoint);
      return res.status(200).json({ ok: true });
    }
    res.setHeader('Allow', 'POST, DELETE');
    return res.status(405).json({ error: 'method_not_allowed' });
  } catch (e) {
    console.error('push subscribe error:', e.message);
    return res.status(500).json({ error: 'server_error' });
  }
}
