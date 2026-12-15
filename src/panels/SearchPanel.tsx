import { useEffect, useRef, useState } from "react";
import { useStore, setState, getState, notify } from "../app/store";
import { api, type SearchMatch } from "../ipc/api";
import { openFile, reloadIfClean } from "../editor/manager";
import { relative } from "../app/paths";
import { Icon } from "../ui/Icon";

export function SearchPanel() {
  const root = useStore((s) => s.root);
  const search = useStore((s) => s.search);
  const [q, setQ] = useState(search.query);
  const [replace, setReplace] = useState("");
  const [opts, setOpts] = useState({ regex: false, case_sensitive: false, whole_word: false, include: "", exclude: "" });
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setQ(search.query);
    input.current?.focus();
    input.current?.select();
  }, [search.query]);

  const run = async () => {
    if (!root || !q) return;
    setState({ search: { query: q, results: [], running: true } });
    try {
      const results = await api.search({ root, pattern: q, ...opts });
      setState({ search: { query: q, results, running: false } });
    } catch (e) {
      setState({ search: { query: q, results: [], running: false } });
      notify("error", String(e));
    }
  };
  const replaceAll = async () => {
    if (!root || !search.results.length) return;
    const files = [...new Set(search.results.map((r) => r.file))];
    const n = await api.replaceInFiles({ root, pattern: q, ...opts }, replace, files).catch((e) => (notify("error", String(e)), 0));
    notify("success", `Replaced ${n} occurrence(s) in ${files.length} file(s)`);
    for (const f of files) await reloadIfClean(f);
    run();
  };
  const grouped = new Map<string, SearchMatch[]>();
  for (const r of search.results) grouped.set(r.file, [...(grouped.get(r.file) ?? []), r]);
  const toggle = (k: "regex" | "case_sensitive" | "whole_word") => setOpts({ ...opts, [k]: !opts[k] });

  return (
    <div className="search-panel">
      <form className="search-form" onSubmit={(e) => { e.preventDefault(); run(); }}>
        <div className="search-input">
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find in files" />
          <button type="button" className={"toggle" + (opts.case_sensitive ? " on" : "")} title="Match case" onClick={() => toggle("case_sensitive")}>Aa</button>
          <button type="button" className={"toggle" + (opts.whole_word ? " on" : "")} title="Whole words" onClick={() => toggle("whole_word")}>W</button>
          <button type="button" className={"toggle" + (opts.regex ? " on" : "")} title="Regex" onClick={() => toggle("regex")}>.*</button>
        </div>
        <div className="search-input">
          <input value={replace} onChange={(e) => setReplace(e.target.value)} placeholder="Replace with" />
          <button type="button" disabled={!search.results.length} onClick={replaceAll}>Replace All</button>
        </div>
        <input className="small-input" value={opts.include} onChange={(e) => setOpts({ ...opts, include: e.target.value })} placeholder="File mask, e.g. *.pm, *.tt" />
        <input className="small-input" value={opts.exclude} onChange={(e) => setOpts({ ...opts, exclude: e.target.value })} placeholder="Exclude, e.g. local/**" />
        <button type="submit" className="primary"><Icon name="search" /> Find</button>
      </form>
      <div className="search-results">
        {search.running && <div className="panel-empty">Searching…</div>}
        {!search.running && search.query && !search.results.length && <div className="panel-empty">No matches</div>}
        {search.results.length > 0 && <div className="muted small pad">{search.results.length} matches in {grouped.size} files{search.results.length >= 5000 ? " (limited)" : ""}</div>}
        {[...grouped].map(([file, ms]) => (
          <div key={file}>
            <div className="problem-file">{relative(getState().root, file)} <span className="muted">{ms.length}</span></div>
            {ms.map((m, i) => (
              <div key={i} className="match-row" onClick={() => openFile(file, { line: m.line, col: m.column + 1 })}>
                <span className="muted line-no">{m.line}</span>
                <span className="match-text">
                  {m.text.slice(0, m.column).trimStart()}
                  <mark>{m.text.slice(m.column, m.column + m.length)}</mark>
                  {m.text.slice(m.column + m.length)}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
