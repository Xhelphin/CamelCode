import { useState } from "react";
import { useStore, setState, getState } from "../app/store";
import { debugCmd, debugCurrent, selectFrame, stopRun, debugEvaluate, refreshWatches } from "../app/runner";
import { Icon } from "../ui/Icon";
import { VarTree } from "../ui/VarTree";
import { relative, basename } from "../app/paths";
import { openFile, setBreakpoints } from "../editor/manager";

export function DebugPanel() {
  const debug = useStore((s) => s.debug);
  const root = useStore((s) => s.root);
  const breakpoints = useStore((s) => s.breakpoints);
  const [expr, setExpr] = useState("");
  const [watch, setWatch] = useState("");
  const stopped = debug?.status === "stopped";
  const live = debug && debug.status !== "ended";
  const bpList = Object.entries(breakpoints).flatMap(([f, l]) => l.map((b) => ({ file: f, ...b })));

  const evaluate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expr.trim()) return;
    const r = await debugEvaluate(expr).catch((err) => ({ error: String(err) }));
    setState((s) => ({ debug: s.debug && { ...s.debug, console: [...s.debug.console, { input: expr, result: r.result, error: r.error }] } }));
    setExpr("");
  };
  const addWatch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!watch.trim()) return;
    setState((s) => ({ debug: s.debug && { ...s.debug, watches: [...s.debug.watches, { expr: watch }] } }));
    setWatch("");
    setTimeout(refreshWatches, 0);
  };

  return (
    <div className="debug-panel">
      <div className="panel-toolbar">
        <button className="icon-btn" title="Debug (start)" disabled={!!live} onClick={() => debugCurrent()}><Icon name="bug" /></button>
        <button className="icon-btn" title="Resume Program" disabled={!stopped} onClick={() => debugCmd("continue")}><Icon name="resume" /></button>
        <button className="icon-btn" title="Pause" disabled={debug?.status !== "running"} onClick={() => debugCmd("pause")}><Icon name="pause" /></button>
        <button className="icon-btn" title="Step Over" disabled={!stopped} onClick={() => debugCmd("next")}><Icon name="stepOver" /></button>
        <button className="icon-btn" title="Step Into" disabled={!stopped} onClick={() => debugCmd("stepIn")}><Icon name="stepInto" /></button>
        <button className="icon-btn" title="Step Out" disabled={!stopped} onClick={() => debugCmd("stepOut")}><Icon name="stepOut" /></button>
        <button className="icon-btn danger" title="Stop" disabled={!live} onClick={() => stopRun(debug?.session)}><Icon name="stop" /></button>
        <span className="debug-status">{debug ? { starting: "Starting…", running: "Running", stopped: "Paused", ended: "Finished" }[debug.status] : "Not debugging — set breakpoints in the gutter and press Debug"}</span>
        <div className="spacer" />
        <button className="link" onClick={() => setState({ bottomPanel: "run", activeRun: debug?.session ?? getState().activeRun })}>Console output</button>
      </div>
      <div className="debug-grid">
        <div className="debug-col frames">
          <div className="section-title">Frames</div>
          {debug?.frames.map((f, i) => (
            <div key={i} className={"frame-row" + (i === debug.selectedFrame ? " selected" : "")} onClick={() => selectFrame(i)}>
              <span className="frame-sub">{f.sub}</span>
              <span className="muted">{basename(f.file)}:{f.line}</span>
            </div>
          ))}
          {!debug?.frames.length && <div className="panel-empty small">{stopped ? "" : "Frames appear when paused"}</div>}
          <div className="section-title">Breakpoints</div>
          {bpList.map((b) => (
            <div key={b.file + b.line} className="frame-row">
              <span className="bp-dot" />
              <span onClick={() => openFile(b.file, { line: b.line })}>{relative(root, b.file)}:{b.line}{b.condition ? ` if ${b.condition}` : ""}</span>
              <button className="icon-btn tiny" onClick={() => setBreakpoints(b.file, (breakpoints[b.file] ?? []).filter((x) => x.line !== b.line))}><Icon name="close" size={10} /></button>
            </div>
          ))}
          {!bpList.length && <div className="panel-empty small">Click the gutter next to a line number to add one (Shift+click for a condition).</div>}
        </div>
        <div className="debug-col vars">
          <div className="section-title">Variables{debug?.scopes && " — " + (debug.frames[0]?.sub ?? "")}</div>
          {debug?.scopes ? (
            <>
              <VarTree nodes={debug.scopes.locals} />
              {debug.scopes.package.length > 0 && <><div className="sub-title">Package variables</div><VarTree nodes={debug.scopes.package} /></>}
              <div className="sub-title">Globals</div>
              <VarTree nodes={debug.scopes.globals} />
            </>
          ) : (
            <div className="panel-empty small">{stopped ? "Loading…" : ""}</div>
          )}
        </div>
        <div className="debug-col watches">
          <div className="section-title">Watches</div>
          {debug?.watches.map((w, i) => (
            <div key={i} className="watch-row">
              {w.result ? <VarTree nodes={[{ ...w.result, name: w.expr }]} /> : <div className="var-row"><span className="var-name">{w.expr}</span><span className="muted"> {w.error ?? "—"}</span></div>}
              <button className="icon-btn tiny" onClick={() => setState((s) => ({ debug: s.debug && { ...s.debug, watches: s.debug.watches.filter((_, j) => j !== i) } }))}><Icon name="close" size={10} /></button>
            </div>
          ))}
          <form onSubmit={addWatch}><input className="small-input" placeholder="Add watch expression" value={watch} onChange={(e) => setWatch(e.target.value)} /></form>
          <div className="section-title">Evaluate</div>
          <div className="eval-log">
            {debug?.console.map((c, i) => (
              <div key={i}>
                <div className="eval-in">› {c.input}</div>
                {c.error ? <div className="eval-err">{c.error}</div> : c.result && <VarTree nodes={[c.result]} />}
              </div>
            ))}
          </div>
          <form onSubmit={evaluate}><input className="small-input" disabled={!stopped} placeholder={stopped ? "Perl expression, e.g. $self->{name}" : "Pause to evaluate"} value={expr} onChange={(e) => setExpr(e.target.value)} /></form>
        </div>
      </div>
    </div>
  );
}
