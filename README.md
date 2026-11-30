# MFA Admin MCP LAB

A standalone lab for **PingOne's MFA administration MCP tool set** — administer MFA and FIDO policies, notification policies, sender and delivery settings (email, phone, WhatsApp) and OATH tokens through an AI assistant, instead of console pages or hand-written API scripts. Connects to the hosted PingOne MCP server (the admin plane) or any HTTP MCP server, lists its tools with a safety class, and calls them. Read-only by default. Mock by default; Live is owner-run.

Fork of [pingone-mcp-inspector-LAB](https://github.com/curtismu7/pingone-mcp-inspector-LAB), which was retired 2026-11-18 and merged into this lab: its 14 general-admin tools and its two stories live here (S03, S04). Same inspector machinery (safety classes, confirm gate, scan, audit, Mock/Live toggle); the tool catalog, area grouping and story content cover MFA administration plus the general-admin tool set.

Tier: Tester
Repo: https://github.com/curtismu7/mfa-admin-mcp-LAB
Catalog: D132

> **Nothing here has been run against a real PingOne tenant.** Everything below was run against in-process stubs only: a mock of PingOne's authorization server and hosted MCP server, and a stub poisoned server. The header has a **Mock / Live** toggle and shows the mode; **Live is gated by the loopback-bind guard only** (no env opt-in), and the page opens on a MOCK or REAL modal (the mode chip names the mode on every tab, presenter mode included). The owner-run checklist for a real tenant is [docs/live-checks.md](docs/live-checks.md).

## What is simulated

**Mock mode (the default, and the only mode that runs with no setup).** The mock demo talks to an in-process mock of PingOne's hosted MCP server and authorization server on this machine, with roles `viewer` and `admin` that gate the tool list. The tool catalog is an illustrative sample, not a recording, and its write tools change only an in-memory fake tenant. A stub poisoned server (in the tests and the e2e) exercises the scan. Nothing leaves this machine: a netguard refuses every non-loopback socket, DNS lookup, fetch and UDP send, and a test asserts zero attempts over a whole Mock session. The server also answers 409 `mock_mode` on every route that reaches a saved Live connection (and on Setup check and apply) while the run mode is Mock, before any permit or request, so a saved Live connection cannot be reached through the API either. The MOCK modal says the same.

**Live mode (owner-run).** The saved connection you use talks to a real server: your own PingOne environment (your own admin sign-in: PingOne's native flow, pi.flow, with authorization code + PKCE; the hosted MCP server takes a user sign-in, not a worker token, and the tools you see follow your admin roles) or any HTTP MCP server you name. Live acts on that server with the credentials you saved. Live is available from the header toggle with no setup (owner decision 2026-11-13: no env opt-in); the netguard lets a connection reach only its own hosts. Not run against a real tenant here: whether the hosted MCP server accepts a token from this lab's own sign-in application, the scopes and consent of the sign-in, and the tool count for a fully privileged administrator are UNVERIFIED.

Product source: the family demo's PingOne MCP integration (the `pingone-mcp` skill) and PingOne's early-access MFA administration release notes. Only ideas, tool names and endpoint shapes were taken; the code here shares nothing with the family demo.

## Install with one command

On a machine with Docker running (OrbStack or Docker Desktop) or Node 26 or newer:

```bash
curl -fsSL https://raw.githubusercontent.com/curtismu7/mfa-admin-mcp-LAB/main/install.sh | bash
```

It downloads this repo into `./mfa-admin-mcp-LAB` (no git needed). With Docker it builds and starts the container and waits for `/api/health`; without Docker it runs `npm ci && npm run build` and prints the `npm start` command. Then open `http://127.0.0.1:7815/`, which starts in Mock mode. Read [install.sh](install.sh) first if you prefer. Settings go on the `bash` side of the pipe: `HOST_PORT=7816` (Docker only), `MFAADM_DIR=<dir>`, `MFAADM_REF=<branch, tag or commit>`. Running it again updates the files in place and keeps saved connections.

In the Docker form the compose file mounts the optional `~/.config/mfa-admin-mcp/worker.env` (see Settings file). If that file is missing, Docker would create a directory in its place, so the installer creates an empty file there instead (mode 600); an empty file means "not configured".

## Run from a clone

Prerequisites: Node 26 or newer (`.nvmrc` says 26). Docker only for the Docker form.

```bash
git clone https://github.com/curtismu7/mfa-admin-mcp-LAB.git
cd mfa-admin-mcp-LAB
npm ci
npm run doctor      # node, mode, bind, data directory, port range, netguard self-test, free port
npm run build       # builds web/dist, which the server serves itself
npm start           # then open http://127.0.0.1:7815/
```

Mock mode needs no setup at all: no settings file, no account, no network. Open the page, press **Add mock demo (sign in)** on Connections, then **P1 login** and sign in as `mock.admin` (every tool) or `mock.viewer` (read tools only); the password and code are filled in. Then try Tools, Raw JSON-RPC, Audit, Stories and Diagram. With no connection saved yet, `GET /api/health` answers `needs-setup` (the app works; it just has nothing to show).

```bash
curl -s http://127.0.0.1:7815/api/health
curl -s http://127.0.0.1:7815/api/info
npm run smoke       # the mock demo end to end against the running app, then removes what it made
```

Development: `npm run dev` starts the API (`node --watch`) and the Vite dev server on `127.0.0.1:5202`, which proxies `/api`. `npm run e2e` drives headless Chromium against the built UI and in-process stubs (needs `npm run build` first and `npx playwright install chromium`; set `E2E_CHROMIUM` to a Chromium binary if the pinned Playwright build is missing).

## Settings file

All standalone apps read one settings file, `~/Development/.env` (mode 600). `STANDALONE_ENV=/path/to/file` overrides the path. This app reads it with `util.parseEnv`, only reads it (never writes it), and takes only the keys below; every other key in the file is ignored and never enters the server's environment. A bare `MODE` is never read.

| Key | Required | What it does |
| --- | --- | --- |
| `MFA_ADMIN_MCP_MODE` | optional | `mock` (the default) opens the page in Mock. `live` only changes the label of the mode the page opens in; Live is available from the header toggle either way. Anything else stops the server with an error. |
| `PINGONE_ENVIRONMENT_ID` | optional | Default environment id pre-filled in Setup and Add connection (Live only). Not a secret. |
| `PINGONE_REGION` | optional | Default region (`com`, `eu`, `asia`, `ca`) for the same preset. |

No admin or worker credential belongs in this file, and none is read from it. The saved connections (a PingOne connection holds no secret; a custom server's header value is write-only) live in the app's own owner-only folder (`.data`, or `MFAADM_DATA_DIR`; mode 700, files mode 600). The Setup card reads its Management worker's client id and secret from a separate local file outside the repo (`~/.config/mfa-admin-mcp/worker.env`, or `MFAADM_WORKER_ENV_FILE`; see `.env.example`); that worker calls the Management API only, to create the sign-in application, and never the MCP server. `.env.example` lists every environment variable; the old repo-level `.env` loader is gone. The port is not in the settings file: apps keep their port defaults in code. **Owner-approved exception (2026-11-14):** the rulebook asks for a per-app `.env` beside the compose file; this lab instead reads the shared settings file above (three non-secret keys) and the separate `worker.env` for the setup card's credentials.

## Ports, and what to do if the port is taken

Ports: mfa-admin-mcp listens on 7815 (set with PORT, default 7815).
Port for this app: 7815 (from the packed range 7800-7999; one port per app).

If the port is taken:
1. Find what is using it:
   lsof -iTCP:7815 -sTCP:LISTEN -n -P
2. If it is an old copy of this app, stop that process: kill <PID>.
3. If it is something else, stop it, or start this app on another port:
   PORT=<other port> npm start
4. Do not use 8080, 5173, 3000, 4000, 4400, 4510, 4600-4601, 18080, 19080 or 19090.
   Those are taken by other demos or other tools.

Other ports this app uses (dev only): the Vite dev server on 5202 (`VITE_PORT`), `npm run e2e` on 7816 (`E2E_PORT`), and the Docker host port `HOST_PORT` (default 7815). The in-process mock listens on an ephemeral loopback port, and the tests use ephemeral ports. The Vite dev server (5202) and the e2e port (7816) are ephemeral dev conveniences outside the app's declared port range; the published Docker port is 7815, loopback only.

## Mock and live modes

- The header has a **Mock / Live** toggle on every page (Connections, Tools, Raw JSON-RPC, Audit, MCP first, Stories, Diagram). It shows the mode as `Mode: mock` or `Mode: live`, and the page opens on a **MOCK** or **REAL** modal that says the same (once per mode per browser session; Got it closes it). Writes on or off, and in Live the connection in use, stay on the page under the header. Nothing about the mode is remembered: every load, reload and new tab opens in Mock, and Live is entered by pressing the toggle (when the server allows it).
- **Mock** shows the mock demo connections. Everything in this README runs in Mock.
- **Live** shows the saved real-server connections, the one-click presets and the "Add a connection" form. Pressing Live when it is refused changes nothing and sends no request: the page shows which guard failed and stays in Mock. Live is allowed only when every guard passes: the server is bound to loopback (no env opt-in; owner decision 2026-11-13). A non-loopback bind (`MFAADM_BIND`) passes the guard only inside the container image, which also sets `MFAADM_CONTAINER=1` (it is published on `127.0.0.1` only); on a host run, `MFAADM_BIND=0.0.0.0` with Live is refused as `loopback-bind`. `GET /api/info` lists the failing guards.
- A saved Live connection is refused with 403 `live_refused` on every network route while Live is refused, even if it is already in the file, and with 409 `mock_mode` while the run mode is Mock (also Setup check and apply). Deleting it, locking its writes and signing out stay available.
- Live connection rules: the server URL must be https (http only on loopback), carry no credentials and not be a literal private, link-local, shared (100.64.0.0/10) or benchmark (198.18.0.0/15) address, including the same IPv4 address written as an IPv6 literal (`[::ffff:10.0.0.1]`, NAT64 `[64:ff9b::a00:1]`, 6to4); a PingOne region must be `com`, `eu`, `asia` or `ca` unless you opt in to another suffix. Redirects are not followed and replies are size and time capped. Writes are off for every new connection; a write needs the confirm gate (exact arguments and their hash), and a destructive call needs the tool name typed.
- **Presenter mode** (press `P`, or the Present button; `Esc` leaves it). It enlarges the text and shows a presenter bar. The toggle, the mode chip and the writes state stay.
- **Reset** (header "Reset session") calls `POST /api/reset` and puts the page back to its start, including the diagram boxes.
- The theme picker (Auto / Light / Dark) only sets `data-theme`; the shared stylesheet does the rest.

## Health, doctor and reset

```bash
npm run doctor   # node 26, mode, data directory, bind, port range, netguard self-test, free port
npm run reset    # POST /api/reset on the running app
npm run smoke    # health, info, the mock demo end to end, Reset, against the running app
```

`GET /api/health` answers `demo-health/1` (`{ schema, at, state, runtime, demo: { id, name, version } }`), public, GET only, no detail; `runtime` is `offline` unless a Live connection is saved. `npm run doctor` prints one line per check and exits 1 on a failure. Reset clears the audit history, every token and half-finished sign-in, turns writes off on every connection and puts the mock's fake tenant back. It keeps the saved connections and their secrets (they are saved settings). The UI Reset also puts the diagram boxes back, which a script cannot do in a browser tab.

## Docker (optional)

```bash
HOST_PORT=7815 docker compose up --build -d    # OrbStack, never Docker Desktop
curl -s http://127.0.0.1:7815/api/health
docker compose down
```

The container publishes on `127.0.0.1` only (a test pins it), runs as the non-root `node` user with a read-only root filesystem, all capabilities dropped and a `/data` volume for the saved connections. The server binds `0.0.0.0` inside it only because `MFAADM_BIND` is set in the image, and `MFAADM_CONTAINER=1` (also set by the image) is what lets Live accept that bind. Live is available in the container from the header toggle (the image's `MFAADM_CONTAINER=1` is what lets the container's bind pass the guard). For the interactive sign-in (Live), register `http://localhost:<HOST_PORT>/api/oauth/callback` on your OAuth application: the app refuses a redirect URI whose port differs from the port the page is served on. Check a running instance by content with `npm run verify-running -- http://localhost:7815 [--container <name>]` (mock stub only).

## Tests

```bash
npm test      # server (node:test, glob), web (vitest) and the script tests (node --test scripts/*.test.mjs)
```

On Node 26, with the counts from the last run in this repo: 119 server tests (node:test), 100 web tests (vitest) and 40 script tests (node:test), 259 in all, all passing. The Learning Hub pack is also checked against the hub's current schema (`content-pack.json` validates against `docs/content-pack.schema.json`, a copy of the kit's schema). Nothing in `npm test` reaches a real tenant: the server tests run under a recorder that fails a file on any non-loopback attempt.

## Troubleshooting

- **The port is taken, or "refusing to start: port-range".** See "Ports, and what to do if the port is taken". `PORT` must be 7815 (override only to dodge a running copy; the published Docker port stays 7815).
- **`GET /` answers a JSON 404.** The UI is not built. Run `npm run build`, then restart.
- **Pressing Live shows a refusal message.** That is the designed behaviour when a guard fails (a non-loopback bind on a host run, without the container opt-in): the page stays in Mock and no request is sent.
- **A Live connection answers 403 `live_refused`.** Same cause. It was saved while Live was allowed; set the key again, or delete the connection.
- **The browser console shows 4xx lines after you press Test, Call or Sign in.** The gate's deliberate refusals (writes off, confirm needed, not signed in) are real HTTP 4xx answers, and the browser logs them. They are not errors. See "Safety notes" for the list.
- **Sign-in says "did not open a sign-in flow", or the token request fails with `invalid_client`.** The OAuth application must be a public native application (authorization code + PKCE, token endpoint authentication None) and the connection's redirect URI must be one that application registers (the placeholder shown on the Add a connection form, or one of its own). An application that needs a client secret (such as an admin sign-in app shared with another demo) cannot be used. Run Set up hosted PingOne MCP: it uses the environment's "PingOne MCP Server" application when that is public, and otherwise creates one. The lab serves no callback, so nothing about your port or proxy matters for sign-in.

## Ownership

- Owner: the Ping demo-family owner (this repo is part of the `-LAB` family under the owner's `curtismu7` account).
- License: MIT, see `LICENSE`.
- Found a problem? Open an issue on the repo.

## What it does

- Connection kinds: `pingone` (region, your environment id, your admin sign-in; the endpoint shape defaults to the documented `mcp.pingone.<region>/admin/<envId>/mcp`, the `api.pingone` shape stays selectable), `custom` (URL plus optional header), and a Raw JSON-RPC console on any connection. In Mock the only connection is the mock demo, signed in as `mock.admin` or `mock.viewer` (the role rides on the account, as on a real tenant).
- Auth: the hosted PingOne MCP server takes a user sign-in (owner statement and Ping's MCP docs, 2026-11-15), so there is no worker (`client_credentials`) option; a create that asks for one is refused, and a worker connection saved by an older build is listed but refused on every call. Sign-in: PingOne's native flow (`response_mode=pi.flow`, authorization code + PKCE S256 + nonce), using your public native application's client id, and naming the MCP URL as the resource (RFC 8707). An optional login hint (a saved username) is sent as `login_hint` and pre-fills the username. This app shows the sign-in form itself (username and password, then a device choice and a one-time code when PingOne asks), drives the flow at PingOne and redeems the code with no client secret; there is no redirect and no callback. The password and code pass through this app's server and are never stored or logged. A sign-on policy that needs a passkey or an external sign-in is refused with the reason; there is no redirect fallback. The app itself has no accounts.
- Every tool is classed read, write or destructive ([docs/classification.md](docs/classification.md)). Write and destructive calls are blocked until you turn on "allow writes" for the connection, then need `{confirm:true, argsHash}` for the exact arguments, and destructive ones also need the tool name typed. Every call is appended to a redacted audit log.
- Scan: "Scan this server's tools" (Tools page, `POST /api/connections/:id/scan`) runs the `mcp-tools` metadata rules over the tool list of any connection. It reads `tools/list` only and reports; it blocks nothing. A clean scan is not proof of safety.
- Tokens and client secrets stay server-side; the API shows `set` or `signed in as <sub>`.
- Diagram: a ReactFlow diagram (movable boxes, Simulate, Reset, speed) of the path from your browser through this app, the token endpoint and the hosted MCP server to the admin API, for the admin sign-in. The diagram is diagram-studio/1 data in `server/diagrams/` (`interactive.json`). The server checks it with a copy of the studio's validator when it starts (an invalid file stops it, and `npm run doctor` says so), serves the list at `GET /api/diagrams` and each file at `GET /api/diagrams/:name` (a fixed name list; any other name is a JSON 404 that does not echo it), and the page fetches the diagram by name. The Docker image copies `server/diagrams`.
- Stories: two talk tracks (S01 a short tool list, S02 a write needs a second look) with three vertical packs, shown on the Tools, Tool and Stories pages. The presenter script is [docs/talk-track.md](docs/talk-track.md), generated from them.

Safety notes: loopback bind (refused otherwise unless `MFAADM_BIND` is set), Host check, same-origin writes. A tenant's own tool results are shown as data; only this tool's own secrets are scrubbed from them. A `readOnlyHint:true` annotation is not honoured when the tool name starts with or contains a write or destructive verb, nor when the name has no recognised verb at all (unknown stays write). The deliberate 4xx answers are `live_refused` (403), `writes_disabled` (403), `method_not_allowed` (403), `confirm_required` and `args_hash_mismatch` (409), `typed_name_required` (409), `worker_unsupported` (409, a worker connection saved by an older build) and `login_required` (401). An upstream failure (the MCP server, the token endpoint, the sign-in flow, the Management API) answers `424` with its reason in the body, never 502/503/504: the lab proxy replaces those with its own page, which would hide the reason. The hosted PingOne MCP server takes a user sign-in, not a worker (client_credentials) token (owner statement and Ping's MCP docs, recorded in docs/live-checks.md item 2), so the lab has no worker path to it. Unverified against a real tenant, by design of this build: the exact scopes and consent behaviour of the sign-in, the tool count for a fully privileged administrator, and whether the hosted MCP server accepts a token from this lab's own public sign-in application (docs/live-checks.md item 3).

## Known gaps and not done

- **The diagram viewer is this app's own.** Rule 17 is met in the data, not by embedding the studio's viewer: the boxes and arrows are diagram-studio/1 files, but `web/src/pages/Diagram.jsx` draws them with its own ReactFlow box (the studio's live-trace and custom-node viewer is not shared). Each arrow may carry an optional `handles` hint (which side slot it leaves and enters by); the studio's validator ignores it, and the page falls back to the sides that face each other without it. The data's groups are not used for colour: every box looks the same, as before.
- **Live was not run against a real tenant** in this repo (see the top of this file). Live is gated, not removed: the connection form, presets and the interactive sign-in are the old code. "Every page has a real and a mock version" is met by the toggle; Live is gated by the loopback-bind guard only (owner decision 2026-11-13: no env opt-in).
- **The SE k8s mock build is deferred (owner, 2026-10-31).** Docker is the only packaged form; there are no manifests or deploy scripts.
- **No per-workspace isolation.** Tester tier does not require it.
- **The Setup card's Management worker reads a local credentials file** (`worker.env`, outside the repo and outside the shared settings file; Management API only, never the MCP server). The rulebook keeps worker credentials in a per-app `.env` or the shared provisioning file; the owner approved this lab's two file locations as an exception on 2026-11-14 (see Settings file above).
- **The interactive sign-in is pi.flow** (PingOne's native flow), as the pi.flow-only login rule (rule 16) requires. The redirect login the lab shipped with, and the owner waiver that covered it, are gone.
- **Catalog id D132** matches the shelf catalog row added alongside the registry entry (demo-shelf-LAB PR #60).
- **`npm run e2e` and the Playwright proof** are not part of `npm test` or CI.

## Docs

[security.md](docs/security.md) (each rule and the test that enforces it), [architecture.md](docs/architecture.md), [classification.md](docs/classification.md), [live-checks.md](docs/live-checks.md), [references.md](docs/references.md), [talk-track.md](docs/talk-track.md), [CHANGELOG.md](CHANGELOG.md).

## Packaging files

`content-pack.json` is the Learning Hub pack (`demo-content-pack/1`), generated by `npm run content-pack` (it also validates; do not hand-edit it). `docs/shelf-entry.json` is the Demo Shelf registry entry (port 7815, catalog id `D132`, a relative `composeFile`); `scripts/lib/shelf-registry-rules.mjs` is a copy of the shelf's validation rules, tested against the entry.

## Layout

```
server/src/     the app (see docs/architecture.md)
server/test/    node:test suites (glob), ephemeral ports
web/            React + Vite UI (vitest + testing-library tests); styles/standalone-ui.css is the vendored shared stylesheet
scripts/        doctor, reset, smoke, e2e, verify-running, content-pack and talk-track builders, compose/docs/repo/shelf/hooks tests
docs/           architecture, security, classification, live-checks, references, talk-track, schema, shelf entry
content/        terms.json, the source of the pack's glossary
Dockerfile, docker-compose.yml   loopback-only publish (OrbStack: HOST_PORT=7815 docker compose up --build -d)
```
