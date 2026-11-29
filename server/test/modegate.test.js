// The run mode gates every route that reaches a saved Live connection or the tenant (Setup): in Mock they answer 409 mock_mode before any
// netguard permit is granted and before any request; in Live they work as before. Runs under the REAL runtime netguard (src/netguard.js),
// so a permit that leaked, or a request that left, shows up as an attempt or as a call of the fetch spy.
import assert from 'node:assert/strict';
import test from 'node:test';
import { installNetguard, isAllowed } from '../src/netguard.js';
import { addSignedIn, ENV_ID, startApp } from './helpers.js';

const TOOLS = { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'listApplications', description: 'x', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] } };

test('Mock: every route that reaches a saved Live connection or the tenant answers 409 before any permit or request; Live works; back to Mock is refused again', async () => {
  const seen = []; // every call that reached fetchImpl, with whether its host was permitted at that moment
  const fetchImpl = async (url, init) => {
    const host = new URL(url).hostname;
    if (host === '127.0.0.1') return fetch(url, init); // the in-process mock, on loopback
    seen.push({ host, permitted: isAllowed(host) });
    return new Response(JSON.stringify(TOOLS), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const guard = installNetguard();
  const s = await startApp({ env: { MFA_ADMIN_MCP_MODE: 'mock' }, fetchImpl });
  try {
    assert.equal((await s.call('GET', '/api/info')).json.mode, 'mock');
    const custom = s.app.locals.store.create({ kind: 'custom', label: 'live custom', url: 'https://mcp.example/mcp' });
    const p1 = s.app.locals.store.create({ kind: 'pingone', region: 'com', envId: ENV_ID, clientId: 'native-1', auth: 'interactive' });
    const routes = (id) => [['GET', 'tools'], ['POST', 'test'], ['POST', 'scan'], ['POST', 'call', { tool: 'listApplications' }], ['POST', 'rpc', { method: 'tools/list' }], ['POST', 'suggest', { field: 'index' }],
      ['POST', 'login/start'], ['POST', 'login/step', { loginId: 'x', action: 'otp', otp: '123456' }], ['POST', 'record-tools']].map(([m, p, b]) => [m, `/api/connections/${id}/${p}`, m === 'GET' ? undefined : (b ?? {})]);
    const refused = async () => {
      for (const c of [custom, p1]) for (const [m, p, b] of routes(c.id)) {
        const r = await s.call(m, p, b);
        assert.equal(r.status, 409, `${p}: ${r.text}`); assert.equal(r.json.error, 'mock_mode', p);
      }
      for (const p of ['/api/setup/check', '/api/setup/apply']) {
        const r = await s.call('POST', p, { region: 'com', envId: ENV_ID, workerClientId: 'w', workerClientSecret: 's' });
        assert.equal(r.status, 409, `${p}: ${r.text}`); assert.equal(r.json.error, 'mock_mode', p);
      }
      assert.deepEqual(seen, [], 'no request reached fetch, so no permit was ever used');
      assert.deepEqual(guard.attempts, [], 'the real netguard recorded zero attempts');
      for (const h of ['mcp.example', 'auth.pingone.com', 'mcp.pingone.com', 'api.pingone.com']) assert.equal(isAllowed(h), false, `${h} holds no permit`);
    };
    await refused();
    // Local-only routes stay available in Mock, and the mock demo still works in full.
    assert.equal((await s.call('POST', `/api/connections/${custom.id}/settings`, { allowWrites: false })).status, 200);
    const m = await addSignedIn(s);
    assert.equal((await s.call('POST', `/api/connections/${m.id}/test`)).json.ok, true);
    assert.deepEqual(guard.attempts, []);

    // Live: the same connection works, under a permit for its own host only.
    assert.equal((await s.call('POST', '/api/mode', { source: 'real' })).json.source, 'real');
    const t = await s.call('POST', `/api/connections/${custom.id}/test`);
    assert.equal(t.status, 200, t.text); assert.equal(t.json.ok, true);
    assert.ok(seen.length > 0 && seen.every((x) => x.host === 'mcp.example' && x.permitted), 'Live holds a permit for the connection\'s own host while the call runs');
    assert.equal(isAllowed('mcp.example'), false, 'and gives it back');
    assert.deepEqual(guard.attempts, []);

    // Back to Mock: refused again, nothing more reaches fetch.
    seen.length = 0;
    assert.equal((await s.call('POST', '/api/mode', { source: 'mock' })).json.source, 'mock');
    await refused();
  } finally { await s.close(); guard.restore(); }
});
