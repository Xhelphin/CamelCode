// Project lifecycle: opening folders, persisting workspace state, include paths, indexing.
import { api, listen } from "../ipc/api";
import { getState, setState, notify, useStore } from "./store";
import { mergeSettings, type Settings, type SettingKey } from "./settings";
import { applyTheme, loadThemeFile, BUILTIN_THEMES, type Theme } from "../themes/themes";
import { join, isAbsolute, normalize, basename } from "./paths";
import * as editor from "../editor/manager";
import { startLsp, setLspDiagnosticsSink } from "../editor/lsp";
import { pluginEvents } from "../plugins/events";

let autoIncludes: string[] = [];

/** -I paths: project settings (relative to root) + auto-detected lib dirs. */
export function effectiveIncludes(): string[] {
  const { settings, root } = getState();
  const list = settings["perl.includePaths"].map((p) => (root && !isAbsolute(p) ? join(root, p) : p));
  if (settings["perl.autoIncludeProjectLib"]) for (const a of autoIncludes) if (!list.includes(a)) list.push(a);
  return list;
}

export async function loadGlobal() {
  const [global, state] = await Promise.all([api.loadGlobalSettings().catch(() => ({})), api.stateRead().catch(() => ({}))]);
  setState({ globalSettings: global, recent: state.recent ?? [], recentFiles: state.recentFiles ?? [], leftWidth: state.leftWidth ?? 280, bottomHeight: state.bottomHeight ?? 260 });
  recomputeSettings();
  await loadThemes();
  setLspDiagnosticsSink((path, diags) =>
    editor.setFileDiagnostics(
      path,
      diags.map((d: any) => ({ file: path, line: d.range.start.line + 1, column: d.range.start.character + 1, severity: d.severity === 1 ? "error" : d.severity === 2 ? "warning" : "info", message: d.message, source: "lsp" })),
      "lsp",
    ),
  );
  await refreshPerl();
}

export async function loadThemes() {
  const user = (await api.themesList().catch(() => [])).map(loadThemeFile).filter(Boolean) as Theme[];
  const extra = getState().themes.filter((t) => (t as any).plugin);
  setState({ themes: [...BUILTIN_THEMES, ...user, ...extra] });
  applyCurrentTheme();
}

export function applyCurrentTheme() {
  const { themes, settings } = getState();
  const theme = themes.find((t) => t.id === settings["workbench.theme"]) ?? themes[0];
  applyTheme(theme);
  document.documentElement.style.setProperty("--ui-font-size", `${settings["workbench.uiFontSize"]}px`);
  document.documentElement.style.setProperty("--editor-font", settings["editor.fontFamily"]);
  pluginEvents.emit("themeChanged", { id: theme.id, type: theme.type });
}

export function recomputeSettings() {
  const { globalSettings, projectSettings } = getState();
  const prev = getState().settings;
  const settings = mergeSettings(globalSettings, projectSettings);
  setState({ settings });
  applyCurrentTheme();
  editor.applySettings();
  return { prev, settings };
}

export async function updateSetting<K extends SettingKey>(key: K, value: Settings[K], scope: "global" | "project" = "global") {
  if (scope === "project" && getState().root) {
    const projectSettings = { ...getState().projectSettings, [key]: value };
    setState({ projectSettings });
    await api.projectWrite(getState().root!, "settings", projectSettings);
  } else {
    const globalSettings = { ...getState().globalSettings, [key]: value };
    setState({ globalSettings });
    await api.saveGlobalSettings(globalSettings);
  }
  const { prev, settings } = recomputeSettings();
  if (prev["perl.path"] !== settings["perl.path"] || JSON.stringify(prev["perl.includePaths"]) !== JSON.stringify(settings["perl.includePaths"]) || prev["perl.autoIncludeProjectLib"] !== settings["perl.autoIncludeProjectLib"]) {
    await refreshPerl();
    reindex();
    editor.recheckAll();
  }
  if (prev["perl.lsp.enabled"] !== settings["perl.lsp.enabled"] || prev["perl.lsp.command"] !== settings["perl.lsp.command"]) startLsp();
  pluginEvents.emit("settingsChanged", { key, value });
}

export async function refreshPerl() {
  try {
    const perl = await api.perlInfo(getState().settings["perl.path"], effectiveIncludes());
    setState({ perl, perlError: null });
  } catch (e) {
    setState({ perl: null, perlError: String(e) });
  }
}

export async function reindex() {
  const { root, settings } = getState();
  setState({ indexing: true });
  try {
    const index = await api.indexBuild(root, settings["perl.path"], effectiveIncludes());
    setState({ index, indexing: false });
  } catch (e) {
    setState({ indexing: false });
    notify("warning", `Indexing failed: ${e}`);
  }
}

let unwatch: (() => void) | null = null;

export async function openProject(root: string) {
  root = normalize(root);
  // Close existing tabs first (asks about unsaved changes)
  await editor.closeAll();
  const [projectSettings, run, workspace] = await Promise.all([
    api.projectRead(root, "settings").catch(() => ({})),
    api.projectRead(root, "run").catch(() => ({})),
    api.projectRead(root, "workspace").catch(() => ({})),
  ]);
  autoIncludes = [];
  for (const d of ["lib", "local/lib/perl5", "cgi-bin", "cgi"]) if (await api.exists(join(root, d))) autoIncludes.push(join(root, d));
  const recent = [root, ...getState().recent.filter((r) => r !== root)].slice(0, 15);
  setState({
    root,
    recent,
    projectSettings,
    runConfigs: run.configurations ?? [],
    selectedRunConfig: run.selected ?? "",
    breakpoints: workspace.breakpoints ?? {},
    diagnostics: {},
    runs: [],
    git: null,
    tests: { running: false, files: [], results: [] },
  });
  persistGlobalState();
  recomputeSettings();
  document.title = `${basename(root)} – CamelCode`;
  await refreshPerl();
  reindex();
  refreshGit();
  api.watch(root).catch(() => {});
  unwatch?.();
  unwatch = await onFsChange();
  for (const p of workspace.tabs ?? []) if (await api.exists(p)) await editor.openFile(p, { focus: false });
  if (workspace.active && (await api.exists(workspace.active))) await editor.openFile(workspace.active);
  startLsp();
  pluginEvents.emit("projectOpened", { root });
}

/** Open a single file. Inside a project it is just another tab; without one the
 *  workbench runs in single-file mode (no tree, git, tests or indexing of a root). */
export async function openStandaloneFile(path: string) {
  path = normalize(path);
  const hadProject = !!getState().root;
  const firstTab = getState().tabs.length === 0;
  await editor.openFile(path);
  if (!getState().tabs.some((t) => t.path === path)) return; // failed to open
  if (hadProject) return;
  const recentFiles = [path, ...getState().recentFiles.filter((r) => r !== path)].slice(0, 15);
  setState({ recentFiles });
  persistGlobalState();
  if (firstTab) {
    // No project tree to show: start on the file's structure instead.
    if (getState().leftPanel === "project") setState({ leftPanel: "structure" });
    if (!getState().index) reindex();
    startLsp();
  }
}

/** Open paths from a dialog or the command line: folders as projects, files as tabs. */
export async function openPaths(paths: { path: string; is_dir?: boolean }[]) {
  const dirs = paths.filter((p) => p.is_dir);
  if (dirs.length) await openProject(dirs[0].path);
  for (const p of paths) if (!p.is_dir) await openStandaloneFile(p.path);
}

let fsTimer = 0;
const changedPaths = new Set<string>();
async function onFsChange() {
  return listen<{ paths: string[]; kind: string }>("fs-changed", (ev) => {
    for (const p of ev.paths) changedPaths.add(normalize(p));
    clearTimeout(fsTimer);
    fsTimer = window.setTimeout(() => {
      const paths = [...changedPaths];
      changedPaths.clear();
      pluginEvents.emit("fsChanged", { paths });
      for (const p of paths) editor.reloadIfClean(p);
      refreshGit();
      if (paths.some((p) => p.endsWith(".pm"))) {
        // new/removed modules
        clearTimeout(reindexTimer);
        reindexTimer = window.setTimeout(reindex, 3000);
      }
    }, 250);
  });
}
let reindexTimer = 0;

export async function refreshGit() {
  const root = getState().root;
  if (!root) return;
  try {
    const git = await api.gitStatus(root);
    setState({ git });
  } catch {
    setState({ git: null });
  }
}

export function persistGlobalState() {
  const s = getState();
  api.stateWrite({ recent: s.recent, recentFiles: s.recentFiles, leftWidth: s.leftWidth, bottomHeight: s.bottomHeight }).catch(() => {});
}

let wsTimer = 0;
export function persistWorkspaceSoon() {
  clearTimeout(wsTimer);
  wsTimer = window.setTimeout(() => {
    const s = getState();
    if (!s.root) return;
    api.projectWrite(s.root, "workspace", {
      tabs: s.tabs.filter((t) => t.kind !== "diff").map((t) => t.path),
      active: s.active?.startsWith("diff:") ? null : s.active,
      breakpoints: editor.currentBreakpoints(),
    }).catch(() => {});
  }, 800);
}

export function saveRunConfigs() {
  const s = getState();
  if (s.root) api.projectWrite(s.root, "run", { configurations: s.runConfigs, selected: s.selectedRunConfig }).catch(() => {});
}

// Persist workspace whenever tabs/breakpoints change.
useStore.subscribe((s, prev) => {
  if (s.tabs !== prev.tabs || s.active !== prev.active || s.breakpoints !== prev.breakpoints) persistWorkspaceSoon();
  // Single-file mode: the window is named after the file being edited.
  if (!s.root && (s.active !== prev.active || prev.root)) document.title = s.active && !s.active.startsWith("diff:") ? `${basename(s.active)} – CamelCode` : "CamelCode";
  if (s.leftWidth !== prev.leftWidth || s.bottomHeight !== prev.bottomHeight) {
    clearTimeout(layoutTimer);
    layoutTimer = window.setTimeout(persistGlobalState, 500);
  }
});
let layoutTimer = 0;
