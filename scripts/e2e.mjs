#!/usr/bin/env node
// Real-browser run of the BUILT app against in-process stubs only: the mock demo connection (an in-process mock of the
// hosted PingOne MCP server) and the mock authorization server behind its user sign-in (pi.flow, the page's own dialog). No real
// PingOne tenant is contacted: the server runs under a netguard that records any non-loopback attempt (asserted empty),
// and the browser's requests are checked to stay on loopback. Screenshots go to .data/e2e-screenshots (git-ignored).
//   npm run build && node scripts/e2e.mjs        (E2E_PORT, default 7816; a second server without the Live opt-in runs on E2E_PORT+1)
// Pattern from hostile-mcp scripts/e2e.mjs (same author).
import AxeBuilder from '@axe-core/playwright';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.data', 'e2e-screenshots');
// 7816+ may belong to other family labs (one port per app); probe upward for a free pair.
const portInUse = async (p) => { try { await fetch(`http://127.0.0.1:${p}/api/health`, { signal: AbortSignal.timeout(500) }); return true; } catch { return false; } };
let port = Number(process.env.E2E_PORT) || 7816;
while (await portInUse(port)) port += 2; // keep parity: the refused twin takes port+1
const base = `http://localhost:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failures++; };

if (!fs.existsSync(path.join(root, 'web', 'dist', 'index.html'))) { console.error('Run `npm run build` first.'); process.exit(2); }
// A tiny stub MCP server that serves the poisoned tool list (loopback only), for the scan flow.
const hostileTools = JSON.parse(fs.readFileSync(path.join(root, 'server', 'test', 'fixtures', 'hostile-tools.json'), 'utf8')).tools;
const hostileStub = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { const m = JSON.parse(b || '{}'); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: m.method === 'tools/list' ? { tools: hostileTools } : {} })); }); });
await new Promise((r) => hostileStub.listen(0, '127.0.0.1', r));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pingone-mcp-lab-e2e-'));
// STANDALONE_ENV points at a file that does not exist, so the run never reads the real shared settings file. Live is opted in for the
// first server only (the hostile-stub scan needs a saved Live connection to a loopback stub); the second server has no opt-in.
const missingEnv = path.join(dataDir, 'no-such.env');
const start = (p, extra, sub) => spawn(process.execPath, ['--import', './scripts/e2e-guard.mjs', 'server/src/index.js'], { cwd: root, env: { ...process.env, STANDALONE_ENV: missingEnv, PORT: String(p), MFAADM_DATA_DIR: path.join(dataDir, sub), E2E_GUARD_FILE: path.join(dataDir, `guard-${sub}.json`), ...extra }, stdio: 'ignore' }); // the guard file also marks the e2e harness, so ports outside the app's range are allowed
delete process.env.MFA_ADMIN_MCP_MODE;
const server = start(port, { MFA_ADMIN_MCP_MODE: 'live' }, 'data');
const refusedPort = port + 1;
const refusedServer = start(refusedPort, { MFAADM_BIND: '0.0.0.0' }, 'data-refused'); // refuses Live via the loopback-bind guard (no env opt-in any more)
for (const p of [port, refusedPort]) for (let i = 0; i < 40; i++) { try { if ((await fetch(`http://localhost:${p}/api/health`)).ok) break; } catch { /* not up yet */ } await sleep(250); }
fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM || undefined });
let page = null;
const external = []; const bodies = []; const errors = [];
try {
  // The Real-or-mock modal covers a fresh session (and holds focus), so this context starts with it dismissed for both modes; a second, fresh context below tests the modal itself.
  const predismiss = (c) => c.addInitScript(() => { try { sessionStorage.setItem('mfaadm-mode-seen-mock', '1'); sessionStorage.setItem('mfaadm-mode-seen-real', '1'); } catch { /* blocked */ } });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  await predismiss(ctx);
  page = await ctx.newPage();
  const shot = (name) => page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true });
  page.on('request', (r) => { const u = new URL(r.url()); if (!/^(localhost|127\.0\.0\.1)$/.test(u.hostname) && !/^(data|blob):/.test(r.url())) external.push(r.url()); });
  page.on('response', async (r) => { try { if (r.url().includes('/api/')) bodies.push(await r.text()); } catch { /* redirect or gone */ } });
  // The gate's own answers (401 interactive not signed in, 403 writes off / method refused, 409 confirm needed) log a browser console line by design.
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|409)\b/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  const go = async (h) => { await page.goto(`${base}/#/${h}`); await page.reload(); };
  const count = async () => Number((await page.getByTestId('tool-count').innerText()).trim());

  // Skip link, first load
  await go('connections');
  await page.getByRole('heading', { name: 'Connections' }).waitFor({ timeout: 60_000 }); // the SPA has hydrated
  await page.keyboard.press('Tab');
  check((await page.evaluate(() => document.activeElement.textContent)) === 'Skip to content', 'the first Tab stop is the skip link');
  await page.keyboard.press('Enter');
  check(await page.evaluate(() => document.activeElement.id) === 'main', 'the skip link moves focus to the main region');
  // Rule 19 default: Real if configured, else Mock. This server has the owner's Live opt-in, so the page opens in Live; switch to Mock.
  // The shared TopMenu renders the mode as a <select> (option "mock"), not a button.
  await page.getByTestId('mode').filter({ hasText: 'Mode: live' }).waitFor({ timeout: 60_000 });
  check((await page.getByTestId('in-use').count()) === 1 && (await page.getByTestId('banner').count()) === 0, 'with the Live opt-in the page opens in Live (rule 19 default), says which connection is in use, and has no banner');
  await page.getByTestId('mode-select').selectOption('mock');
  await page.getByTestId('mode').filter({ hasText: 'Mode: mock' }).waitFor();
  check((await page.getByTestId('banner').count()) === 0 && (await page.getByTestId('in-use').count()) === 0, 'in Mock there is no banner and no Live "in use" line');
  check((await page.getByTestId('mode').innerText()) === 'Mode: mock', 'the mode chip says Mode: mock');

  // A sign-in through the page's own dialog (pi.flow against the mock AS): the password and the code are filled in for the mock.
  const signInAs = async (username) => {
    await page.getByRole('button', { name: 'P1 login' }).last().click();
    await page.getByTestId('login-dialog').waitFor({ timeout: 8000 });
    await page.getByTestId('login-username').fill(username);
    await page.getByTestId('login-submit').click();
    await page.getByTestId('login-otp').waitFor({ timeout: 8000 });
    await page.getByTestId('login-submit').click(); // the mock code is filled in
    await page.getByTestId('login-dialog').waitFor({ state: 'detached', timeout: 8000 });
  };

  // (a) mock demo connection: a user sign-in, as mock.viewer first, (b) health card
  await page.getByRole('button', { name: 'Add mock demo (sign in)' }).click();
  await page.getByRole('button', { name: 'P1 login' }).waitFor();
  check((await page.getByTestId('identity').innerText()).includes('not signed in'), 'the new mock demo is not signed in and was not tested into an error');
  await page.getByRole('button', { name: 'P1 login' }).click();
  await page.getByTestId('login-dialog').waitFor({ timeout: 8000 });
  check((await page.getByTestId('login-mock').innerText()).includes('mock.viewer'), 'the sign-in dialog names the mock.viewer account');
  await page.getByTestId('login-cancel').click();
  await signInAs('mock.viewer');
  await page.getByTestId('tool-count').waitFor();
  check((await page.getByTestId('writes-state').innerText()).includes('Writes are off'), 'the page says writes are off');
  const viewerCount = await count();
  check(viewerCount === 23, `mock.viewer sees 23 read tools (saw ${viewerCount})`);
  check((await page.getByTestId('health-card').innerText()).includes('missing admin roles'), 'health card carries the role hint');
  check((await page.getByTestId('identity').innerText()).includes('signed in as mock-viewer-user'), 'identity shows who signed in (no token value)');
  check(/\d+m \d\ds/.test(await page.getByTestId('expiry').innerText()), 'token expiry countdown is shown');
  await shot('1-connections-light');

  // the header toggle exists on every page and Live is allowed on this server
  for (const p of ['connections', 'tools', 'raw', 'audit', 'mcp-first', 'stories', 'diagram']) {
    await go(p);
    check(await page.getByTestId('mode-select').count() === 1 && await page.getByTestId('mode-real').count() === 1 && (await page.getByTestId('writes-state').count()) === 1 && (await page.getByTestId('banner').count()) === 0, `the Mock / Real toggle and the writes state are on /${p}, and there is no banner`);
  }
  await go('connections');

  // (c) tools explorer, viewer
  await page.getByRole('link', { name: 'Tools', exact: true }).click();
  await page.getByRole('heading', { name: /^Applications/ }).waitFor();
  check((await page.getByTestId('class-badge').allInnerTexts()).every((t) => t === 'read'), 'viewer sees read tools only');
  check((await page.locator('a', { hasText: 'createUser' }).count()) === 0, 'no write tool is listed for the viewer');
  check(await page.getByRole('heading', { name: /^Policies/ }).count() === 1, 'Policies (FIDO/notification) group present');
  await page.getByLabel('Search').fill('fido');
  check(await page.locator('.tool').count() === 2, 'search narrows the list (viewer FIDO tools only)');
  await page.getByLabel('Search').fill('');
  await shot('2-tools-viewer');

  // the role is whoever signs in: sign out, sign in again as mock.admin
  await page.getByRole('link', { name: 'Connections' }).click();
  await page.getByRole('button', { name: /^Sign out/ }).click();
  await signInAs('mock.admin');
  await page.waitForFunction(() => { const n = Number(document.querySelector('[data-testid="tool-count"]')?.textContent); return n > 8 && n !== 18; });
  const adminCount = await count();
  check(adminCount === 47, `mock.admin sees 47 tools (saw ${adminCount})`);
  await page.getByRole('link', { name: 'Tools', exact: true }).click();
  await page.getByRole('heading', { name: /^Users/ }).waitFor();
  const badges = await page.getByTestId('class-badge').allInnerTexts();
  check(badges.includes('write') && badges.includes('destructive'), 'admin list shows write and destructive badges');
  check(await page.getByTestId('writes-off').count() === 1, 'the visible writes-are-off state is shown');
  check(await page.getByText(/unknown verb in the name, so treated as a write/).count() >= 1, 'an unknown verb is explained as treated-as-write');

  // (d) tool page, read
  await page.locator('a', { hasText: /^listUsers$/ }).click();
  const envVal = await page.getByLabel(/^environmentId/).inputValue();
  check(envVal === '11111111-2222-4333-8444-555555555555', 'environmentId is prefilled from the connection');
  await page.getByRole('button', { name: 'JSON' }).click();
  await page.getByLabel(/Arguments \(JSON object\)/).fill('{"environment_id":"x","bogus":1}');
  check((await page.getByTestId('warnings').innerText()).includes('snake_case'), 'snake_case parameter warning shown');
  await page.getByLabel(/Arguments \(JSON object\)/).fill('{"environmentId":"11111111-2222-4333-8444-555555555555"}');
  await page.getByRole('button', { name: 'Form' }).click();
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await page.getByTestId('call-view').waitFor();
  // The hybrid pane collapses a nested object into one section line; open the response's `result` section so its rows are visible (the old pane expanded everything).
  await page.getByTestId('call-response').locator('.jsec__head').first().click();
  const read = await page.getByTestId('call-view').innerText();
  check(read.includes('sample.user') && read.includes('tools/call') && !read.includes('"method"'), 'read call ran directly; request and response shown as a Form (the default view)');
  await page.getByTestId('call-view').getByRole('button', { name: 'JSON', exact: true }).first().click();
  check((await page.getByTestId('call-view').innerText()).includes('"method": "tools/call"'), 'the JSON view shows the exact request text');
  await shot('3-tool-read');

  // blocked write
  await page.goto(`${base}/#/tool/createUser`);
  await page.getByLabel(/^username/).fill('e2e.user');
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await page.getByRole('heading', { name: /Blocked: writes are off/ }).waitFor();
  check(await page.getByRole('dialog').count() === 0, 'a write with writes off is blocked, no dialog');
  await shot('4-write-blocked');

  // enable writes -> red banner -> confirm
  await page.getByRole('link', { name: 'Connections' }).click();
  await page.getByLabel(/Allow writes for this connection/).click();
  await page.getByText('WRITES ARE ENABLED').waitFor();
  await shot('5-writes-enabled');
  await page.goto(`${base}/#/tool/createUser`);
  await page.getByLabel(/^username/).fill('e2e.user');
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  const dlg = page.getByRole('dialog');
  await dlg.waitFor();
  check((await dlg.getByTestId('confirm-args').innerText()).includes('e2e.user'), 'confirm dialog shows the exact arguments');
  check(/^[0-9a-f]{64}$/.test((await dlg.getByTestId('confirm-hash').innerText()).trim()), 'confirm dialog shows the args hash');
  await shot('6-confirm-write');
  await dlg.getByRole('button', { name: /Confirm and send/ }).click();
  await page.getByTestId('call-view').getByText('e2e.user').first().waitFor();
  check(true, 'confirmed write ran against the fake tenant');

  // destructive typed confirm
  await page.goto(`${base}/#/tool/deleteUser`);
  await page.getByLabel(/^userId/).fill('u2');
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await dlg.waitFor();
  const del = dlg.getByRole('button', { name: /Delete: confirm/ });
  check(await del.isDisabled(), 'destructive confirm is disabled until the name is typed');
  await dlg.getByLabel(/Type/).fill('deleteUse');
  check(await del.isDisabled(), 'a partial name keeps it disabled');
  await dlg.getByLabel(/Type/).fill('deleteUser');
  await shot('7-confirm-destructive');
  await del.click();
  await page.getByTestId('call-view').getByText(/deleted/).first().waitFor();
  check(true, 'typed destructive confirm ran');

  // audit
  await page.getByRole('link', { name: 'Audit' }).click();
  await page.getByTestId('audit-row').first().waitFor();
  const audit = await page.locator('main').innerText();
  check(audit.includes('blocked:writes_disabled') && audit.includes('createUser') && audit.includes('deleteUser') && audit.includes('ok'), 'audit shows the blocked call, the write and the delete');
  await shot('8-audit');

  // scan: the mock is clean, a custom connection to a hostile stub is flagged
  await page.getByRole('link', { name: 'Tools', exact: true }).click();
  await page.getByRole('button', { name: "Scan this server's tools" }).click();
  await page.getByTestId('scan-summary').waitFor();
  check((await page.getByTestId('scan-summary').innerText()) === 'No findings', 'scan of the PingOne mock finds nothing');
  await shot('8a-scan-clean');
  await page.evaluate(async (url) => { await fetch('/api/connections', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'custom', label: 'hostile stub', url }) }); }, `http://127.0.0.1:${hostileStub.address().port}/mcp`);
  await page.getByRole('link', { name: 'Connections' }).click();
  await page.reload();
  await page.getByTestId('mode-select').selectOption('real');
  // The toggle POSTs /api/mode and then reloads the data, so wait for the switch to land before checking it.
  await page.getByTestId('mode').filter({ hasText: 'Mode: live' }).waitFor({ timeout: 10_000 }).catch(() => {});
  await page.locator('[data-testid="conn-card"]', { hasText: 'Mock demo' }).first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
  check((await page.getByTestId('mode').innerText()) === 'Mode: live' && (await page.getByTestId('in-use').count()) === 1, 'pressing Live (allowed here) shows Mode: live and the connection in use');
  check(await page.locator('[data-testid="conn-card"]', { hasText: 'Mock demo' }).count() === 0, 'in Live the mock demo is not listed');
  const useIt = async (card) => { const b = card.getByRole('button', { name: 'Use this connection' }); if (await b.count()) await b.click(); }; // the first connection of a mode is already in use
  await useIt(page.locator('[data-testid="conn-card"]', { hasText: 'hostile stub' }));
  check((await page.locator('[data-testid="conn-card"]', { hasText: 'hostile stub' }).getByRole('button', { name: 'In use' }).count()) === 1, 'the Live connection is in use');
  await page.getByRole('link', { name: 'Tools', exact: true }).click();
  await page.getByRole('button', { name: "Scan this server's tools" }).click();
  await page.getByTestId('scan-findings').waitFor();
  const flagged = await page.getByTestId('scan-result').innerText();
  check(/MT-HI-001/.test(flagged) && /MT-EX-001/.test(flagged) && /high/.test(flagged), 'scan of the hostile stub flags hidden instructions and an off-box default');
  check(await page.locator('[data-testid="scan-result"] img, [data-testid="scan-result"] important').count() === 0, 'poisoned text is shown as inert text');
  await shot('8b-scan-hostile');
  await page.getByTestId('mode-select').selectOption('mock');
  await page.getByTestId('mode').filter({ hasText: 'Mode: mock' }).waitFor({ timeout: 10_000 }).catch(() => {});
  check((await page.getByTestId('mode').innerText()) === 'Mode: mock', 'pressing Mock goes back');
  await page.getByRole('link', { name: 'Connections' }).click();
  await useIt(page.locator('[data-testid="conn-card"]', { hasText: /Mock demo|offline/i }).first());

  // raw console
  await page.getByRole('link', { name: 'Raw JSON-RPC' }).click();
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByTestId('call-view').getByText(/listApplications/).first().waitFor();
  await page.getByLabel(/^Method/).fill('tools/call');
  // Filling Method triggers an async fillFromTools() that rewrites the Params textarea; wait for its
  // status note so our params fill below lands after (and is not clobbered by) that rewrite.
  await page.getByRole('status').filter({ hasText: /filled with/i }).waitFor();
  await page.getByLabel(/Params/).fill('{"name":"deleteFidoPolicy","arguments":{"environmentId":"11111111-2222-4333-8444-555555555555","policyId":"f1"}}');
  await page.getByRole('button', { name: 'Send' }).click();
  await dlg.waitFor();
  check(true, 'raw tools/call goes through the confirm gate');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await page.getByLabel(/^Method/).fill('sampling/createMessage');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByRole('alert').getByText(/method_not_allowed/).waitFor();
  check(true, 'a non-free raw method is refused');
  await shot('9-raw');

  // MCP-first, stories, diagram
  await page.getByRole('link', { name: 'MCP first' }).click();
  await page.getByRole('heading', { name: /MCP first, Management API second/ }).waitFor();
  check(await page.getByText(/UNVERIFIED externally/).count() >= 1, 'MCP-first card labels itself UNVERIFIED externally');
  await page.getByRole('link', { name: 'Stories' }).click();
  await page.getByText('Why do I only see a short tool list?').waitFor();
  await page.getByLabel('Vertical').first().selectOption('banking');
  check((await page.locator('main').innerText()).includes('the bank'), 'banking pack re-skins the story');
  await shot('10-stories');
  await page.getByRole('link', { name: 'Diagram' }).click();
  await page.locator('.react-flow__node').first().waitFor();
  check(await page.locator('.react-flow__node').count() === 5, 'diagram has five boxes');
  const node = page.locator('.react-flow__node').nth(1);
  const before = await node.boundingBox();
  await page.mouse.move(before.x + 20, before.y + 20); await page.mouse.down(); await page.mouse.move(before.x + 20, before.y + 120, { steps: 8 }); await page.mouse.up();
  const after = await node.boundingBox();
  check(Math.abs(after.y - before.y) > 40, 'a box can be dragged');
  await page.getByLabel('Speed').selectOption('4');
  await page.getByRole('button', { name: 'Simulate' }).click();
  await page.getByTestId('caption').getByText(/Step 7 of 7/).waitFor({ timeout: 8000 });
  await shot('11-diagram');
  await page.locator('main').getByRole('button', { name: 'Reset', exact: true }).click();
  let reset = null; // Reset remounts the flow (positions and pan/zoom), so wait for the box to be laid out again
  for (let i = 0; i < 40; i++) { reset = await node.boundingBox().catch(() => null); if (reset && Math.abs(reset.y - before.y) < 6) break; await page.waitForTimeout(100); }
  check(!!reset && Math.abs(reset.y - before.y) < 6 && (await page.getByTestId('caption').innerText()).includes('Press Simulate'), 'Reset restores the box and the caption');
  await page.getByRole('button', { name: 'Present' }).click();
  check(await page.evaluate(() => document.documentElement.dataset.present) === '1', 'presenter mode turns on');
  await page.keyboard.press('Escape');

  // interactive login against the stub AS as a native flow (pi.flow): the page's own dialog, no redirect, no new page.
  // A second mock demo, so this one starts signed out (the first stays signed in as mock.admin).
  await page.getByRole('link', { name: 'Connections' }).click();
  await page.getByRole('button', { name: 'Add mock demo (sign in)' }).click();
  await page.getByRole('button', { name: 'P1 login' }).waitFor();
  await page.getByRole('button', { name: 'P1 login' }).click();
  await page.getByTestId('login-dialog').waitFor({ timeout: 8000 });
  check(await page.getByTestId('login-username').inputValue() === 'mock.admin', 'interactive: the dialog opens on the page with the mock account filled in');
  await page.getByTestId('login-password').fill('not-the-password');
  await page.getByTestId('login-submit').click();
  await page.getByTestId('login-error').waitFor({ timeout: 8000 });
  check(await page.getByTestId('login-password').inputValue() === '', 'a wrong password is refused and the field is emptied');
  await page.getByTestId('login-password').fill('mock-password');
  await page.getByTestId('login-submit').click();
  await page.getByTestId('login-otp').waitFor({ timeout: 8000 });
  await page.getByTestId('login-submit').click(); // the mock code is filled in
  await page.getByTestId('tool-count').waitFor({ timeout: 8000 });
  check((await page.getByTestId('identity').innerText()).includes('signed in as mock-admin-user'), 'interactive: signed in as <sub> after password and code');
  check(!page.url().includes('code=') && !page.url().includes('login='), 'no authorization code or callback query ever reaches the address bar (no redirect)');
  check((await page.locator('[data-testid="conn-card"]').last().innerText()).includes('Sign out'), 'a Sign out button replaces Sign in');
  await shot('12-interactive');
  await page.getByRole('button', { name: /^Sign out/ }).last().click();
  await page.getByRole('button', { name: 'P1 login' }).waitFor();
  check(true, 'logout clears the session (Sign in is offered again)');

  // the header Reset: audit cleared, connections kept
  await page.getByTestId('reset').click();
  await page.getByTestId('live').getByText(/^Reset:/).waitFor();
  await go('audit');
  check(await page.getByTestId('audit-row').count() === 0, 'Reset cleared the audit history');
  await go('connections');
  await page.locator('[data-testid="conn-card"]').first().waitFor(); // the list loads asynchronously after the reload
  check(await page.locator('[data-testid="conn-card"]').count() >= 1, 'Reset kept the saved connections');

  // a second server bound non-loopback: the Live (Real) button is disabled with the reason, and the page stays in Mock
  const refusedPage = await ctx.newPage(); // same context: already pre-dismissed
  const refusedBase = `http://localhost:${refusedPort}`;
  await refusedPage.goto(`${refusedBase}/#/connections`);
  await refusedPage.waitForFunction(() => document.querySelector('[data-testid="mode-real"]')?.title?.length > 0);
  const refusedTitle = (await refusedPage.getByTestId('mode-real').getAttribute('title')) || '';
  const refusedDisabled = await refusedPage.evaluate(() => document.querySelector('[data-testid="mode-real"]')?.disabled === true);
  await refusedPage.getByTestId('mode-select').selectOption('real').catch(() => {});
  await refusedPage.waitForTimeout(500);
  const refusedStaysMock = (await refusedPage.getByTestId('mode').innerText()) === 'Mode: mock';
  check(refusedDisabled && refusedTitle.includes('loopback-bind') && refusedStaysMock, 'bound non-loopback, Real (Live) is disabled with the reason and the page stays in Mock');
  const refusedInfo = await (await fetch(`${refusedBase}/api/info`)).json();
  const liveTry = await fetch(`${refusedBase}/api/connections`, { method: 'POST', headers: { 'content-type': 'application/json', origin: refusedBase }, body: JSON.stringify({ kind: 'custom', url: 'http://127.0.0.1:9/mcp' }) });
  check(refusedInfo.live.available === false && liveTry.status === 403, 'the API agrees: /api/info says Live is unavailable and a Live connection is refused (403)');
  await refusedPage.close();

  // the Real-or-mock modal, in a fresh session (nothing dismissed): REAL when the server is in Live, closes on Got it, no return on a reload, MOCK after a switch; no banner anywhere
  {
    const postMode = (source) => fetch(`${base}/api/mode`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ source }) });
    const before = (await (await fetch(`${base}/api/info`)).json()).source;
    let mctx = null;
    try {
      await postMode('real');
      mctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
      const mpage = await mctx.newPage();
      await mpage.goto(`${base}/#/connections`);
      await mpage.locator('[data-testid="mode-modal"][data-mode="real"]').waitFor({ timeout: 60_000 });
      const modal = mpage.getByTestId('mode-modal');
      check((await modal.innerText()).includes('REAL') && (await modal.innerText()).includes('UNVERIFIED against a real tenant') && (await mpage.getByTestId('banner').count()) === 0, 'a fresh session opens on the REAL modal (Live server) and has no banner');
      check(await mpage.evaluate(() => { const r = document.querySelector('[data-testid="mode-modal"]').getBoundingClientRect(); return Math.abs(r.left + r.width / 2 - innerWidth / 2) < 2 && r.left >= 0 && r.right <= innerWidth; }), 'the modal is centred and fits the 1280px viewport');
      await mpage.getByTestId('mode-modal-ok').click();
      check((await mpage.getByTestId('mode-modal').count()) === 0, 'Got it closes the modal');
      await mpage.reload(); await mpage.getByTestId('mode').waitFor();
      check((await mpage.getByTestId('mode-modal').count()) === 0, 'a reload in the same session does not show the modal again');
      await mpage.getByTestId('mode-select').selectOption('mock');
      await mpage.locator('[data-testid="mode-modal"][data-mode="mock"]').waitFor({ timeout: 10_000 });
      check((await mpage.getByTestId('mode-modal').innerText()).includes('not a recording') && (await mpage.getByTestId('mode-modal').innerText()).includes('nothing leaves this machine'), 'switching to Mock shows the MOCK modal, saying the catalog is a sample and nothing leaves the machine');
    } finally {
      if (mctx) await mctx.close().catch(() => {});
      await postMode(before === 'real' ? 'real' : 'mock');
    }
  }

  // a11y (axe) on each page, light then dark
  for (const p of ['connections', 'tools', 'audit', 'raw', 'mcp-first', 'stories', 'diagram']) {
    await go(p); await page.waitForTimeout(400);
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    check(r.violations.length === 0, `axe light /${p}: ${r.violations.map((v) => `${v.id}(${v.nodes.length})`).join(', ') || 'no violations'}`);
  }
  await page.getByLabel('Theme').selectOption('dark');
  for (const p of ['connections', 'tools', 'stories']) {
    await go(p); await page.waitForTimeout(400);
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    check(r.violations.length === 0, `axe dark /${p}: ${r.violations.map((v) => `${v.id}(${v.nodes.length})`).join(', ') || 'no violations'}`);
  }
  await go('connections'); await shot('13-connections-dark');
  await go('tools'); await shot('14-tools-dark');
  await page.getByLabel('Theme').selectOption('light');

  // narrow
  await page.setViewportSize({ width: 390, height: 800 });
  for (const p of ['connections', 'tools', 'audit', 'diagram']) {
    await go(p); await page.waitForTimeout(300);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `no horizontal page scroll at 390px on /${p}`);
    await shot(`15-narrow-${p}`);
  }

  // secrets and tokens never reached the browser; nothing left loopback
  const all = bodies.join('\n') + await page.content();
  check(!/mock-at-|mock-rt-|demo-secret/.test(all), 'no token or client secret in any API body or the page');
  check(external.length === 0, `the browser made no non-loopback request (${external.length})`);
  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
} catch (e) {
  console.error('E2E CRASHED:', e?.message || e);
  try {
    if (!page) throw new Error('no page');
    console.error('page url:', page.url());
    console.error('page body (first 900):', (await page.content()).slice(0, 900));
    await page.screenshot({ path: path.join(shots, 'crash.png'), fullPage: true }).catch(() => {});
    console.error('console errors so far:', JSON.stringify(errors).slice(0, 500));
    const h = await fetch(`${base}/api/health`); console.error('main health:', h.status, (await h.text()).slice(0, 200));
    const h2 = await fetch(`${base}/`); console.error('index:', h2.status, (await h2.text()).slice(0, 300));
    const h3 = await fetch(`${base}/assets/index-DG_SlVJj.js`, { method: 'HEAD' }); console.error('asset HEAD:', h3.status);
    console.error('asset via browser URL:', Boolean(await fetch(`${base}/mfa-admin-mcp/assets/index-DG_SlVJj.js`, { method: 'HEAD' }).then(r => r.status)));
  } catch (e2) { console.error('diagnostics failed:', e2?.message); }
  failures++;
} finally {
  await browser.close();
  server.kill('SIGTERM');
  refusedServer.kill('SIGTERM');
  hostileStub.close();
  await sleep(500);
}
for (const sub of ['data', 'data-refused']) {
  let attempts = ['guard file missing'];
  try { attempts = JSON.parse(fs.readFileSync(path.join(dataDir, `guard-${sub}.json`), 'utf8')); } catch { /* keep the marker */ }
  check(Array.isArray(attempts) && attempts.length === 0, `the ${sub} server made zero non-loopback connection attempts (${JSON.stringify(attempts)})`);
}
fs.rmSync(dataDir, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
