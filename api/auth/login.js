// GET /api/auth/login
// Kicks off the Tesla third-party OAuth flow: generates a CSRF `state`, stores
// it in a short-lived httpOnly cookie, and redirects the owner to Tesla's
// login + consent page.

import crypto from 'node:crypto';
import { buildAuthorizeUrl } from '../../lib/tesla.js';

export default function handler(req, res) {
  const clientId = process.env.TESLA_CLIENT_ID;
  const redirectUri = process.env.TESLA_REDIRECT_URI;

  if (!clientId || !redirectUri) {
    res.status(500).send('Missing TESLA_CLIENT_ID or TESLA_REDIRECT_URI env var.');
    return;
  }

  const state = crypto.randomBytes(16).toString('hex');

  // httpOnly so JS can't read it; SameSite=Lax so it survives the Tesla redirect back.
  res.setHeader(
    'Set-Cookie',
    `tesla_oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${
      process.env.NODE_ENV === 'production' ? '; Secure' : ''
    }`,
  );

  const url = buildAuthorizeUrl({ clientId, redirectUri, state });
  res.writeHead(302, { Location: url });
  res.end();
}
