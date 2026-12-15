// Run, debug and test orchestration (talks to run.rs / debug.rs / tests.rs).
import { api, listen, type RunConfig, type TestFileResult } from "../ipc/api";
import { getState, setState, notify, type RunSession } from "./store";
import { effectiveIncludes } from "./project";
import * as editor from "../editor/manager";
import { basename, dirname, join, isAbsolute, extname, samePath } from "./paths";
import { pluginEvents } from "../plugins/events";

export function emptyCgi() {
  return { method: "GET", query: "", body: "", content_type: "", cookie: "", path_info: "", headers: {}, remote_user: "" };
}

/** Resolve the selected run configuration (or the current file) into a full RunConfig. */
export function resolveRunConfig(forFile?: string): { name: string; config: RunConfig } | null {
  const st = getState();
  const selected = forFile ? undefined : st.runConfigs.find((r) => r.name === st.selectedRunConfig);
  const script = forFile ?? selected?.config.script ?? (st.active && !st.active.startsWith("diff:") ? st.active : null);
  if (!script) {
    notify("info", "Open a Perl script or create a run configuration first.");
    return null;
  }
  const base = selected?.config ?? {};
  const abs = (p: string) => (st.root && p && !isAbsolute(p) ? join(st.root, p) : p);
  const isCgi = base.mode ? base.mode === "cgi" : /\.cgi$/i.test(script) || /cgi-bin/.test(script);
  const config: RunConfig = {
    perl: st.settings["perl.path"],
    script: abs(script),
    args: base.args ?? [],
    perl_flags: base.perl_flags ?? [],
    includes: effectiveIncludes(),
    cwd: base.cwd ? abs(base.cwd) : dirname(abs(script)),
    env: base.env ?? {},
    mode: isCgi ? "cgi" : "script",
    cgi: isCgi ? { ...emptyCgi(), ...(base.cgi ?? {}) } : null,
    stdin: base.stdin ?? "",
  };
  return { name: selected?.name ?? basename(script), config };
}

function addSession(id: number, name: string, config: RunConfig, debug: boolean) {
  const session: RunSession = { id, name, output: [], exited: false, code: null, cgi: config.mode === "cgi", debug, startedAt: Date.now(), config };
  setState((s) => ({ runs: [...s.runs.filter((r) => !r.exited || s.runs.length < 8), session], activeRun: id, bottomPanel: debug ? "debug" : "run" }));
}

export async function runCurrent(forFile?: string) {
  await editor.saveAll();
  const r = resolveRunConfig(forFile);
  if (!r) return;
  if (!/^(pl|cgi|pm|t|psgi|fcgi|plx)$/.test(extname(r.config.script)) && !(getState().tabs.find((t) => t.path === r.config.script)?.language === "perl")) {
    notify("warning", `${basename(r.config.script)} doesn't look like a Perl script.`);
  }
  if (extname(r.config.script) === "t") return runTests([r.config.script]);
  try {
    const id = await api.runStart(r.config);
    addSession(id, r.name, r.config, false);
    pluginEvents.emit("runStarted", { id, config: r.config });
  } catch (e) {
    notify("error", String(e));
  }
}

export async function stopRun(id?: number | null) {
  const target = id ?? getState().activeRun;
  if (target == null) return;
  const dbg = getState().debug;
  if (dbg && dbg.session === target && dbg.status !== "ended") {
    await api.debugRequest(target, { cmd: "terminate" }).catch(() => {});
  }
  await api.runStop(target).catch(() => {});
}

export async function rerun() {
  const st = getState();
  const last = st.runs.find((r) => r.id === st.activeRun);
  if (!last) return runCurrent();
  await editor.saveAll();
  if (last.debug) return debugCurrent();
  const id = await api.runStart(last.config);
  addSession(id, last.name, last.config, false);
}

// ---------------------------------------------------------------------------- debugging

export async function debugCurrent(forFile?: string) {
  await editor.saveAll();
  const r = resolveRunConfig(forFile);
  if (!r) return;
  const bps = editor.currentBreakpoints();
  const launchBps: Record<string, { line: number; condition?: string | null }[]> = {};
  for (const [f, list] of Object.entries(bps)) if (list.length) launchBps[f] = list.map((b) => ({ line: b.line, condition: b.condition ?? null }));
  const stopOnEntry = Object.keys(launchBps).length === 0;
  setState({ debug: { session: -1, status: "starting", frames: [], selectedFrame: 0, scopes: null, watches: getState().debug?.watches ?? [], console: [] }, bottomPanel: "debug" });
  try {
    const id = await api.debugStart({ config: r.config, breakpoints: launchBps, stop_on_entry: stopOnEntry });
    addSession(id, r.name + " (debug)", r.config, true);
    setState((s) => ({ debug: s.debug ? { ...s.debug, session: id, status: s.debug.status === "stopped" ? "stopped" : "running" } : null }));
    if (stopOnEntry) setState({ statusMessage: "No breakpoints set – stopped on the first statement" });
  } catch (e) {
    setState({ debug: null });
    notify("error", String(e));
  }
}

export async function debugCmd(cmd: "continue" | "next" | "stepIn" | "stepOut" | "pause") {
  const d = getState().debug;
  if (!d || d.session < 0) return;
  if (cmd !== "pause" && d.status !== "stopped") return;
  if (cmd !== "pause") {
    setState((s) => ({ debug: s.debug && { ...s.debug, status: "running", scopes: null } }));
    editor.showDebugLine(null, null);
  }
  await api.debugRequest(d.session, { cmd }).catch((e) => notify("error", String(e)));
}

export async function debugEvaluate(expression: string) {
  const d = getState().debug;
  if (!d || d.status !== "stopped") return { error: "Not paused" };
  return api.debugRequest(d.session, { cmd: "evaluate", expression });
}

export async function refreshWatches() {
  const d = getState().debug;
  if (!d || d.status !== "stopped") return;
  const watches = await Promise.all(
    d.watches.map(async (w) => {
      const r = await debugEvaluate(w.expr).catch((e) => ({ error: String(e) }));
      return { expr: w.expr, result: r.result, error: r.error };
    }),
  );
  setState((s) => ({ debug: s.debug && { ...s.debug, watches } }));
}

export async function syncBreakpoints(path: string) {
  const d = getState().debug;
  if (!d || d.session < 0 || d.status === "ended") return;
  const bps = editor.currentBreakpoints()[path] ?? [];
  await api.debugRequest(d.session, { cmd: "setBreakpoints", file: path, breakpoints: bps.map((b) => ({ line: b.line, condition: b.condition ?? null })) }).catch(() => {});
}
pluginEvents.on("breakpointsChanged", ({ path }) => syncBreakpoints(path));

export function selectFrame(index: number) {
  const d = getState().debug;
  if (!d) return;
  const f = d.frames[index];
  setState({ debug: { ...d, selectedFrame: index } });
  if (f) {
    editor.openFile(f.file, { line: f.line, focus: false });
    editor.showDebugLine(f.file, f.line);
  }
  if (d.status === "stopped" && d.session >= 0) {
    api.debugRequest(d.session, { cmd: "variables", frame: index })
      .then((vars) => setState((s) => ({ debug: s.debug && s.debug.selectedFrame === index ? { ...s.debug, scopes: vars?.scopes ?? null } : s.debug })))
      .catch(() => {});
  }
}

// ---------------------------------------------------------------------------- tests

export async function runTests(files: string[] = []) {
  const st = getState();
  if (!st.root) return;
  await editor.saveAll();
  setState({ tests: { running: true, files: [], results: files.length ? st.tests.results.filter((r) => !files.some((f) => samePath(f, r.file))) : [] }, bottomPanel: "tests" });
  try {
    await api.testsRun({ perl: st.settings["perl.path"], includes: effectiveIncludes(), root: st.root, files });
  } catch (e) {
    notify("error", String(e));
  }
  setState((s) => ({ tests: { ...s.tests, running: false } }));
  const res = getState().tests.results;
  const failed = res.filter((r) => !r.passed).length;
  setState({ statusMessage: failed ? `Tests: ${failed} of ${res.length} files failed` : `Tests: all ${res.length} files passed` });
}

// ---------------------------------------------------------------------------- event wiring

export async function initRunnerEvents() {
  await listen<{ id: number; stream: string; data: string }>("run-output", (p) => {
    setState((s) => ({ runs: s.runs.map((r) => (r.id === p.id ? { ...r, output: [...r.output, { stream: p.stream, data: p.data }] } : r)) }));
  });
  await listen<{ id: number; code: number | null }>("run-exit", (p) => {
    setState((s) => ({ runs: s.runs.map((r) => (r.id === p.id ? { ...r, exited: true, code: p.code, endedAt: Date.now() } : r)) }));
    const d = getState().debug;
    if (d && d.session === p.id) {
      setState({ debug: { ...d, status: "ended", frames: [], scopes: null } });
      editor.showDebugLine(null, null);
      api.debugEnd(p.id).catch(() => {});
    }
    pluginEvents.emit("runExited", p);
  });
  await listen<any>("debug-event", async (ev) => {
    const d = getState().debug;
    if (!d) return;
    if (ev.event === "stopped") {
      setState({ debug: { ...d, session: ev.session, status: "stopped", frames: ev.frames, selectedFrame: 0, scopes: null }, bottomPanel: "debug" });
      await editor.openFile(ev.file, { line: ev.line });
      editor.showDebugLine(ev.file, ev.line);
      const vars = await api.debugRequest(ev.session, { cmd: "variables" }).catch(() => null);
      setState((s) => ({ debug: s.debug && { ...s.debug, scopes: vars?.scopes ?? null } }));
      refreshWatches();
    } else if (ev.event === "exited" || ev.event === "disconnected") {
      setState({ debug: { ...d, status: "ended", frames: [], scopes: null } });
      editor.showDebugLine(null, null);
    }
  });
  await listen<string[]>("test-started", (files) => setState((s) => ({ tests: { ...s.tests, files } })));
  await listen<TestFileResult>("test-file-done", (r) => setState((s) => ({ tests: { ...s.tests, results: [...s.tests.results.filter((x) => x.file !== r.file), r] } })));
  await listen<any>("cgi-server-log", (l) => setState((s) => ({ server: { ...s.server, log: [...s.server.log.slice(-499), l] } })));
}

export async function toggleCgiServer() {
  const st = getState();
  if (st.server.url) {
    await api.cgiServerStop();
    setState({ server: { ...st.server, url: null } });
    return;
  }
  if (!st.root) return;
  const doc = st.settings["cgi.docroot"];
  const docroot = doc ? (isAbsolute(doc) ? doc : join(st.root, doc)) : st.root;
  try {
    const url = await api.cgiServerStart({ perl: st.settings["perl.path"], includes: effectiveIncludes(), docroot, port: st.settings["cgi.serverPort"], env: {} });
    setState({ server: { ...st.server, url }, bottomPanel: "server" });
  } catch (e) {
    notify("error", `Could not start the CGI server: ${e}`);
  }
}
