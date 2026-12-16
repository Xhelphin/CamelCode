// Global application state (zustand). Editor buffers themselves live in editor/manager.ts.
import { create } from "zustand";
import type { Diagnostic, Frame, GitStatus, IndexSummary, PerlInfo, RunConfig, SearchMatch, TestFileResult, VarNode, FileSymbols } from "../ipc/api";
import type { LanguageId } from "../lang/index";
import { DEFAULT_SETTINGS, type Settings } from "./settings";
import { BUILTIN_THEMES, type Theme } from "../themes/themes";
import type { PluginManifest, MenuLocation } from "../plugins/api";

export interface Tab {
  path: string;
  name: string;
  language: LanguageId | string;
  eol: "LF" | "CRLF";
  encoding: string;
  dirty: boolean;
  /** Special tabs: diff views etc. */
  kind?: "file" | "diff";
  title?: string;
}

export interface RunConfigEntry {
  name: string;
  config: Partial<RunConfig>;
}

export interface RunSession {
  id: number;
  name: string;
  output: { stream: string; data: string }[];
  exited: boolean;
  code: number | null;
  cgi: boolean;
  debug: boolean;
  startedAt: number;
  endedAt?: number;
  config: RunConfig;
}

export interface DebugInfo {
  session: number;
  status: "starting" | "running" | "stopped" | "ended";
  frames: Frame[];
  selectedFrame: number;
  scopes: { locals: VarNode[]; package: VarNode[]; globals: VarNode[] } | null;
  watches: { expr: string; result?: VarNode; error?: string }[];
  console: { input?: string; result?: VarNode; error?: string }[];
}

export interface Notification {
  id: number;
  kind: "info" | "warning" | "error" | "success";
  message: string;
  actions?: { label: string; run: () => void }[];
}

export interface TerminalTab {
  key: number;
  title: string;
  /** The plugin that opened it, if any. */
  owner?: string;
  cwd?: string | null;
  shell?: string | null;
  env?: Record<string, string>;
}

export type BottomPanel = "run" | "debug" | "problems" | "terminal" | "search" | "tests" | "server" | `plugin:${string}`;
export type LeftPanel = "project" | "structure" | "commit" | `plugin:${string}`;

export type PluginStatus = "starting" | "active" | "declarative" | "disabled" | "error" | "untrusted" | "blocked" | "unresponsive";
export interface PluginInfo {
  manifest: PluginManifest;
  status: PluginStatus;
  error?: string;
  /** Where plugin code runs: a Web Worker, or the sandboxed frame itself. */
  mode?: "worker" | "frame";
}
export interface PluginMenuItem { plugin: string; location: MenuLocation; command: string; title: string; when?: string }
export interface PluginPanelInfo { key: string; plugin: string; id: string; title: string; location: "side" | "bottom"; html: string; icon?: string }

export interface AppState {
  root: string | null;
  recent: string[];
  /** Files opened on their own (outside a project), most recent first. */
  recentFiles: string[];
  tabs: Tab[];
  active: string | null;
  cursor: { line: number; col: number; selected: number };

  globalSettings: Partial<Settings>;
  projectSettings: Partial<Settings>;
  settings: Settings;

  themes: Theme[];
  perl: PerlInfo | null;
  perlError: string | null;
  index: IndexSummary | null;
  indexing: boolean;

  diagnostics: Record<string, Diagnostic[]>;
  outline: FileSymbols | null;

  leftPanel: LeftPanel | null;
  leftWidth: number;
  bottomPanel: BottomPanel | null;
  bottomHeight: number;
  terminalTabs: TerminalTab[];
  activeTerminal: number | null;

  runConfigs: RunConfigEntry[];
  selectedRunConfig: string; // "" = current file
  runs: RunSession[];
  activeRun: number | null;
  debug: DebugInfo | null;
  breakpoints: Record<string, { line: number; condition?: string }[]>;

  tests: { running: boolean; files: string[]; results: TestFileResult[] };
  search: { query: string; results: SearchMatch[]; running: boolean };
  git: GitStatus | null;
  gitLines: Record<string, { line: number; count: number; kind: string }[]>;
  server: { url: string | null; log: { method: string; url: string; status: number; ms: number; stderr: string }[] };

  notifications: Notification[];
  dialog: null | { kind: "palette" | "gotoFile" | "gotoSymbol" | "everywhere" | "settings" | "runConfigs" | "about" | "pick"; data?: any };
  statusMessage: string;
  pluginStatusItems: { id: string; text: string; tooltip?: string; onClick?: () => void }[];
  plugins: PluginInfo[];
  pluginMenus: PluginMenuItem[];
  pluginPanels: PluginPanelInfo[];
  /** Result of the sandbox isolation self-check (null until a code plugin has started). */
  sandboxCheck: { ok: boolean; detail: string } | null;

  set: (partial: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void;
}

let notifyId = 0;

export const useStore = create<AppState>((set) => ({
  root: null,
  recent: [],
  recentFiles: [],
  tabs: [],
  active: null,
  cursor: { line: 1, col: 1, selected: 0 },
  globalSettings: {},
  projectSettings: {},
  settings: DEFAULT_SETTINGS,
  themes: BUILTIN_THEMES,
  perl: null,
  perlError: null,
  index: null,
  indexing: false,
  diagnostics: {},
  outline: null,
  leftPanel: "project",
  leftWidth: 280,
  bottomPanel: null,
  bottomHeight: 260,
  terminalTabs: [],
  activeTerminal: null,
  runConfigs: [],
  selectedRunConfig: "",
  runs: [],
  activeRun: null,
  debug: null,
  breakpoints: {},
  tests: { running: false, files: [], results: [] },
  search: { query: "", results: [], running: false },
  git: null,
  gitLines: {},
  server: { url: null, log: [] },
  notifications: [],
  dialog: null,
  statusMessage: "",
  pluginStatusItems: [],
  plugins: [],
  pluginMenus: [],
  pluginPanels: [],
  sandboxCheck: null,
  set: (partial) => set(partial as any),
}));

export const getState = () => useStore.getState();
export const setState = (p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => useStore.getState().set(p);

export function notify(kind: Notification["kind"], message: string, actions?: Notification["actions"], timeout = 6000) {
  const id = ++notifyId;
  setState((s) => ({ notifications: [...s.notifications, { id, kind, message, actions }] }));
  if (timeout > 0) setTimeout(() => dismiss(id), timeout);
  return id;
}

export function updateNotification(id: number, patch: Partial<Omit<Notification, "id">>) {
  setState((s) => ({ notifications: s.notifications.map((n) => (n.id === id ? { ...n, ...patch } : n)) }));
}

export function dismiss(id: number) {
  setState((s) => ({ notifications: s.notifications.filter((n) => n.id !== id) }));
}

export function updateTab(path: string, patch: Partial<Tab>) {
  setState((s) => ({ tabs: s.tabs.map((t) => (t.path === path ? { ...t, ...patch } : t)) }));
}
