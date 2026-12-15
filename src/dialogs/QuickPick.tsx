import type { JSX } from "react";
// Search Everywhere / Go to File / Go to Symbol / Find Action / generic picker.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, setState, getState } from "../app/store";
import { allCommands, keysFor, formatKey } from "../app/commands";
import { api, type Location } from "../ipc/api";
import { openFile, gotoLine } from "../editor/manager";
import { basename, relative, dirname } from "../app/paths";
import { fuzzyScore, highlight } from "./fuzzy";
import { FileIcon } from "../ui/Icon";

interface Item { key: string; label: string; detail?: string; hint?: string; group: string; icon?: JSX.Element; score: number; positions: number[]; run: () => void }

let fileCache: { root: string; files: string[]; at: number } | null = null;
async function projectFiles(root: string) {
  if (fileCache && fileCache.root === root && Date.now() - fileCache.at < 15000) return fileCache.files;
  const files = await api.listFiles(root).catch(() => []);
  fileCache = { root, files, at: Date.now() };
  return files;
}

export function QuickPick() {
  const dialog = useStore((s) => s.dialog)!;
  const root = useStore((s) => s.root);
  const [query, setQuery] = useState(dialog.kind === "palette" ? "" : "");
  const [sel, setSel] = useState(0);
  const [files, setFiles] = useState<string[]>([]);
  const [symbols, setSymbols] = useState<Location[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const kind = dialog.kind;
  const recentMode = kind === "gotoFile" && dialog.data?.recent;
  const fileOnly = kind === "gotoSymbol" && dialog.data?.fileOnly;

  useEffect(() => {
    if (root && (kind === "gotoFile" || kind === "everywhere") && !recentMode) projectFiles(root).then(setFiles);
  }, [root, kind, recentMode]);

  useEffect(() => {
    if (!(kind === "gotoSymbol" || kind === "everywhere") || fileOnly) return;
    const q = query.replace(/^#/, "");
    if (!q) return setSymbols([]);
    const t = setTimeout(() => api.workspaceSymbols(q, 100).then(setSymbols).catch(() => setSymbols([])), 120);
    return () => clearTimeout(t);
  }, [query, kind, fileOnly]);

  const items = useMemo(() => {
    const out: Item[] = [];
    const q = query.trim();
    const close = () => setState({ dialog: null });
    const seen = new Set<string>();
    const addFile = (f: string, group = "Files") => {
      if (seen.has(f)) return;
      seen.add(f);
      const rel = relative(root, f);
      const m = fuzzyScore(q, basename(f)) ?? (q.includes("/") ? fuzzyScore(q, rel) : null);
      if (!m) return;
      out.push({ key: "f:" + f, label: basename(f), detail: dirname(rel) === rel ? "" : dirname(rel), group, icon: <FileIcon name={f} />, score: m.score, positions: m.positions, run: () => { close(); openFile(f); } });
    };
    if (kind === "pick") {
      for (const [i, it] of (dialog.data?.items ?? []).entries()) {
        const m = fuzzyScore(q, it.label);
        if (m) out.push({ key: "p" + i, label: it.label, detail: it.detail, group: dialog.data.title ?? "", score: m.score, positions: m.positions, run: () => { close(); it.run(); } });
      }
      return out;
    }
    if (kind === "palette" || kind === "everywhere") {
      for (const c of allCommands()) {
        const title = c.category ? `${c.title}` : c.title;
        const m = fuzzyScore(q, title) ?? fuzzyScore(q, `${c.category} ${c.title}`);
        if (!m) continue;
        if (kind === "everywhere" && !q) continue;
        out.push({ key: "c:" + c.id, label: title, detail: c.category, hint: keysFor(c).map(formatKey)[0], group: "Actions", score: m.score - (kind === "everywhere" ? 30 : 0), positions: m.positions, run: () => { close(); setTimeout(() => c.run(), 0); } });
      }
    }
    if (kind === "gotoFile" || kind === "everywhere") {
      if (recentMode || (!q && kind === "gotoFile")) {
        const tabs = getState().tabs.filter((t) => t.kind !== "diff");
        for (const t of [...tabs].reverse()) addFile(t.path, "Open files");
        if (recentMode) return out;
      }
      if (q || kind === "gotoFile") for (const f of files) addFile(f);
    }
    if (kind === "gotoSymbol" && fileOnly) {
      for (const s of getState().outline?.symbols ?? []) {
        const m = fuzzyScore(q, s.name);
        if (m) out.push({ key: "o:" + s.line + s.name, label: s.name, detail: s.detail ?? s.kind, hint: String(s.line), group: "Structure", score: m.score - s.line * 0.0001, positions: m.positions, run: () => { close(); gotoLine(s.line); } });
      }
      return out.sort((a, b) => (q ? b.score - a.score : 0));
    }
    if (kind === "gotoSymbol" || kind === "everywhere") {
      for (const s of symbols) {
        const m = fuzzyScore(q.replace(/^#/, ""), s.name);
        if (!m) continue;
        out.push({ key: `s:${s.file}:${s.line}:${s.name}`, label: s.name, detail: `${s.package !== "main" ? s.package + " · " : ""}${relative(root, s.file)}:${s.line}`, hint: s.kind, group: "Symbols", score: m.score + 5, positions: m.positions, run: () => { close(); openFile(s.file, { line: s.line }); } });
      }
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, 200);
  }, [query, files, symbols, kind, root, dialog.data, recentMode, fileOnly]);

  useEffect(() => setSel(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(".qp-item.selected")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const title = { palette: "Find Action", gotoFile: recentMode ? "Recent Files" : "Go to File", gotoSymbol: fileOnly ? "File Structure" : "Go to Symbol", everywhere: "Search Everywhere", pick: dialog.data?.title ?? "Choose" }[kind as string];
  const placeholder = { palette: "Type an action name", gotoFile: "File name (e.g. Module.pm)", gotoSymbol: "Sub, method, package or constant", everywhere: "Files, symbols and actions", pick: "Filter" }[kind as string];

  let lastGroup = "";
  return (
    <div className="overlay" onMouseDown={() => setState({ dialog: null })}>
      <div className="quick-pick" onMouseDown={(e) => e.stopPropagation()}>
        <div className="qp-title">{title}</div>
        <input
          autoFocus
          value={query}
          placeholder={placeholder}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
            else if (e.key === "Enter") { e.preventDefault(); items[sel]?.run(); }
            else if (e.key === "Escape") { e.preventDefault(); setState({ dialog: null }); }
          }}
        />
        <div className="qp-list" ref={listRef}>
          {items.map((it, i) => {
            const header = it.group !== lastGroup && (kind === "everywhere" || kind === "gotoFile") ? it.group : null;
            lastGroup = it.group;
            return (
              <div key={it.key}>
                {header && <div className="qp-group">{header}</div>}
                <div className={"qp-item" + (i === sel ? " selected" : "")} onMouseEnter={() => setSel(i)} onClick={() => it.run()}>
                  {it.icon}
                  <span className="qp-label">{highlight(it.label, it.positions).map((p, j) => (typeof p === "string" ? p : <b key={j}>{p.b}</b>))}</span>
                  {it.detail && <span className="qp-detail">{it.detail}</span>}
                  {it.hint && <span className="qp-hint">{it.hint}</span>}
                </div>
              </div>
            );
          })}
          {!items.length && <div className="panel-empty small">{query ? "Nothing found" : kind === "gotoSymbol" ? "Start typing a symbol name" : ""}</div>}
        </div>
      </div>
    </div>
  );
}
