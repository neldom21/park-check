// GET /api/auth/callback?code=...&state=...
// Tesla redirects here after consent. We verify the CSRF state, exchange the
// code for tokens, and (step 2) display the refresh token once so it can be
// captured. Step 3 replaces the display with persistence to Supabase.

import { exchangeCodeForTokens } from '../../lib/tesla.js';
import { saveRefreshToken } from '../../lib/supabase.js';

function parseCookies(header = '') {
  return Object.fromEntries(
    header
      .split(';')
      .map((c) => c.trim().split('='))
      .filter(([k]) => k)
      .map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]),
  );
}

export default async function handler(req, res) {
  const { code, state, error, error_description } = req.query;

  if (error) {
    res.status(400).send(`Tesla returned an error: ${error} - ${error_description || ''}`);
    return;
  }
  if (!code) {
    res.status(400).send('Missing authorization code.');
    return;
  }

  const cookies = parseCookies(req.headers.cookie);
  if (!state || state !== cookies.tesla_oauth_state) {
    res.status(400).send('State mismatch — possible CSRF, or the state cookie expired. Try /api/auth/login again.');
    return;
  }

  try {
    const tokens = await exchangeCodeForTokens({
      code,
      clientId: process.env.TESLA_CLIENT_ID,
      clientSecret: process.env.TESLA_CLIENT_SECRET,
      redirectUri: process.env.TESLA_REDIRECT_URI,
    });

    if (!tokens.refresh_token) {
      res
        .status(500)
        .send('No refresh_token returned. Ensure the offline_access scope was granted. Response keys: ' +
          Object.keys(tokens).join(', '));
      return;
    }

    // Clear the state cookie.
    res.setHeader('Set-Cookie', 'tesla_oauth_state=; Path=/; HttpOnly; Max-Age=0');

    // Persist the (rotating) refresh token. The cron job reads + rotates this.
    await saveRefreshToken(tokens.refresh_token);

    res
      .status(200)
      .setHeader('Content-Type', 'text/html')
      .send(
        `<!DOCTYPE html><html><body style="font-family:system-ui;max-width:640px;margin:40px auto;padding:0 16px">
        <h1>✅ Tesla connected</h1>
        <p>Your refresh token is stored securely in Supabase. You can close this tab.</p>
        <p style="color:#666">Scopes: ${tokens.scope || '(not returned)'} · access token expires_in: ${tokens.expires_in}s</p>
        </body></html>`,
      );
  } catch (err) {
    console.error(err);
    res.status(500).send(`Token exchange failed: ${err.message}`);
  }
}
