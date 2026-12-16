// Built-in commands and their JetBrains / VS Code key bindings.
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { registerCommand } from "./commands";
import { getState, setState, notify, type BottomPanel, type LeftPanel } from "./store";
import * as editor from "../editor/manager";
import * as runner from "./runner";
import { openProject, openPaths, openStandaloneFile, reindex, refreshGit, loadThemes, refreshPerl } from "./project";
import { askInput } from "./modal";
import { checkForUpdates } from "./updates";
import { api, isTauri } from "../ipc/api";
import { dirname, join, isAbsolute } from "./paths";
import { reloadPlugins } from "../plugins/host";
import { managePlugins, installPlugin, newPlugin, packagePlugin } from "../plugins/manage";

const hasProject = () => !!getState().root;
const hasEditor = () => !!getState().active && !getState().active!.startsWith("diff:");
const isPerl = () => getState().tabs.find((t) => t.path === getState().active)?.language === "perl";
const debugStopped = () => getState().debug?.status === "stopped";
const debugActive = () => !!getState().debug && getState().debug!.status !== "ended";

function toggleBottom(p: BottomPanel) {
  setState((s) => ({ bottomPanel: s.bottomPanel === p ? null : p }));
}
function toggleLeft(p: LeftPanel) {
  setState((s) => ({ leftPanel: s.leftPanel === p ? null : p }));
}

export async function pickFolder() {
  if (!isTauri) {
    const p = await askInput("Open folder", "/demo");
    if (p) openProject(p);
    return;
  }
  const dir = await openDialog({ directory: true, multiple: false, title: "Open Project Folder" });
  if (typeof dir === "string") openProject(dir);
}

const FILE_FILTERS = [
  { name: "Perl / Template Toolkit", extensions: ["pl", "pm", "t", "cgi", "psgi", "pod", "tt", "tt2", "tmpl", "html"] },
  { name: "All files", extensions: ["*"] },
];

export async function pickFile() {
  if (!isTauri) {
    const p = await askInput("Open file", "/demo/", { placeholder: "/path/to/script.pl" });
    if (p) openStandaloneFile(p);
    return;
  }
  const st = getState();
  const defaultPath = st.active && !st.active.startsWith("diff:") ? dirname(st.active) : st.root ?? undefined;
  const picked = await openDialog({ directory: false, multiple: true, title: "Open File", filters: FILE_FILTERS, defaultPath });
  const list = picked == null ? [] : Array.isArray(picked) ? picked : [picked];
  await openPaths(list.map((path) => ({ path, is_dir: false })));
}

export async function newFile(dir?: string) {
  const st = getState();
  const base = dir ?? (st.active && !st.active.startsWith("diff:") ? dirname(st.active) : st.root);
  if (!base) return;
  const name = await askInput("New file", "", { message: `In ${base}`, placeholder: "script.pl, lib/My/Module.pm, templates/page.tt" });
  if (!name) return;
  const path = isAbsolute(name) ? name : join(base, name);
  if (await api.exists(path)) return editor.openFile(path);
  let text = "";
  if (/\.pm$/.test(path)) {
    const mod = path.replace(/^.*\/lib\//, "").replace(/\.pm$/, "").replace(/\//g, "::");
    text = `package ${mod};\n\nuse strict;\nuse warnings;\n\n\n\n1;\n`;
  } else if (/\.(pl|cgi)$/.test(path)) text = `#!/usr/bin/perl\nuse strict;\nuse warnings;\n\n`;
  else if (/\.t$/.test(path)) text = `use strict;\nuse warnings;\nuse Test::More;\n\n\n\ndone_testing;\n`;
  await api.writeFile(path, { text, eol: "LF", encoding: "UTF-8" });
  await editor.openFile(path);
}

export async function newFolder(dir?: string) {
  const base = dir ?? getState().root;
  if (!base) return;
  const name = await askInput("New folder", "", { message: `In ${base}` });
  if (name) await api.createDir(join(base, name));
}

export function registerBuiltinCommands() {
  const cmds = [
    // ---- File
    { id: "file.openFolder", title: "Open Folder…", category: "File", keys: { vscode: "Mod-o", jetbrains: "Mod-Shift-o" }, run: pickFolder },
    { id: "file.openFile", title: "Open File…", category: "File", keys: { vscode: "Mod-Alt-o", jetbrains: "Mod-Alt-o" }, run: pickFile },
    { id: "file.newFile", title: "New File…", category: "File", keys: { vscode: "Mod-n", jetbrains: "Mod-Alt-n" }, when: () => hasProject() || hasEditor(), run: () => newFile() },
    { id: "file.newFolder", title: "New Folder…", category: "File", when: hasProject, run: () => newFolder() },
    { id: "file.save", title: "Save", category: "File", keys: { vscode: "Mod-s", jetbrains: "Mod-s" }, when: hasEditor, run: () => editor.saveFile() },
    { id: "file.saveAll", title: "Save All", category: "File", keys: { vscode: "Mod-Alt-s", jetbrains: "Mod-Shift-s" }, run: () => editor.saveAll() },
    { id: "file.closeTab", title: "Close Tab", category: "File", keys: { vscode: "Mod-w", jetbrains: "Mod-F4" }, when: () => !!getState().active, run: () => editor.closeTab(getState().active!) },
    { id: "file.closeOthers", title: "Close Other Tabs", category: "File", when: () => !!getState().active, run: () => editor.closeAll(getState().active!) },
    { id: "file.closeAll", title: "Close All Tabs", category: "File", run: () => editor.closeAll() },
    { id: "file.settings", title: "Settings…", category: "File", keys: { vscode: "Mod-,", jetbrains: "Mod-Alt-s" }, run: () => setState({ dialog: { kind: "settings" } }) },
    { id: "file.closeProject", title: "Close Project", category: "File", when: hasProject, run: async () => { await editor.closeAll(); setState({ root: null, git: null, diagnostics: {} }); } },
    // ---- Edit
    { id: "edit.find", title: "Find…", category: "Edit", when: hasEditor, run: () => editor.openFind() },
    { id: "edit.replace", title: "Replace…", category: "Edit", keys: { jetbrains: "Mod-r", vscode: "Mod-h" }, when: hasEditor, run: () => editor.openFind() },
    { id: "edit.findInFiles", title: "Find in Files…", category: "Edit", keys: { jetbrains: "Mod-Shift-f", vscode: "Mod-Shift-f" }, when: hasProject, run: () => setState({ bottomPanel: "search", search: { ...getState().search, query: editor.editorSelectionText() || getState().search.query } }) },
    { id: "edit.replaceInFiles", title: "Replace in Files…", category: "Edit", keys: { jetbrains: "Mod-Shift-r", vscode: "Mod-Shift-h" }, when: hasProject, run: () => setState({ bottomPanel: "search" }) },
    // ---- Navigate
    { id: "nav.searchEverywhere", title: "Search Everywhere", category: "Navigate", run: () => setState({ dialog: { kind: "everywhere" } }) },
    { id: "nav.commandPalette", title: "Find Action…", category: "Navigate", keys: { jetbrains: "Mod-Shift-a", vscode: ["Mod-Shift-p", "F1"] }, run: () => setState({ dialog: { kind: "palette" } }) },
    { id: "nav.gotoFile", title: "Go to File…", category: "Navigate", keys: { jetbrains: "Mod-Shift-n", vscode: "Mod-p" }, when: hasProject, run: () => setState({ dialog: { kind: "gotoFile" } }) },
    { id: "nav.gotoSymbol", title: "Go to Symbol…", category: "Navigate", keys: { jetbrains: "Mod-Alt-Shift-n", vscode: "Mod-t" }, when: hasProject, run: () => setState({ dialog: { kind: "gotoSymbol" } }) },
    { id: "nav.fileStructure", title: "File Structure…", category: "Navigate", keys: { jetbrains: "Mod-F12", vscode: "Mod-Shift-o" }, when: hasEditor, run: () => setState({ dialog: { kind: "gotoSymbol", data: { fileOnly: true } } }) },
    { id: "nav.recentFiles", title: "Recent Files…", category: "Navigate", keys: { jetbrains: "Mod-e", vscode: "Mod-e" }, run: () => setState({ dialog: { kind: "gotoFile", data: { recent: true } } }) },
    { id: "nav.gotoLine", title: "Go to Line…", category: "Navigate", keys: { jetbrains: "Mod-g", vscode: "Ctrl-g" }, when: hasEditor, run: async () => {
      const v = await askInput("Go to line", `${getState().cursor.line}:${getState().cursor.col}`, { message: "[Line][:column]" });
      if (!v) return;
      const [l, c] = v.split(":").map((x) => parseInt(x, 10));
      if (!isNaN(l)) editor.gotoLine(l, isNaN(c) ? undefined : c);
    } },
    { id: "nav.gotoDefinition", title: "Go to Declaration", category: "Navigate", keys: { jetbrains: ["Mod-b", "F12"], vscode: "F12" }, when: isPerl, run: () => editor.gotoDefinitionAtCursor() },
    { id: "nav.back", title: "Back", category: "Navigate", keys: { jetbrains: "Mod-Alt-ArrowLeft", vscode: "Alt-ArrowLeft" }, run: () => editor.navigateBack() },
    { id: "nav.forward", title: "Forward", category: "Navigate", keys: { jetbrains: "Mod-Alt-ArrowRight", vscode: "Alt-ArrowRight" }, run: () => editor.navigateForward() },
    { id: "nav.nextTab", title: "Next Tab", category: "Navigate", keys: { jetbrains: "Alt-ArrowRight", vscode: "Ctrl-Tab" }, run: () => cycleTab(1) },
    { id: "nav.prevTab", title: "Previous Tab", category: "Navigate", keys: { jetbrains: "Alt-ArrowLeft", vscode: "Ctrl-Shift-Tab" }, run: () => cycleTab(-1) },
    // ---- Code
    { id: "code.reformat", title: "Reformat Code (perltidy)", category: "Code", keys: { jetbrains: "Mod-Alt-l", vscode: "Shift-Alt-f" }, when: hasEditor, run: () => editor.formatDocument() },
    { id: "code.check", title: "Check Syntax (perl -c)", category: "Code", when: isPerl, run: () => editor.runCheck(getState().active!) },
    { id: "code.toggleBreakpoint", title: "Toggle Line Breakpoint", category: "Run", keys: { jetbrains: "Mod-F8", vscode: "F9" }, when: isPerl, run: () => editor.toggleBreakpointAtCursor() },
    // ---- Run
    { id: "run.run", title: "Run", category: "Run", keys: { jetbrains: ["Shift-F10", "Ctrl-Shift-F10"], vscode: "Ctrl-F5" }, when: hasProject, run: () => runner.runCurrent() },
    { id: "run.debug", title: "Debug", category: "Run", keys: { jetbrains: "Shift-F9", vscode: "F5" }, when: () => hasProject() && !debugActive(), run: () => runner.debugCurrent() },
    { id: "run.rerun", title: "Rerun", category: "Run", keys: { jetbrains: "Mod-F5", vscode: "Mod-Shift-F5" }, run: () => runner.rerun() },
    { id: "run.stop", title: "Stop", category: "Run", keys: { jetbrains: "Mod-F2", vscode: "Shift-F5" }, run: () => runner.stopRun() },
    { id: "debug.continue", title: "Resume Program", category: "Debug", keys: { jetbrains: "F9", vscode: "F5" }, when: debugStopped, run: () => runner.debugCmd("continue") },
    { id: "debug.stepOver", title: "Step Over", category: "Debug", keys: { jetbrains: "F8", vscode: "F10" }, when: debugStopped, run: () => runner.debugCmd("next") },
    { id: "debug.stepInto", title: "Step Into", category: "Debug", keys: { jetbrains: "F7", vscode: "F11" }, when: debugStopped, run: () => runner.debugCmd("stepIn") },
    { id: "debug.stepOut", title: "Step Out", category: "Debug", keys: { jetbrains: "Shift-F8", vscode: "Shift-F11" }, when: debugStopped, run: () => runner.debugCmd("stepOut") },
    { id: "debug.pause", title: "Pause Program", category: "Debug", when: () => getState().debug?.status === "running", run: () => runner.debugCmd("pause") },
    { id: "run.tests", title: "Run All Tests", category: "Run", when: hasProject, run: () => runner.runTests([]) },
    { id: "run.testFile", title: "Run Tests in Current File", category: "Run", when: () => !!getState().active?.endsWith(".t"), run: () => runner.runTests([getState().active!]) },
    { id: "run.configurations", title: "Edit Run Configurations…", category: "Run", when: hasProject, run: () => setState({ dialog: { kind: "runConfigs" } }) },
    { id: "run.cgiServer", title: "Start / Stop CGI Dev Server", category: "Run", when: hasProject, run: () => runner.toggleCgiServer() },
    // ---- View
    { id: "view.project", title: "Project", category: "View", keys: { jetbrains: "Alt-1", vscode: "Mod-Shift-e" }, run: () => toggleLeft("project") },
    { id: "view.commit", title: "Commit / Git", category: "View", keys: { jetbrains: "Alt-0", vscode: "Ctrl-Shift-g" }, run: () => toggleLeft("commit") },
    { id: "view.structure", title: "Structure", category: "View", keys: { jetbrains: "Alt-7" }, run: () => toggleLeft("structure") },
    { id: "view.run", title: "Run Output", category: "View", keys: { jetbrains: "Alt-4" }, run: () => toggleBottom("run") },
    { id: "view.debug", title: "Debugger", category: "View", keys: { jetbrains: "Alt-5" }, run: () => toggleBottom("debug") },
    { id: "view.problems", title: "Problems", category: "View", keys: { jetbrains: "Alt-6", vscode: "Mod-Shift-m" }, run: () => toggleBottom("problems") },
    { id: "view.terminal", title: "Terminal", category: "View", keys: { jetbrains: "Alt-F12", vscode: "Ctrl-`" }, run: () => toggleBottom("terminal") },
    { id: "view.tests", title: "Test Results", category: "View", keys: { jetbrains: "Alt-8" }, run: () => toggleBottom("tests") },
    { id: "view.search", title: "Search Results", category: "View", keys: { jetbrains: "Alt-3" }, run: () => toggleBottom("search") },
    { id: "view.server", title: "CGI Server Log", category: "View", run: () => toggleBottom("server") },
    { id: "view.togglePanel", title: "Toggle Bottom Panel", category: "View", keys: { vscode: "Mod-j", jetbrains: "Mod-Shift-F12" }, run: () => setState((s) => ({ bottomPanel: s.bottomPanel ? null : "run" })) },
    { id: "view.toggleSidebar", title: "Toggle Side Panel", category: "View", keys: { vscode: "Mod-b" }, run: () => setState((s) => ({ leftPanel: s.leftPanel ? null : "project" })) },
    // ---- Tools
    { id: "tools.reindex", title: "Re-index Perl Modules", category: "Tools", run: async () => { await refreshPerl(); await reindex(); notify("success", `Indexed ${getState().index?.modules ?? 0} modules`); } },
    { id: "tools.refreshGit", title: "Refresh Git Status", category: "Tools", when: hasProject, run: () => refreshGit() },
    { id: "tools.themesFolder", title: "Open Themes Folder", category: "Tools", run: async () => openPath((await api.appPaths()).themes) },
    { id: "tools.pluginsFolder", title: "Open Plugins Folder", category: "Tools", run: async () => openPath((await api.appPaths()).plugins) },
    { id: "tools.reloadThemes", title: "Reload Themes", category: "Tools", run: () => loadThemes() },
    { id: "tools.reloadPlugins", title: "Reload Plugins", category: "Tools", run: () => reloadPlugins() },
    { id: "tools.managePlugins", title: "Manage Plugins…", category: "Tools", run: () => managePlugins() },
    { id: "tools.installPlugin", title: "Install Plugin…", category: "Tools", run: () => installPlugin() },
    { id: "tools.newPlugin", title: "New Plugin…", category: "Tools", run: () => newPlugin() },
    { id: "tools.packagePlugin", title: "Package Plugin as .zip…", category: "Tools", run: () => packagePlugin() },
    { id: "help.checkUpdates", title: "Check for Updates…", category: "Help", run: () => checkForUpdates(true) },
    { id: "help.about", title: "About CamelCode", category: "Help", run: () => setState({ dialog: { kind: "about" } }) },
  ];
  for (const c of cmds) registerCommand(c as any);
}

function cycleTab(dir: number) {
  const { tabs, active } = getState();
  if (!tabs.length) return;
  const i = tabs.findIndex((t) => t.path === active);
  const next = tabs[(i + dir + tabs.length) % tabs.length];
  editor.activate(next.path);
}
