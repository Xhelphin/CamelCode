import { useEffect, useRef, useState } from "react";
import { useStore, setState, getState, dismiss, type BottomPanel, type LeftPanel } from "./store";
import { allCommands, commandForEvent, getCommand, keysFor, formatKey, runCommand, onCommandsChanged } from "./commands";
import { EditorArea } from "../editor/EditorArea";
import { ProjectTree } from "../panels/ProjectTree";
import { Structure } from "../panels/Structure";
import { CommitPanel } from "../panels/CommitPanel";
import { RunPanel } from "../panels/RunPanel";
import { DebugPanel } from "../panels/DebugPanel";
import { ProblemsPanel } from "../panels/ProblemsPanel";
import { TerminalPanel } from "../panels/TerminalPanel";
import { SearchPanel } from "../panels/SearchPanel";
import { TestsPanel } from "../panels/TestsPanel";
import { ServerPanel } from "../panels/ServerPanel";
import { QuickPick } from "../dialogs/QuickPick";
import { SettingsDialog } from "../dialogs/SettingsDialog";
import { RunConfigsDialog } from "../dialogs/RunConfigsDialog";
import { ModalHost, AboutDialog } from "../dialogs/Modal";
import { Icon, Badge, FileIcon } from "../ui/Icon";
import { PluginPanelFrame } from "../plugins/panels";
import { openProject, openStandaloneFile } from "./project";
import { pickFolder, pickFile } from "./builtinCommands";
import { saveRunConfigs } from "./project";
import { LANGUAGE_NAMES } from "../lang/index";
import { basename } from "./paths";

export function App() {
  const root = useStore((s) => s.root);
  // Single-file mode: no project, but files open in tabs.
  const hasTabs = useStore((s) => s.tabs.length > 0);
  const dialog = useStore((s) => s.dialog);
  useGlobalKeys();
  return (
    <div className="app">
      <TitleBar />
      {root || hasTabs ? <Workbench /> : <Welcome />}
      <StatusBar />
      <Notifications />
      {dialog && ["palette", "gotoFile", "gotoSymbol", "everywhere", "pick"].includes(dialog.kind) && <QuickPick key={dialog.kind + JSON.stringify(dialog.data ?? {})} />}
      {dialog?.kind === "settings" && <SettingsDialog />}
      {dialog?.kind === "runConfigs" && <RunConfigsDialog />}
      {dialog?.kind === "about" && <AboutDialog />}
      <ModalHost />
    </div>
  );
}

function useGlobalKeys() {
  useEffect(() => {
    let lastShift = 0;
    let otherKey = false;
    const down = (e: KeyboardEvent) => {
      if (e.key !== "Shift") otherKey = true;
      if (getState().dialog && e.key !== "Escape") return;
      const target = e.target as HTMLElement;
      const inInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT") && !target.closest(".cm-editor");
      const cmd = commandForEvent(e);
      if (cmd) {
        // Leave plain typing in inputs alone; allow function keys / modifier combos everywhere.
        if (inInput && !(e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key))) return;
        e.preventDefault();
        e.stopPropagation();
        cmd.run();
      } else if (e.key === "Escape" && getState().dialog) {
        setState({ dialog: null });
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== "Shift") return;
      if (otherKey) {
        otherKey = false;
        lastShift = 0;
        return;
      }
      const now = Date.now();
      if (now - lastShift < 400) {
        lastShift = 0;
        if (!getState().dialog) runCommand("nav.searchEverywhere");
      } else lastShift = now;
    };
    const downShift = (e: KeyboardEvent) => {
      if (e.key === "Shift" && !e.repeat) otherKey = false;
    };
    window.addEventListener("keydown", downShift, true);
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    return () => {
      window.removeEventListener("keydown", downShift, true);
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
    };
  }, []);
}

const MENUS: { title: string; items: (string | "-")[] }[] = [
  { title: "File", items: ["file.openFolder", "file.openFile", "file.newFile", "file.newFolder", "-", "file.save", "file.saveAll", "-", "file.closeTab", "file.closeAll", "file.closeProject", "-", "file.settings"] },
  { title: "Edit", items: ["edit.find", "edit.replace", "-", "edit.findInFiles", "edit.replaceInFiles"] },
  { title: "View", items: ["nav.commandPalette", "-", "view.project", "view.structure", "view.commit", "-", "view.run", "view.debug", "view.problems", "view.tests", "view.terminal", "view.search", "view.server", "-", "view.togglePanel"] },
  { title: "Navigate", items: ["nav.searchEverywhere", "nav.gotoFile", "nav.gotoSymbol", "nav.fileStructure", "nav.recentFiles", "nav.gotoLine", "-", "nav.gotoDefinition", "nav.back", "nav.forward"] },
  { title: "Code", items: ["code.reformat", "code.check"] },
  { title: "Run", items: ["run.run", "run.debug", "run.rerun", "run.stop", "-", "debug.continue", "debug.pause", "debug.stepOver", "debug.stepInto", "debug.stepOut", "code.toggleBreakpoint", "-", "run.tests", "run.testFile", "-", "run.cgiServer", "run.configurations"] },
  { title: "Tools", items: ["tools.reindex", "tools.refreshGit", "-", "tools.themesFolder", "tools.reloadThemes", "tools.pluginsFolder", "tools.reloadPlugins"] },
  { title: "Help", items: ["help.checkUpdates", "-", "help.about"] },
];

function MenuBar() {
  const [open, setOpen] = useState<string | null>(null);
  const [, force] = useState(0);
  useEffect(() => onCommandsChanged(() => force((n) => n + 1)), []);
  useEffect(() => {
    const close = () => setOpen(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);
  const pluginMenus = useStore((s) => s.pluginMenus);
  const toolsItems = pluginMenus.filter((m) => m.location === "tools").map((m) => m.command);
  const pluginCmds = allCommands().filter((c) => c.plugin);
  const menus = MENUS.map((m) => (m.title === "Tools" ? { ...m, items: [...m.items, "-", "tools.managePlugins", "tools.installPlugin", "tools.newPlugin", "tools.packagePlugin", ...(toolsItems.length ? ["-", ...toolsItems] : [])] } : m));
  if (pluginCmds.length) menus.splice(menus.length - 1, 0, { title: "Plugins", items: pluginCmds.map((c) => c.id) });
  return (
    <div className="menubar">
      {menus.map((m) => (
        <div key={m.title} className={"menu" + (open === m.title ? " open" : "")} onClick={(e) => { e.stopPropagation(); setOpen(open === m.title ? null : m.title); }} onMouseEnter={() => open && setOpen(m.title)}>
          {m.title}
          {open === m.title && (
            <div className="menu-dropdown">
              {m.items.map((id, i) => {
                if (id === "-") return <hr key={i} />;
                const c = getCommand(id);
                if (!c) return null;
                const enabled = !c.when || c.when();
                return (
                  <div key={id} className={"menu-item" + (enabled ? "" : " disabled")} onClick={(e) => { e.stopPropagation(); setOpen(null); if (enabled) c.run(); }}>
                    <span>{c.title}</span>
                    <span className="menu-key">{keysFor(c).map(formatKey)[0] ?? ""}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function TitleBar() {
  const root = useStore((s) => s.root);
  const runConfigs = useStore((s) => s.runConfigs);
  const selected = useStore((s) => s.selectedRunConfig);
  const active = useStore((s) => s.active);
  const runs = useStore((s) => s.runs);
  const debug = useStore((s) => s.debug);
  const running = runs.some((r) => !r.exited);
  const git = useStore((s) => s.git);
  return (
    <div className="titlebar">
      <img className="logo" src="/logo.svg" alt="" />
      <MenuBar />
      {root && (
        <>
          <div className="project-name" title={root}>{basename(root)}</div>
          {git && <div className="branch-chip" onClick={() => setState({ leftPanel: "commit" })}><Icon name="git" size={13} /> {git.branch}</div>}
        </>
      )}
      {!root && active && !active.startsWith("diff:") && <div className="project-name" title={active}>{basename(active)}</div>}
      <div className="spacer" />
      {(root || active) && (
        <div className="run-controls">
          <select value={selected} onChange={(e) => { if (e.target.value === "__edit") return setState({ dialog: { kind: "runConfigs" } }); setState({ selectedRunConfig: e.target.value }); saveRunConfigs(); }} title="Run configuration">
            <option value="">Current File{active && !active.startsWith("diff:") ? ` (${basename(active)})` : ""}</option>
            {runConfigs.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            <option value="__edit">Edit Configurations…</option>
          </select>
          <button className="icon-btn run" title="Run" onClick={() => runCommand("run.run")}><Icon name="play" /></button>
          <button className="icon-btn debug" title="Debug" disabled={!!debug && debug.status !== "ended"} onClick={() => runCommand("run.debug")}><Icon name="bug" /></button>
          <button className="icon-btn danger" title="Stop" disabled={!running} onClick={() => runCommand("run.stop")}><Icon name="stop" /></button>
        </div>
      )}
      <button className="icon-btn" title="Search Everywhere (Double Shift)" onClick={() => runCommand("nav.searchEverywhere")}><Icon name="search" /></button>
      <button className="icon-btn" title="Settings" onClick={() => runCommand("file.settings")}><Icon name="settings" /></button>
    </div>
  );
}

const LEFT: { id: LeftPanel; icon: string; title: string }[] = [
  { id: "project", icon: "folder", title: "Project" },
  { id: "structure", icon: "structure", title: "Structure" },
  { id: "commit", icon: "git", title: "Commit" },
];
const BOTTOM: { id: BottomPanel; icon: string; title: string }[] = [
  { id: "run", icon: "play", title: "Run" },
  { id: "debug", icon: "bug", title: "Debug" },
  { id: "tests", icon: "test", title: "Tests" },
  { id: "problems", icon: "problems", title: "Problems" },
  { id: "terminal", icon: "terminal", title: "Terminal" },
  { id: "search", icon: "search", title: "Find" },
  { id: "server", icon: "server", title: "CGI Server" },
];

function NoFolder() {
  return (
    <div className="panel-empty">
      <p>No folder is open.</p>
      <button onClick={() => pickFolder()}><Icon name="folder" /> Open Folder…</button>
    </div>
  );
}

function Workbench() {
  const root = useStore((s) => s.root);
  const pluginPanels = useStore((s) => s.pluginPanels);
  const sidePlugins = pluginPanels.filter((p) => p.location === "side");
  const bottomPlugins = pluginPanels.filter((p) => p.location === "bottom");
  const left = useStore((s) => s.leftPanel);
  const bottom = useStore((s) => s.bottomPanel);
  const leftWidth = useStore((s) => s.leftWidth);
  const bottomHeight = useStore((s) => s.bottomHeight);
  const problems = useStore((s) => Object.values(s.diagnostics).flat().filter((d) => d.severity === "error").length);
  const hasTerminals = useStore((s) => s.terminalTabs.length > 0);
  const [termMounted, setTermMounted] = useState(false);
  useEffect(() => {
    // Mount on first show, or as soon as a plugin opens a terminal so its shell starts.
    if (bottom === "terminal" || hasTerminals) setTermMounted(true);
  }, [bottom, hasTerminals]);
  return (
    <div className="workbench">
      <div className="stripe left">
        {LEFT.map((p) => (
          <button key={p.id} className={"stripe-btn" + (left === p.id ? " active" : "")} title={p.title} onClick={() => setState({ leftPanel: left === p.id ? null : p.id })}>
            <Icon name={p.icon} />
          </button>
        ))}
        {sidePlugins.map((p) => {
          const id = `plugin:${p.key}` as LeftPanel;
          return (
            <button key={id} className={"stripe-btn" + (left === id ? " active" : "")} title={p.title} onClick={() => setState({ leftPanel: left === id ? null : id })}>
              <Badge text={(p.icon || p.title).slice(0, 2)} className="stripe-badge-text" />
            </button>
          );
        })}
        <div className="spacer" />
        {BOTTOM.map((p) => (
          <button key={p.id} className={"stripe-btn" + (bottom === p.id ? " active" : "")} title={p.title} onClick={() => setState({ bottomPanel: bottom === p.id ? null : p.id })}>
            <Icon name={p.icon} />
            {p.id === "problems" && problems > 0 && <span className="stripe-badge">{problems}</span>}
          </button>
        ))}
        {bottomPlugins.map((p) => {
          const id = `plugin:${p.key}` as BottomPanel;
          return (
            <button key={id} className={"stripe-btn" + (bottom === id ? " active" : "")} title={p.title} onClick={() => setState({ bottomPanel: bottom === id ? null : id })}>
              <Badge text={(p.icon || p.title).slice(0, 2)} className="stripe-badge-text" />
            </button>
          );
        })}
      </div>
      {left && (
        <>
          <div className="side-panel" style={{ width: leftWidth }}>
            <div className="panel-header">{LEFT.find((p) => p.id === left)?.title ?? sidePlugins.find((p) => `plugin:${p.key}` === left)?.title ?? ""}</div>
            <div className="panel-content">
              {left.startsWith("plugin:") && <PluginPanelFrame panelKey={left.slice(7)} />}
              {left === "project" && (root ? <ProjectTree /> : <NoFolder />)}
              {left === "structure" && <Structure />}
              {left === "commit" && <CommitPanel />}
            </div>
          </div>
          <Splitter dir="x" value={leftWidth} min={160} max={700} onChange={(v) => setState({ leftWidth: v })} />
        </>
      )}
      <div className="center">
        <EditorArea />
        {bottom && (
          <>
            <Splitter dir="y" value={bottomHeight} min={100} max={window.innerHeight - 200} onChange={(v) => setState({ bottomHeight: v })} invert />
            <div className="bottom-panel" style={{ height: bottomHeight }}>
              <div className="panel-header">
                {BOTTOM.map((p) => (
                  <button key={p.id} className={"panel-tab" + (bottom === p.id ? " active" : "")} onClick={() => setState({ bottomPanel: p.id })}>{p.title}</button>
                ))}
                {bottomPlugins.map((p) => (
                  <button key={p.key} className={"panel-tab" + (bottom === `plugin:${p.key}` ? " active" : "")} onClick={() => setState({ bottomPanel: `plugin:${p.key}` })}>{p.title}</button>
                ))}
                <div className="spacer" />
                <button className="icon-btn" title="Hide" onClick={() => setState({ bottomPanel: null })}><Icon name="close" size={12} /></button>
              </div>
              <div className="panel-content">
                {bottom === "run" && <RunPanel />}
                {bottom === "debug" && <DebugPanel />}
                {bottom === "problems" && <ProblemsPanel />}
                {bottom === "tests" && <TestsPanel />}
                {bottom === "search" && <SearchPanel />}
                {bottom === "server" && <ServerPanel />}
                {bottom.startsWith("plugin:") && <PluginPanelFrame panelKey={bottom.slice(7)} />}
                {termMounted && <div style={{ display: bottom === "terminal" ? "contents" : "none" }}><TerminalPanel /></div>}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Splitter({ dir, value, min, max, onChange, invert }: { dir: "x" | "y"; value: number; min: number; max: number; onChange: (v: number) => void; invert?: boolean }) {
  const start = useRef<{ pos: number; value: number } | null>(null);
  return (
    <div
      className={"splitter " + dir}
      onMouseDown={(e) => {
        start.current = { pos: dir === "x" ? e.clientX : e.clientY, value };
        const move = (ev: MouseEvent) => {
          if (!start.current) return;
          const delta = (dir === "x" ? ev.clientX : ev.clientY) - start.current.pos;
          onChange(Math.max(min, Math.min(max, start.current.value + (invert ? -delta : delta))));
        };
        const up = () => {
          start.current = null;
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
          document.body.classList.remove("resizing");
        };
        document.body.classList.add("resizing");
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      }}
    />
  );
}

const NO_DIAGS: never[] = [];

function StatusBar() {
  const perl = useStore((s) => s.perl);
  const perlError = useStore((s) => s.perlError);
  const indexing = useStore((s) => s.indexing);
  const index = useStore((s) => s.index);
  const cursor = useStore((s) => s.cursor);
  const tab = useStore((s) => s.tabs.find((t) => t.path === s.active));
  const msg = useStore((s) => s.statusMessage);
  const debug = useStore((s) => s.debug);
  const items = useStore((s) => s.pluginStatusItems);
  const diags = useStore((s) => (s.active ? s.diagnostics[s.active] : undefined)) ?? NO_DIAGS;
  const errors = diags.filter((d) => d.severity === "error").length;
  const warnings = diags.filter((d) => d.severity === "warning").length;
  return (
    <div className="statusbar">
      <span className={"status-item perl " + (perl ? "" : "bad")} onClick={() => setState({ dialog: { kind: "settings", data: { section: "Perl" } } })} title={perl?.path ?? perlError ?? ""}>
        {perl ? `Perl ${perl.version}` : "No Perl configured"}
      </span>
      {indexing ? <span className="status-item muted"><Icon name="refresh" size={12} className="spin" /> Indexing modules…</span> : index && <span className="status-item muted" title={index.inc.join("\n")}>{index.modules.toLocaleString()} modules</span>}
      {debug && debug.status !== "ended" && <span className="status-item debugging"><Icon name="bug" size={12} /> {debug.status === "stopped" ? "Paused" : "Debugging"}</span>}
      {tab && tab.kind !== "diff" && (errors > 0 || warnings > 0) && (
        <span className="status-item" onClick={() => setState({ bottomPanel: "problems" })}>
          {errors > 0 && <span className="err">● {errors}</span>} {warnings > 0 && <span className="warn">▲ {warnings}</span>}
        </span>
      )}
      <span className="status-item msg">{msg}</span>
      <div className="spacer" />
      {items.map((i) => <span key={i.id} className="status-item" title={i.tooltip} onClick={i.onClick}>{i.text}</span>)}
      {tab && tab.kind !== "diff" && (
        <>
          <span className="status-item">{cursor.line}:{cursor.col}{cursor.selected ? ` (${cursor.selected} chars)` : ""}</span>
          <span className="status-item">{tab.eol}</span>
          <span className="status-item">{tab.encoding}</span>
          <span className="status-item">{LANGUAGE_NAMES[tab.language as keyof typeof LANGUAGE_NAMES] ?? tab.language}</span>
        </>
      )}
    </div>
  );
}

function Notifications() {
  const notes = useStore((s) => s.notifications);
  return (
    <div className="notifications">
      {notes.map((n) => (
        <div key={n.id} className={"toast " + n.kind}>
          <span className="toast-dot" />
          <span>{n.message}</span>
          {n.actions?.map((a) => <button key={a.label} className="link" onClick={() => { a.run(); dismiss(n.id); }}>{a.label}</button>)}
          <button className="icon-btn tiny" onClick={() => dismiss(n.id)}><Icon name="close" size={10} /></button>
        </div>
      ))}
    </div>
  );
}

function Welcome() {
  const recent = useStore((s) => s.recent);
  const recentFiles = useStore((s) => s.recentFiles);
  const perl = useStore((s) => s.perl);
  const perlError = useStore((s) => s.perlError);
  return (
    <div className="welcome">
      <div className="welcome-card">
        <img src="/logo.svg" width={88} height={88} alt="" />
        <h1>CamelCode</h1>
        <p className="muted">A lightweight IDE for Perl, Template Toolkit and CGI</p>
        <div className="welcome-actions">
          <button className="primary big" onClick={() => pickFolder()}><Icon name="folder" /> Open Folder…</button>
          <button className="big" onClick={() => pickFile()}><Icon name="file" /> Open File…</button>
          <button className="big" onClick={() => runCommand("file.settings")}><Icon name="settings" /> Settings</button>
        </div>
        <div className={"perl-status " + (perl ? "ok" : "bad")}>
          {perl ? <>Using <b>perl {perl.version}</b> at {perl.path}</> : <>⚠ {perlError ?? "No Perl interpreter found."} <button className="link" onClick={() => setState({ dialog: { kind: "settings", data: { section: "Perl" } } })}>Configure Perl…</button></>}
        </div>
        {recent.length > 0 && (
          <div className="recent">
            <div className="section-title">Recent projects</div>
            {recent.map((r) => (
              <div key={r} className="recent-item" onClick={() => openProject(r)}>
                <Icon name="folder" /> <b>{basename(r)}</b> <span className="muted">{r}</span>
              </div>
            ))}
          </div>
        )}
        {recentFiles.length > 0 && (
          <div className="recent">
            <div className="section-title">Recent files</div>
            {recentFiles.map((r) => (
              <div key={r} className="recent-item" onClick={() => openStandaloneFile(r)}>
                <FileIcon name={basename(r)} /> <b>{basename(r)}</b> <span className="muted">{r}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
