// Tenant setup: use a Management worker token (pasted once, never stored) to
// find or create the OAuth app the lab's interactive sign-in needs, and hand
// back the values for a saved connection. The worker talks to the Management API
// only; the saved connection is a user sign-in to the hosted MCP server.
//
// What the hosted PingOne MCP actually needs (from the family's measurements,
// demo_api_server/services/mcpPingOneHttpAdapter.js): an authorization-code +
// PKCE token minted in the SAME environment the endpoint serves; roles ride on
// the signed-in user, not the app. The sign-in is a native flow (pi.flow, rule 16),
// so the app must be PUBLIC (no secret; the family's confidential admin app cannot work).
// First choice: the environment's own "PingOne MCP Server" application, used as it is
// (measured live 2026-11-15: a public OIDC app, code + PKCE + refresh; signing in with it
// through pi.flow got the hosted MCP's full tool list, the lab's own app got only two).
// Setup never edits that app; it picks one of its registered loopback redirect URIs,
// because pi.flow still names a redirect URI that the app must register (nothing is
// served there). Fallback, when that app is missing or unusable: the lab's own app,
// NATIVE_APP, AUTHORIZATION_CODE + REFRESH_TOKEN, tokenEndpointAuthMethod NONE, PKCE
// S256_REQUIRED, response type CODE, no roles, no secret, with the placeholder
// redirect URI (PI_FLOW_REDIRECT_URI).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PI_FLOW_REDIRECT_URI } from './auth.js';
import { liveRefusal } from './config.js';
import { permit } from './netguard.js';
import { validEnvId, validRegion } from './urls.js';

// The Management worker for setup lives in a local file outside the repo
// (MFAADM_WORKER_ENV_FILE, default ~/.config/mfa-admin-mcp/worker.env):
// PINGONE_CLIENT_ID, PINGONE_CLIENT_SECRET, and optionally PINGONE_ENV_ID / PINGONE_REGION
// so the user does not type the environment id either. The secret is read per request and
// never stored, logged, or echoed. Its token is used ONLY for the PingOne Management API
// (find or create the sign-in application); it is never sent to the MCP server, which takes
// a user sign-in.
function parseWorkerEnvFile(env) {
  const file = env.MFAADM_WORKER_ENV_FILE || path.join(os.homedir(), '.config', 'mfa-admin-mcp', 'worker.env');
  let txt;
  try { txt = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const v = {};
  for (const line of txt.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) v[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return v;
}

// The default environment the UI pre-fills (Setup, Add connection, tool arguments): PINGONE_ENV_ID and PINGONE_REGION from the same
// file, or PINGONE_ENVIRONMENT_ID from the process env. Needs no client id or secret, and returns neither. A value that is not a
// valid environment id / verified region is dropped, so a typo in the file cannot reach a form.
export function workerDefaults(env = process.env) {
  const v = parseWorkerEnvFile(env) || {};
  const envId = v.PINGONE_ENV_ID || env.PINGONE_ENVIRONMENT_ID || '';
  const region = String(v.PINGONE_REGION || env.PINGONE_REGION || '').toLowerCase();
  return { envId: validEnvId(envId) ? envId : null, region: validRegion(region) ? region : null, piFlowRedirectUri: PI_FLOW_REDIRECT_URI };
}

export function readWorkerEnv(env = process.env) {
  const v = parseWorkerEnvFile(env);
  if (!v) return null;
  if (!v.PINGONE_CLIENT_ID || !v.PINGONE_CLIENT_SECRET) return null;
  return { clientId: v.PINGONE_CLIENT_ID, clientSecret: v.PINGONE_CLIENT_SECRET, envId: v.PINGONE_ENV_ID || null, region: (v.PINGONE_REGION || '').toLowerCase() || null };
}

// PingOne's rules for these two fields (measured 2026-11-15 on a real create): a name allows only letters, numbers, spaces, / . ' _ - (so no
// parentheses); a description refuses $ + < = > ^ ` | ~.
const APP_NAME = 'MFA Admin MCP LAB sign-in';
export const MCP_SERVER_APP = 'PingOne MCP Server';

const j = (r) => r.json().then((b) => ({ status: r.status, b }), () => ({ status: r.status, b: null }));

// The writable subset for a full PUT of an existing app (the API refuses to
// nullify fields like refreshTokenDuration, so PUT-backs carry the GET's own
// writable scalars and only replace redirectUris).
const writable = (app) => {
  // grantTypes and responseTypes MUST ride along: skipping them nullifies them on the server
  // (measured 2026-11-13: an app without its grants refuses response_type=code with
  // 'unsupported_response_type'). Only truly read-only/other-protocol fields are skipped.
  const skip = new Set(['id', 'environment', '_links', 'createdAt', 'updatedAt', 'oidcOptions', 'redirectUris', 'testClient', 'samlOptions', 'wsFedOptions', 'populations', 'billablePopulations']);
  const out = {};
  for (const [k, v] of Object.entries(app)) if (!skip.has(k)) out[k] = v;
  return out;
};

const bare = (u) => (typeof u === 'string' ? u : u?.url);
const upper = (xs) => (Array.isArray(xs) ? xs : []).map((x) => String(x).toUpperCase());
const loopback = (u) => { try { const x = new URL(u); return x.protocol === 'http:' && (x.hostname === '127.0.0.1' || x.hostname === 'localhost'); } catch { return false; } };

// The environment's "PingOne MCP Server" app, if it can carry this lab's sign-in as it is: enabled, public (token auth NONE),
// authorization code with response type CODE, and at least one http loopback redirect URI (127.0.0.1 preferred). Otherwise a reason.
export function pickMcpServerApp(apps) {
  const a = (apps || []).find((x) => x?.name === MCP_SERVER_APP);
  if (!a) return { why: `no application named "${MCP_SERVER_APP}"` };
  if (a.enabled === false) return { why: `"${MCP_SERVER_APP}" is disabled` };
  if (String(a.tokenEndpointAuthMethod || '').toUpperCase() !== 'NONE') return { why: `"${MCP_SERVER_APP}" is not a public client (token endpoint authentication is not None)` };
  if (!upper(a.grantTypes).includes('AUTHORIZATION_CODE') || !upper(a.responseTypes).includes('CODE')) return { why: `"${MCP_SERVER_APP}" does not allow the authorization code flow` };
  const uris = (a.redirectUris || []).map(bare).filter(loopback);
  const redirectUri = uris.find((u) => new URL(u).hostname === '127.0.0.1') || uris[0];
  if (!redirectUri) return { why: `"${MCP_SERVER_APP}" registers no http loopback redirect URI` };
  return { app: a, redirectUri };
}

const withPermit = async (host, fn) => { const r = permit(host); try { return await fn(); } finally { r(); } };

export function setupRouter(app, { fetchImpl = fetch, env = process.env, runMode = () => 'live' } = {}) {
  const refused = liveRefusal(env);
  // Check and apply reach the PingOne tenant (OIDC discovery, Management API): only in Live. In Mock they answer 409 before any permit or request.
  const inMock = (res) => (runMode() === 'live' ? false : res.status(409).json({ error: 'mock_mode', message: 'The lab is in Mock, so Setup does not reach your tenant. Switch to Real first. Nothing was sent.' }));
  app.get('/api/setup/defaults', (_req, res) => { res.set('Cache-Control', 'no-store'); res.json(workerDefaults(env)); });
  // Read-only: check what setup would find/create. No credential handling.
  app.post('/api/setup/check', async (req, res) => {
    if (inMock(res)) return;
    const w = readWorkerEnv(env);
    const region = String(req.body?.region || w?.region || 'com').toLowerCase().replace(/[^a-z]/g, '');
    const envId = String(req.body?.envId || w?.envId || '');
    if (!/^[0-9a-f-]{36}$/.test(envId)) return res.status(400).json({ error: 'bad_request', message: 'envId must be a PingOne environment id (a UUID)' });
    const api = `https://api.pingone.${region}/v1/environments/${envId}`;
    // Unauthenticated reachability probe: OIDC discovery needs no token (GET /environments does).
    const discovery = `https://auth.pingone.${region}/${envId}/as/.well-known/openid-configuration`;
    let probe;
    try { probe = await withPermit(`auth.pingone.${region}`, async () => j(await fetchImpl(discovery, { signal: AbortSignal.timeout(10_000) }))); } catch { probe = { status: 0, b: null }; }
    if (probe.status !== 200) return res.json({ ok: false, stage: 'environment', message: probe.status === 404 ? 'No such environment (or the region is wrong).' : probe.status === 0 ? 'The environment endpoint was unreachable (network).' : `The environment endpoint answered ${probe.status}. Check the region and the id.` });
    return res.json({ ok: true, environment: 'the environment', region, envId, redirectUri: PI_FLOW_REDIRECT_URI, workerEnv: Boolean(w) });
  });

  app.post('/api/setup/apply', async (req, res) => {
    if (inMock(res)) return;
    if (refused) return res.status(403).json({ error: 'live_refused', message: `Live is refused: ${refused.failed.join(', ')}.`, failed: refused.failed });
    const w = readWorkerEnv(env);
    const region = String(req.body?.region || w?.region || 'com').toLowerCase().replace(/[^a-z]/g, '');
    const envId = String(req.body?.envId || w?.envId || '');
    const workerId = String(req.body?.workerClientId || w?.clientId || '');
    const workerSecret = String(req.body?.workerClientSecret || w?.clientSecret || '');
    if (!/^[0-9a-f-]{36}$/.test(envId)) return res.status(400).json({ error: 'bad_request', message: 'envId must be a PingOne environment id (a UUID)' });
    if (!workerId || !workerSecret) return res.status(400).json({ error: 'bad_request', message: 'No Management worker found. Create ~/.config/mfa-admin-mcp/worker.env with PINGONE_CLIENT_ID and PINGONE_CLIENT_SECRET (and optionally PINGONE_ENV_ID and PINGONE_REGION), or paste the client id and secret here.' });
    const as = `https://auth.pingone.${region}/${envId}/as`;
    const api = `https://api.pingone.${region}/v1/environments/${envId}`;
    const basic = Buffer.from(`${workerId}:${workerSecret}`).toString('base64');
    let t;
    try {
      t = await withPermit(`auth.pingone.${region}`, async () => j(await fetchImpl(`${as}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${basic}` }, body: 'grant_type=client_credentials', signal: AbortSignal.timeout(10_000) })));
    } catch { t = { status: 0, b: null }; }
    if (t.status !== 200 || !t.b?.access_token) return res.status(401).json({ error: 'worker_refused', message: `The Management worker token was refused (${t.status}). Check the client id and secret, the region and the environment.` });
    const H = { 'content-type': 'application/json', authorization: `Bearer ${t.b.access_token}` };
    // Find our app by name:
    let apps;
    try { apps = await withPermit(`api.pingone.${region}`, async () => j(await fetchImpl(`${api}/applications?limit=100`, { headers: H, signal: AbortSignal.timeout(10_000) }))); } catch { apps = { status: 0, b: null }; }
    if (apps.status !== 200) return res.status(424).json({ error: 'api_error', message: `Listing applications failed (${apps.status}). The worker may lack a role that can read applications.` });
    const list = apps.b?._embedded?.applications || [];
    const mcp = pickMcpServerApp(list);
    if (mcp.app) {
      return res.json({
        ok: true, created: false, source: 'mcp-server-app', appName: mcp.app.name, clientId: mcp.app.id, redirectUri: mcp.redirectUri,
        connection: { kind: 'pingone', region, envId, auth: 'interactive', endpointStyle: 'mcp-host', clientId: mcp.app.id, redirectUri: mcp.redirectUri, label: 'PingOne hosted MCP (set up)' },
      });
    }
    let app = list.find((a) => a.name === APP_NAME);
    let created = false;
    if (!app) {
      const body = { name: APP_NAME, description: 'Interactive sign-in for the MFA Admin MCP LAB (PingOne native flow, pi.flow, authorization code with PKCE; roles ride on the signed-in user).', enabled: true, type: 'NATIVE_APP', protocol: 'OPENID_CONNECT', grantTypes: ['AUTHORIZATION_CODE', 'REFRESH_TOKEN'], responseTypes: ['CODE'], tokenEndpointAuthMethod: 'NONE', pkceEnforcement: 'S256_REQUIRED', redirectUris: [PI_FLOW_REDIRECT_URI] };
      const r = await withPermit(`api.pingone.${region}`, async () => j(await fetchImpl(`${api}/applications`, { method: 'POST', headers: H, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) }).catch(() => ({ status: 0, b: null }))));
      if (r.status !== 201) return res.status(424).json({ error: 'api_error', message: `Creating the sign-in application failed (${r.status}): ${r.b?.details?.map((d) => d.message).join('; ') || r.b?.message || 'unknown'}.` });
      app = r.b; created = true;
    } else if (!(app.redirectUris || []).map(bare).includes(PI_FLOW_REDIRECT_URI)) {
      // Register the redirect URI on the existing app: GET, merge, full PUT of the writable subset.
      const uris = (app.redirectUris || []).map(bare).concat(PI_FLOW_REDIRECT_URI);
      const r = await withPermit(`api.pingone.${region}`, async () => j(await fetchImpl(`${api}/applications/${app.id}`, { method: 'PUT', headers: H, body: JSON.stringify({ ...writable(app), redirectUris: uris }), signal: AbortSignal.timeout(10_000) }).catch(() => ({ status: 0, b: null }))));
      if (r.status !== 200) return res.status(424).json({ error: 'api_error', message: `Adding the redirect URI to "${app.name}" failed (${r.status}): ${r.b?.details?.map((d) => d.message).join('; ') || r.b?.message || 'unknown'}.` });
      app = r.b;
    }
    return res.json({
      ok: true, created, source: 'lab-app', why: mcp.why, appName: app.name, clientId: app.id, redirectUri: PI_FLOW_REDIRECT_URI,
      connection: { kind: 'pingone', region, envId, auth: 'interactive', endpointStyle: 'mcp-host', clientId: app.id, redirectUri: PI_FLOW_REDIRECT_URI, label: 'PingOne hosted MCP (set up)' },
    });
  });
}
