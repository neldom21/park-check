// GET /api/push/key -> the VAPID public key the browser subscribes with.
// Public by design (it identifies our server to Apple's push service).
export default function handler(req, res) {
  const key = process.env.VAPID_PUBLIC_KEY;
  if (!key) return res.status(503).json({ error: 'push_not_configured' });
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ publicKey: key });
}
