import { useState } from "react";
import { useStore, setState, getState } from "../app/store";
import type { RunConfigEntry } from "../app/store";
import { saveRunConfigs } from "../app/project";
import { emptyCgi } from "../app/runner";
import { relative } from "../app/paths";

const blank = (script: string): RunConfigEntry => ({ name: "New configuration", config: { script, args: [], perl_flags: [], cwd: "", env: {}, mode: /\.cgi$/.test(script) ? "cgi" : "script", cgi: emptyCgi(), stdin: "" } });

export function RunConfigsDialog() {
  const configs = useStore((s) => s.runConfigs);
  const root = useStore((s) => s.root);
  const [list, setList] = useState<RunConfigEntry[]>(() => JSON.parse(JSON.stringify(configs)));
  const [sel, setSel] = useState(0);
  const cur = list[sel];
  const update = (patch: Partial<RunConfigEntry["config"]>) => setList(list.map((c, i) => (i === sel ? { ...c, config: { ...c.config, ...patch } } : c)));
  const updateCgi = (patch: any) => update({ cgi: { ...emptyCgi(), ...(cur.config.cgi ?? {}), ...patch } });
  const save = () => {
    const names = new Set<string>();
    const fixed = list.map((c) => {
      let n = c.name.trim() || "Unnamed";
      while (names.has(n)) n += " (copy)";
      names.add(n);
      return { ...c, name: n };
    });
    setState({ runConfigs: fixed, dialog: null, selectedRunConfig: fixed.some((c) => c.name === getState().selectedRunConfig) ? getState().selectedRunConfig : fixed[0]?.name ?? "" });
    saveRunConfigs();
  };
  const active = getState().active;
  return (
    <div className="overlay" onMouseDown={() => setState({ dialog: null })}>
      <div className="settings-dialog run-configs" onMouseDown={(e) => e.stopPropagation()}>
        <div className="settings-nav">
          <div className="dialog-title">Run Configurations</div>
          {list.map((c, i) => (
            <div key={i} className={"nav-item" + (i === sel ? " active" : "")} onClick={() => setSel(i)}>{c.name}</div>
          ))}
          <button className="link" onClick={() => { setList([...list, blank(active && !active.startsWith("diff:") ? relative(root, active) : "")]); setSel(list.length); }}>+ Add configuration</button>
        </div>
        <div className="settings-body">
          {!cur ? <div className="panel-empty">No configurations. "Current File" is always available from the toolbar.</div> : (
            <>
              <div className="form-grid">
                <label>Name</label><input value={cur.name} onChange={(e) => setList(list.map((c, i) => (i === sel ? { ...c, name: e.target.value } : c)))} />
                <label>Script</label><input value={cur.config.script ?? ""} placeholder="cgi-bin/app.cgi (relative to project)" onChange={(e) => update({ script: e.target.value })} />
                <label>Arguments</label><input value={(cur.config.args ?? []).join(" ")} placeholder="--verbose input.txt" onChange={(e) => update({ args: e.target.value.split(/\s+/).filter(Boolean) })} />
                <label>Perl flags</label><input value={(cur.config.perl_flags ?? []).join(" ")} placeholder="-w -T -Mstrict" onChange={(e) => update({ perl_flags: e.target.value.split(/\s+/).filter(Boolean) })} />
                <label>Working directory</label><input value={cur.config.cwd ?? ""} placeholder="Script's directory" onChange={(e) => update({ cwd: e.target.value })} />
                <label>Environment</label>
                <textarea rows={3} value={Object.entries(cur.config.env ?? {}).map(([k, v]) => `${k}=${v}`).join("\n")} placeholder="NAME=value per line" onChange={(e) => update({ env: Object.fromEntries(e.target.value.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1)])) })} />
                <label>Mode</label>
                <select value={cur.config.mode ?? "script"} onChange={(e) => update({ mode: e.target.value as any })}>
                  <option value="script">Script</option>
                  <option value="cgi">CGI request (emulated)</option>
                </select>
                {cur.config.mode !== "cgi" && (<><label>STDIN</label><textarea rows={3} value={cur.config.stdin ?? ""} onChange={(e) => update({ stdin: e.target.value })} /></>)}
              </div>
              {cur.config.mode === "cgi" && (
                <fieldset>
                  <legend>CGI request</legend>
                  <div className="form-grid">
                    <label>Method</label>
                    <select value={cur.config.cgi?.method ?? "GET"} onChange={(e) => updateCgi({ method: e.target.value })}>{["GET", "POST", "PUT", "DELETE", "HEAD", "PATCH"].map((m) => <option key={m}>{m}</option>)}</select>
                    <label>Query string</label><input value={cur.config.cgi?.query ?? ""} placeholder="a=1&b=2" onChange={(e) => updateCgi({ query: e.target.value })} />
                    <label>PATH_INFO</label><input value={cur.config.cgi?.path_info ?? ""} placeholder="/users/42" onChange={(e) => updateCgi({ path_info: e.target.value })} />
                    <label>Content-Type</label><input value={cur.config.cgi?.content_type ?? ""} placeholder="application/x-www-form-urlencoded" onChange={(e) => updateCgi({ content_type: e.target.value })} />
                    <label>Body</label><textarea rows={4} value={cur.config.cgi?.body ?? ""} onChange={(e) => updateCgi({ body: e.target.value })} />
                    <label>Cookie</label><input value={cur.config.cgi?.cookie ?? ""} placeholder="session=abc" onChange={(e) => updateCgi({ cookie: e.target.value })} />
                    <label>REMOTE_USER</label><input value={cur.config.cgi?.remote_user ?? ""} onChange={(e) => updateCgi({ remote_user: e.target.value })} />
                    <label>Headers</label>
                    <textarea rows={3} value={Object.entries(cur.config.cgi?.headers ?? {}).map(([k, v]) => `${k}: ${v}`).join("\n")} placeholder="User-Agent: CamelCode" onChange={(e) => updateCgi({ headers: Object.fromEntries(e.target.value.split("\n").filter((l) => l.includes(":")).map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()])) })} />
                  </div>
                </fieldset>
              )}
              <div className="row">
                <button className="danger" onClick={() => { setList(list.filter((_, i) => i !== sel)); setSel(Math.max(0, sel - 1)); }}>Delete</button>
                <button onClick={() => { setList([...list, { ...JSON.parse(JSON.stringify(cur)), name: cur.name + " (copy)" }]); setSel(list.length); }}>Duplicate</button>
              </div>
            </>
          )}
          <div className="dialog-buttons">
            <button onClick={() => setState({ dialog: null })}>Cancel</button>
            <button className="primary" onClick={save}>OK</button>
          </div>
        </div>
      </div>
    </div>
  );
}
