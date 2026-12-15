import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, listen } from "../ipc/api";
import { useStore, getState } from "../app/store";
import { Icon } from "../ui/Icon";
import { cssVar } from "../themes/themes";
import { dirname } from "../app/paths";
import { effectiveIncludes } from "../app/project";

interface TermTab { key: number; id: number | null; title: string }
let counter = 0;

export function TerminalPanel() {
  const [tabs, setTabs] = useState<TermTab[]>(() => [{ key: ++counter, id: null, title: "Local" }]);
  const [active, setActive] = useState(tabs[0].key);
  return (
    <div className="terminal-panel">
      <div className="panel-toolbar">
        <div className="session-tabs">
          {tabs.map((t) => (
            <button key={t.key} className={"session-tab" + (t.key === active ? " active" : "")} onClick={() => setActive(t.key)}>
              <Icon name="terminal" size={12} /> {t.title}
              <span className="x" onClick={(e) => { e.stopPropagation(); const rest = tabs.filter((x) => x.key !== t.key); setTabs(rest.length ? rest : [{ key: ++counter, id: null, title: "Local" }]); if (active === t.key) setActive((rest[0] ?? { key: counter }).key); }}>×</span>
            </button>
          ))}
          <button className="icon-btn" title="New terminal" onClick={() => { const t = { key: ++counter, id: null, title: `Local (${counter})` }; setTabs([...tabs, t]); setActive(t.key); }}><Icon name="plus" /></button>
        </div>
      </div>
      <div className="terminal-stack">
        {tabs.map((t) => <TermView key={t.key} visible={t.key === active} />)}
      </div>
    </div>
  );
}

function TermView({ visible }: { visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const settings = useStore((s) => s.settings);
  useEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const c = (k: string) => css.getPropertyValue(cssVar(k)).trim();
    const term = new Terminal({
      fontFamily: settings["editor.fontFamily"],
      fontSize: settings["editor.fontSize"],
      cursorBlink: true,
      allowProposedApi: true,
      theme: { background: c("panel.background"), foreground: c("foreground"), cursor: c("editor.cursor"), selectionBackground: c("editor.selection") },
    });
    const fit = new FitAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    term.open(ref.current!);
    fit.fit();
    let id: number | null = null;
    let disposed = false;
    const unl: (() => void)[] = [];
    const st = getState();
    const perlDir = st.perl ? dirname(st.perl.path) : null;
    const sep = st.perl && /^[A-Za-z]:/.test(st.perl.path) ? ";" : ":";
    (async () => {
      try {
        id = await api.termOpen(st.root, st.settings["terminal.shell"] || null, term.cols, term.rows, perlDir ? { CAMELCODE_PERL: st.perl!.path, PERL5LIB: effectiveIncludes().join(sep) } : undefined);
      } catch (e) {
        term.write(`\r\nCould not start a shell: ${e}\r\n`);
        return;
      }
      if (disposed) return api.termClose(id);
      unl.push(await listen<{ id: number; data: string }>("term-output", (p) => p.id === id && term.write(p.data)));
      unl.push(await listen<number>("term-exit", (x) => x === id && term.write("\r\n[process exited]\r\n")));
      term.onData((d) => id != null && api.termWrite(id, d));
      term.onResize(({ cols, rows }) => id != null && api.termResize(id, cols, rows));
    })();
    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        /* hidden */
      }
    });
    ro.observe(ref.current!);
    return () => {
      disposed = true;
      ro.disconnect();
      unl.forEach((u) => u());
      if (id != null) api.termClose(id);
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (visible) setTimeout(() => fitRef.current?.fit(), 0);
  }, [visible]);
  return <div className="term-view" ref={ref} style={{ display: visible ? "block" : "none" }} />;
}
