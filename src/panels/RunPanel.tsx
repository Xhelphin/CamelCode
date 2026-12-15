import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, setState } from "../app/store";
import { api } from "../ipc/api";
import { rerun, stopRun } from "../app/runner";
import { Icon } from "../ui/Icon";
import { linkify } from "./OutputText";
import { splitCgi } from "./cgi";

export function RunPanel() {
  const runs = useStore((s) => s.runs);
  const activeRun = useStore((s) => s.activeRun);
  const run = runs.find((r) => r.id === activeRun) ?? runs[runs.length - 1];
  const [view, setView] = useState<"output" | "preview" | "headers">("output");
  const [input, setInput] = useState("");
  const outRef = useRef<HTMLPreElement>(null);

  const stdout = useMemo(() => (run ? run.output.filter((o) => o.stream === "stdout").map((o) => o.data).join("") : ""), [run]);
  const cgi = useMemo(() => (run?.cgi ? splitCgi(stdout) : null), [run, stdout]);

  useEffect(() => {
    const el = outRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
  });

  if (!run) return <div className="panel-empty">Nothing has been run yet. Use Run (▶) in the toolbar.</div>;
  const duration = run.exited && run.endedAt ? `${((run.endedAt - run.startedAt) / 1000).toFixed(2)}s` : "";

  return (
    <div className="run-panel">
      <div className="panel-toolbar">
        <div className="session-tabs">
          {runs.map((r) => (
            <button key={r.id} className={"session-tab" + (r.id === run.id ? " active" : "")} onClick={() => setState({ activeRun: r.id })}>
              <Icon name={r.debug ? "bug" : "play"} size={12} className={r.exited ? "" : "running"} /> {r.name}
            </button>
          ))}
        </div>
        <div className="spacer" />
        {run.cgi && (
          <div className="segmented">
            {(["output", "headers", "preview"] as const).map((v) => (
              <button key={v} className={view === v ? "active" : ""} onClick={() => setView(v)}>{v[0].toUpperCase() + v.slice(1)}</button>
            ))}
          </div>
        )}
        <button className="icon-btn" title="Rerun" onClick={() => rerun()}><Icon name="refresh" /></button>
        <button className="icon-btn danger" title="Stop" disabled={run.exited} onClick={() => stopRun(run.id)}><Icon name="stop" /></button>
        <button className="icon-btn" title="Clear finished sessions" onClick={() => setState((s) => ({ runs: s.runs.filter((r) => !r.exited) }))}><Icon name="trash" /></button>
      </div>
      {view === "preview" && cgi ? (
        <div className="cgi-preview">
          <div className="cgi-status">HTTP {cgi.status} · {cgi.headers.find(([k]) => /content-type/i.test(k))?.[1] ?? "no content type"}</div>
          <iframe title="CGI preview" sandbox="allow-same-origin" srcDoc={cgi.body} />
        </div>
      ) : view === "headers" && cgi ? (
        <div className="cgi-headers">
          <div className="cgi-status">Status: {cgi.status}</div>
          {!cgi.isCgi && <div className="warning-text">The script did not print a CGI header block (e.g. "Content-Type: text/html" followed by a blank line).</div>}
          <table>
            <tbody>
              {cgi.headers.map(([k, v], i) => (
                <tr key={i}><td>{k}</td><td>{v}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <pre className="output" ref={outRef}>
          <span className="cmdline">{[run.config.perl || "perl", ...run.config.perl_flags, run.config.script, ...run.config.args].join(" ")}{run.cgi ? `   [CGI ${run.config.cgi?.method ?? "GET"} ${run.config.cgi?.query ? "?" + run.config.cgi.query : ""}]` : ""}{"\n"}</span>
          {run.output.map((o, i) => (
            <span key={i} className={o.stream}>{linkify(o.data, run.config.cwd)}</span>
          ))}
          {run.exited && <span className={"exit " + (run.code === 0 ? "ok" : "fail")}>{`\nProcess finished with exit code ${run.code ?? "?"}${duration ? ` in ${duration}` : ""}\n`}</span>}
        </pre>
      )}
      {!run.exited && view === "output" && (
        <form className="stdin-row" onSubmit={(e) => { e.preventDefault(); api.runWriteStdin(run.id, input + "\n"); setInput(""); }}>
          <span className="muted">STDIN</span>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Type input for the running script and press Enter" />
        </form>
      )}
    </div>
  );
}
