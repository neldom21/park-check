// POST /api/push/test { code } -> send a test pop-up to every enrolled device.
import { validEnrollCode } from '../../lib/enroll.js';
import { sendPushToAll } from '../../lib/push.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  if (!validEnrollCode(body.code)) return res.status(401).json({ error: 'bad_code' });
  try {
    const sent = await sendPushToAll({
      title: '🔔 SF Parking alerts are on',
      body: "This is a test. You'll get a pop-up like this when the car parks and before every deadline.",
      tag: 'test',
    });
    return res.status(200).json({ ok: true, sent });
  } catch (e) {
    console.error('push test error:', e.message);
    return res.status(500).json({ error: 'server_error' });
  }
}
