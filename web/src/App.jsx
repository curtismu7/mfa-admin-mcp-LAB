import React, { useCallback, useEffect, useState } from "react";
import fs from "node:fs";
// Opened from Customer Agent LAB (UC-LEARN2 routes here): strip + header Back only, nothing preselected.
import ReturnLink from "./return-link/ReturnLink.jsx";
import * as api from "./api.js";
import WritesState from "./components/WritesState.jsx";
import ModeModal from "./mode-modal/ModeModal.jsx";
import VerifyMark from "./components/VerifyMark.jsx";
import TestResultModal from "./components/TestResultModal.jsx";
import Audit from "./pages/Audit.jsx";
import Connections from "./pages/Connections.jsx";
import Diagram from "./pages/Diagram.jsx";
import McpFirst from "./pages/McpFirst.jsx";
import Raw from "./pages/Raw.jsx";
import Stories from "./pages/Stories.jsx";
import Tool from "./pages/Tool.jsx";
import Tools from "./pages/Tools.jsx";
import { isMockConn } from "./lib/format.js";
import { PresentBar, PresentProvider, usePresent } from "./present/Present.jsx";
import TopMenu, { applyFontSize } from "./top-menu/TopMenu.jsx";
import TalkTrackDialog from "./talk-track/TalkTrackDialog.jsx";
import { pageTalkSteps } from "./story/StoryPanel";

const VERSION = (() => { try { return JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version || null; } catch { return null; } })();

// The Real-or-mock modal's lines (it replaced the long banner): what is simulated, what Live touches, and the one claim that is UNVERIFIED. Writes on or off, and the connection in use, stay on the page (WritesState).
export const MODE_LINES = {
  mock: "SIMULATED: an in-process mock of PingOne's hosted MCP server and authorization server answers on this machine; its tool catalog is an illustrative sample, not a recording, and write tools change only an in-memory fake tenant. In Mock the server refuses every saved Live connection, so nothing leaves this machine.",
  real: "LIVE, owner-run: calls go to the real server of the connection you use, with the credentials you saved, and nothing is simulated; writes stay blocked until you allow them for that connection. UNVERIFIED against a real tenant: whether the hosted PingOne server accepts a token from this lab's own sign-in application (docs/live-checks.md).",
};
const NAV = [["connections", "Connections"], ["tools", "Tools"], ["raw", "Raw JSON-RPC"], ["audit", "Audit"], ["mcp-first", "MCP first"], ["stories", "Stories"], ["diagram", "Diagram"]];
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* not remembered */ } },
};
const parseHash = () => { const [, page = "connections", rest = ""] = window.location.hash.replace(/^#/, "").split("/"); return { page, rest: decodeURIComponent(rest) }; };

export default function App() {
  return <PresentProvider><Shell /></PresentProvider>;
}

function Shell() {
  const { present, set: setPresent } = usePresent();
  const [talkOpen, setTalkOpen] = useState(false);
  const [fontStep, setFontStep] = useState(() => { const f = store.get("mfaadm.font"); return ["S", "M", "L"].includes(f) ? f : "M"; });
  useEffect(() => { applyFontSize(fontStep); store.set("mfaadm.font", fontStep); }, [fontStep]);
  const [route, setRoute] = useState(parseHash);
  const [conns, setConns] = useState([]);
  const [activeId, setActiveId] = useState(() => store.get("mfaadm.active"));
  const [tests, setTests] = useState({});
  const [testModal, setTestModal] = useState(null); // { id } — the connection whose test result shows in the modal
  const [testBusy, setTestBusy] = useState(null);
  const [ts, setTs] = useState({ id: null, tools: null, loading: false, error: "" });
  const [msg, setMsg] = useState("");
  const [now, setNow] = useState(Date.now());
  const [theme, setTheme] = useState(() => store.get("mfaadm.theme") || "system");
  const [info, setInfo] = useState(null); // GET /api/info; null = not known yet
  const [defaults, setDefaults] = useState({ envId: null, region: null, piFlowRedirectUri: null }); // the default environment from worker.env, to pre-fill forms, and the placeholder redirect URI
  const [mode, setModeState] = useState("mock");
  const [infoOk, setInfoOk] = useState(false); // true once /api/info answered: until then (and if it fails) the modal does not guess a mode
  const [refusal, setRefusal] = useState("");
  const [epoch, setEpoch] = useState(0); // bumped by Reset: remounts the page, so the diagram boxes and form fields start over
  const say = useCallback((m) => setMsg(m), []);
  const liveOk = Boolean(info?.live?.available);
  // The header toggle. Rule 19: the mode is server-side (POST /api/mode). Real is disabled with the server's reason
  // while the Live guards do not pass; a refused switch (409) is shown, and the page stays in Mock.
  const setMode = async (m) => {
    const target = m === "real" ? "live" : m;
    const source = target === "live" ? "real" : "mock";
    if (source === "real" && !liveOk) {
      const why = info?.live?.needs?.length ? info.live.needs.join(" ") : "The server did not say Live is available.";
      setRefusal(`Live is refused${info?.live?.failed?.length ? ` (${info.live.failed.join(", ")}). ${why} Nothing was sent; the page stays in Mock.` : ""} ${why}`.trim());
      return;
    }
    const r = await api.post("/api/mode", { source });
    if (!r.ok) { setRefusal(r.json?.message || "The mode switch was refused."); return; }
    setRefusal(""); setModeState(target);
  };

  useEffect(() => {
    api.get("/api/info").then((r) => {
      const i = r.ok ? r.json : { live: { available: false, failed: ["unreachable"], needs: [] } };
      setInfo(i);
      setInfoOk(r.ok);
      if (r.ok && i.source === "real") setModeState("live"); // the server's mode wins on load
    });
  }, []);
  useEffect(() => { const f = () => setRoute(parseHash()); window.addEventListener("hashchange", f); return () => window.removeEventListener("hashchange", f); }, []);
  useEffect(() => { if (theme === "system") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme; store.set("mfaadm.theme", theme); }, [theme]);

  const reload = useCallback(async () => { const r = await api.get("/api/connections"); if (r.ok) setConns(r.json.connections); return r.ok ? r.json.connections : []; }, []);
  const select = useCallback((id) => { setActiveId(id); store.set("mfaadm.active", id); }, []);
  // The mode decides which saved connections the page works with: Mock uses the in-process mock demo, Live uses the real servers. The server enforces it too (409 mock_mode, app.js).
  const modeConns = conns.filter((c) => (mode === "mock") === isMockConn(c));
  const active = modeConns.find((c) => c.id === activeId) || modeConns[0] || null;

  const runTest = useCallback(async (id, { modal = true } = {}) => {
    setTestBusy(id); say("Testing the connection…");
    const r = await api.post(`/api/connections/${id}/test`);
    const t = r.ok ? r.json : { ok: false, error: r.json?.error || "error", message: r.status === 401 ? "Sign in first (interactive connection)." : r.json?.message || "The test failed." };
    setTests((x) => ({ ...x, [id]: t }));
    setTestBusy(null);
    if (modal) setTestModal({ id }); // the result shows in the modal, not only in the live region; auto-runs pass modal:false
    say(t.ok ? `Connected: ${t.toolCount} tools.` : `Connection check failed: ${t.message}`);
    setTs((s) => (s.id === id ? { id: null, tools: null, loading: false, error: "" } : s));
    reload();
  }, [reload, say]);

  const loadTools = useCallback(async (id) => {
    setTs({ id, tools: null, loading: true, error: "" });
    const r = await api.get(`/api/connections/${id}/tools`);
    setTs({ id, tools: r.ok ? r.json.tools : [], loading: false, error: r.ok ? "" : r.status === 401 ? "Sign in first (interactive connection)." : r.json?.message || "Could not list tools." });
  }, []);

  useEffect(() => { api.get("/api/setup/defaults").then((r) => { if (r.ok) setDefaults({ envId: r.json.envId || null, region: r.json.region || null, piFlowRedirectUri: r.json.piFlowRedirectUri || null }); }); }, []);

  // First load.
  useEffect(() => {
    (async () => {
      const list = await reload();
      if (!list.some((c) => c.id === store.get("mfaadm.active"))) setActiveId(list[0]?.id ?? null);
      const want = list.some((c) => c.id === store.get("mfaadm.active")) ? store.get("mfaadm.active") : list[0]?.id;
      const offline = list.find((c) => c.id === want && c.offline && c.auth_status?.signedIn === true);
      if (offline) runTest(offline.id, { modal: false }); // a signed-in mock demo is safe to test on its own; one not signed in waits for its sign-in, a real server for the button
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Depends on the whole ts object, not its fields: a reset that lands in the same React batch as a finished load leaves ts.id at null before and after, and the list must still reload.
  useEffect(() => { if ((route.page === "tools" || route.page === "tool") && active && ts.id !== active.id && !ts.loading) loadTools(active.id); }, [route.page, active, ts, loadTools]);
  async function reset() {
    const r = await api.post("/api/reset");
    setEpoch((n) => n + 1); setTests({}); setTestModal(null); setTs({ id: null, tools: null, loading: false, error: "" });
    await reload();
    say(r.ok ? "Reset: audit history, tokens and the mock tenant cleared, writes turned off, diagram restored. Saved connections kept." : "Reset failed: could not reach the server.");
  }
  const expiry = active?.auth_status?.expiresAt;
  useEffect(() => { if (!expiry) return undefined; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [expiry]);

  const page = (() => {
    switch (route.page) {
      case "tools": return <Tools conn={active} tools={ts.id === active?.id ? ts.tools : null} loading={ts.loading} error={ts.error} test={active && tests[active.id]} testBusy={testBusy === active?.id} now={now} conns={modeConns} onPick={select} onReload={() => active && loadTools(active.id)} />;
      case "tool": return <Tool conn={active} tools={ts.id === active?.id ? ts.tools : null} name={route.rest} defaults={defaults} />;
      case "raw": return <Raw conn={active} />;
      case "audit": return <Audit />;
      case "mcp-first": return <McpFirst />;
      case "stories": return <Stories />;
      case "diagram": return <Diagram theme={theme} />;
      default: return (
        <>
          <Connections defaults={defaults} mode={mode} conns={modeConns} activeId={active?.id ?? null} onSelect={select} reload={reload} tests={tests} testBusy={testBusy} runTest={runTest} now={now} say={say} />
          <TestResultModal conn={testModal ? conns.find((c) => c.id === testModal.id) : null} test={testModal ? tests[testModal.id] : null} busy={testBusy === testModal?.id} onClose={() => setTestModal(null)} />
        </>
      );
    }
  })();

  return (
    <>
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}>Skip to content</a>
      <header className="top">
        <WritesState mode={mode} conn={active} />
        <ReturnLink app="mfa-admin-mcp" />
        <div className="top__bar">
          <h1 className="top__title">MFA Admin MCP LAB</h1>
          <div className="top__tools">
            <TopMenu
              mode={{ value: mode === "live" ? "real" : "mock", onChange: setMode, realAvailable: info ? liveOk : null, realHint: info?.live?.needs?.length ? `Live is refused (${(info.live.failed ?? []).join(", ")}). ${info.live.needs.join(" ")}` : undefined }}
              theme={{ value: theme, onChange: setTheme }}
              fontSize={{ value: fontStep, onChange: setFontStep }}
              present={{ active: present, onToggle: () => setPresent(!present) }}
              talkTrack={{ active: talkOpen, onToggle: () => setTalkOpen((v) => !v) }}
              shelfUrl="https://local.ping-devops.com:8443/"
              help={{ href: "https://github.com/curtismu7/mfa-admin-mcp-LAB#readme" }}
              version={VERSION}
              onReset={reset}
            >
              <ReturnLink app="mfa-admin-mcp" variant="header" />
              <VerifyMark id="mfa-admin-mcp" />
              <span className="chip" data-testid="mode">Mode: {mode}</span>
            </TopMenu>
          </div>
        </div>
        {refusal && <p className="notice" data-state="bad" role="alert" data-testid="refusal">{refusal}</p>}
        <nav className="top__nav" aria-label="Pages">
          {NAV.map(([id, label]) => <a key={id} className="top__link" href={`#/${id}`} aria-current={route.page === id || (id === "tools" && route.page === "tool") ? "page" : undefined}>{label}</a>)}
        </nav>
      </header>
      <PresentBar />
      <main id="main" tabIndex={-1} key={epoch}>{page}</main>
      <p className="visually-hidden" role="status" aria-live="polite" data-testid="live">{msg}</p>
      <footer className="foot">No accounts here: this app runs on your machine and holds your connections. UNVERIFIED claims are marked as such; see docs/references.md and docs/live-checks.md.</footer>
      <TalkTrackDialog isOpen={talkOpen} onClose={() => setTalkOpen(false)} talk={pageTalkSteps()} />
      <ModeModal mode={!infoOk ? null : mode === "live" ? "real" : "mock"} suppress={route.page === "stories"} lines={MODE_LINES} storageKey="mfaadm-mode" />

    </>
  );
}
