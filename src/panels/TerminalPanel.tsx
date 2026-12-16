import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, listen } from "../ipc/api";
import { useStore, getState, setState, type TerminalTab } from "../app/store";
import { openTerminal, closeTerminal, terminalAttached, terminalExited } from "./terminals";
import { Icon } from "../ui/Icon";
import { cssVar } from "../themes/themes";
import { dirname } from "../app/paths";
import { effectiveIncludes } from "../app/project";

export function TerminalPanel() {
  const tabs = useStore((s) => s.terminalTabs);
  const active = useStore((s) => s.activeTerminal);
  // Always keep at least one tab.
  useEffect(() => {
    if (!getState().terminalTabs.length) openTerminal({ title: "Local" });
  }, [tabs.length]);
  return (
    <div className="terminal-panel">
      <div className="panel-toolbar">
        <div className="session-tabs">
          {tabs.map((t) => (
            <button key={t.key} className={"session-tab" + (t.key === active ? " active" : "")} onClick={() => setState({ activeTerminal: t.key })}>
              <Icon name="terminal" size={12} /> {t.title}
              <span className="x" onClick={(e) => { e.stopPropagation(); closeTerminal(t.key); }}>×</span>
            </button>
          ))}
          <button className="icon-btn" title="New terminal" onClick={() => openTerminal()}><Icon name="plus" /></button>
        </div>
      </div>
      <div className="terminal-stack">
        {tabs.map((t) => <TermView key={t.key} tab={t} visible={t.key === active} />)}
      </div>
    </div>
  );
}

function TermView({ tab, visible }: { tab: TerminalTab; visible: boolean }) {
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
        const perlEnv = perlDir ? { CAMELCODE_PERL: st.perl!.path, PERL5LIB: effectiveIncludes().join(sep) } : undefined;
        const env = tab.env ? { ...perlEnv, ...tab.env } : perlEnv;
        id = await api.termOpen(tab.cwd ?? st.root, tab.shell || st.settings["terminal.shell"] || null, term.cols, term.rows, env);
      } catch (e) {
        term.write(`\r\nCould not start a shell: ${e}\r\n`);
        terminalExited(tab.key);
        return;
      }
      if (disposed) return api.termClose(id);
      unl.push(await listen<{ id: number; data: string }>("term-output", (p) => p.id === id && term.write(p.data)));
      unl.push(await listen<number>("term-exit", (x) => {
        if (x !== id) return;
        term.write("\r\n[process exited]\r\n");
        terminalExited(tab.key);
      }));
      term.onData((d) => id != null && api.termWrite(id, d));
      term.onResize(({ cols, rows }) => id != null && api.termResize(id, cols, rows));
      // Send text that was queued for this tab (by a plugin) once its output is being shown.
      terminalAttached(tab.key, id);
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
