// Tesla Fleet API helpers: OAuth token exchange/refresh + vehicle_data reads.
// Endpoints verified against the official Fleet API docs (step 2).
//
//   Authorize: https://auth.tesla.com/oauth2/v3/authorize
//   Token:     https://auth.tesla.com/oauth2/v3/token
//   Audience (North America Fleet API base): https://fleet-api.prd.na.vn.cloud.tesla.com
//
// `offline_access` MUST be in the requested scopes to receive a refresh_token.

export const TESLA_AUTH_BASE = 'https://auth.tesla.com/oauth2/v3';
export const FLEET_API_BASE = 'https://fleet-api.prd.na.vn.cloud.tesla.com';

// Scopes we ask the owner to consent to. offline_access -> refresh_token.
export const SCOPES = [
  'openid',
  'offline_access',
  'vehicle_device_data',
  'vehicle_location',
];

// Build the URL we redirect the owner to for login + consent.
export function buildAuthorizeUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: SCOPES.join(' '),
    state,
  });
  return `${TESLA_AUTH_BASE}/authorize?${params.toString()}`;
}

// Exchange an authorization code for access + refresh tokens.
export async function exchangeCodeForTokens({ code, clientId, clientSecret, redirectUri }) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    audience: FLEET_API_BASE,
  });
  return postToken(body);
}

// Exchange a refresh token for a fresh access token (and possibly a rotated refresh token).
export async function refreshAccessToken({ refreshToken, clientId }) {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: refreshToken,
  });
  return postToken(body);
}

async function postToken(body) {
  const res = await fetch(`${TESLA_AUTH_BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Tesla token request failed (${res.status}): ${text}`);
  }
  return JSON.parse(text); // { access_token, refresh_token, expires_in, token_type, ... }
}

// --- Fleet API data calls ------------------------------------------------

// List the vehicles on the account. Each item has { id, vehicle_id, vin,
// display_name, state: 'online'|'asleep'|'offline' }. The `id` is the tag used
// for subsequent vehicle_data calls.
export async function listVehicles(accessToken) {
  const res = await fetch(`${FLEET_API_BASE}/api/1/vehicles`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`listVehicles failed (${res.status}): ${text}`);
  return JSON.parse(text).response || [];
}

// Sentinel so callers can distinguish "car asleep/offline" from a real error.
export class VehicleNotAvailable extends Error {}

// Read drive_state (shift_state) + location (latitude/longitude). Location is
// gated behind the `vehicle_location` scope and the `location_data` endpoint.
// Endpoints are semicolon-delimited. Returns the `drive_state` object.
export async function getDriveState(accessToken, vehicleTag) {
  const endpoints = encodeURIComponent('location_data;drive_state');
  const url = `${FLEET_API_BASE}/api/1/vehicles/${vehicleTag}/vehicle_data?endpoints=${endpoints}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  const text = await res.text();
  // 408 = vehicle offline/asleep; Tesla also returns 'vehicle unavailable' messages.
  if (res.status === 408 || /unavailable|offline|asleep/i.test(text)) {
    throw new VehicleNotAvailable(`Vehicle not available (${res.status}): ${text}`);
  }
  if (!res.ok) throw new Error(`getDriveState failed (${res.status}): ${text}`);
  return JSON.parse(text).response?.drive_state || {};
}
