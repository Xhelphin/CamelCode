// The public plugin API (v2). Plugin code runs in a sandbox and receives an object of this
// shape in `activate(api)`; every method returns a Promise because calls cross a message
// channel. Functions passed in (callbacks) and returned (unsubscribe, handles) work normally.
// See docs/plugins.md.
import type { Diagnostic } from "../ipc/api";

export const API_VERSION = "2.1.0";

export type Permission = "exec" | "fs" | "network" | "terminal";
export type MenuLocation = "tools" | "editor/context" | "projectTree/context";

export interface ContributedCommand { id: string; title: string; category?: string; keys?: { jetbrains?: string; vscode?: string } }
export interface ContributedMenu { location: MenuLocation; command: string; title?: string; when?: "perl" | "tt" | "file" | "folder" | string }
export interface ContributedPanel { id: string; title: string; location: "side" | "bottom"; html: string; icon?: string }
export interface ContributedSetting {
  key: string;
  title: string;
  type: "boolean" | "number" | "string" | "select" | "list";
  default?: unknown;
  description?: string;
  options?: { value: string; label: string }[];
}
export interface ContributedLanguage {
  id: string;
  name: string;
  extensions?: string[];
  filenames?: string[];
  firstLine?: string;
  grammar: string;
  base?: "text" | "html";
  comment?: { line?: string; block?: [string, string] };
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  homepage?: string;
  main?: string;
  engines?: { camelcode?: string };
  permissions?: Permission[];
  network?: { hosts?: string[] };
  contributes?: {
    themes?: string[];
    snippets?: { language: string; label: string; detail?: string; body: string }[];
    commands?: ContributedCommand[];
    menus?: ContributedMenu[];
    panels?: ContributedPanel[];
    settings?: ContributedSetting[];
    languages?: ContributedLanguage[];
  };
  /** Added by the backend. */
  dir?: string;
  folder?: string;
  readme?: string;
}

type Unsubscribe = () => Promise<void>;
type FileEvent = { path: string; language: string; text: string };
export interface TerminalOptions {
  /** Tab title (default "Terminal"). */
  title?: string;
  /** Working directory (default: the project root). */
  cwd?: string;
  /** Shell program (default: the "terminal.shell" setting, else the system shell). */
  shell?: string;
  /** Extra environment variables. */
  env?: Record<string, string>;
}
export interface TerminalHandle {
  readonly id: number;
  /** Type text into the shell; a newline is added unless `addNewLine` is false. */
  sendText(text: string, addNewLine?: boolean): Promise<void>;
  /** Open the Terminal panel on this tab. */
  show(): Promise<void>;
  /** Close the tab and end its shell. */
  dispose(): Promise<void>;
}
type CompletionItem = { label: string; detail?: string; type?: string; insert?: string };

export interface CamelCodeAPI {
  readonly version: string;
  readonly plugin: { id: string; dir: string };
  commands: {
    /** Implement a command. Declare it in manifest `contributes.commands` to give it a title, keys and menus. */
    register(id: string, run: (arg?: unknown) => unknown): Promise<void>;
    execute(id: string, arg?: unknown): Promise<unknown>;
  };
  statusBar: {
    add(item: { id: string; text: string; tooltip?: string; command?: string }): Promise<{ update(text: string): Promise<void>; remove(): Promise<void> }>;
  };
  editor: {
    activeFile(): Promise<string | null>;
    getText(path?: string): Promise<string | undefined>;
    getSelection(): Promise<{ text: string; from: number; to: number; line: number; col: number } | null>;
    replaceRange(from: number, to: number, text: string): Promise<void>;
    insertText(text: string): Promise<void>;
    wordAtCursor(): Promise<string | null>;
    open(path: string, line?: number): Promise<void>;
    onDidOpen(fn: (e: FileEvent) => void): Promise<Unsubscribe>;
    onDidSave(fn: (e: FileEvent) => void): Promise<Unsubscribe>;
  };
  diagnostics: {
    registerProvider(languages: string[], provide: (file: string, text: string) => Omit<Diagnostic, "file" | "source">[] | Promise<Omit<Diagnostic, "file" | "source">[]>): Promise<void>;
  };
  completion: {
    register(language: string, provide: (ctx: { text: string; pos: number; lineBefore: string }) => CompletionItem[] | Promise<CompletionItem[]>): Promise<void>;
  };
  snippets: { register(language: string, label: string, body: string, detail?: string): Promise<void> };
  themes: { register(theme: unknown): Promise<void> };
  workspace: {
    root(): Promise<string | null>;
    findFiles(glob: string, limit?: number): Promise<string[]>;
  };
  settings: {
    /** A setting declared in `contributes.settings` (key without the plugin prefix), or an IDE setting such as "perl.path". */
    get(key: string): Promise<unknown>;
    onDidChange(fn: (e: { key: string; value: unknown }) => void): Promise<Unsubscribe>;
  };
  notifications: { show(message: string, kind?: "info" | "warning" | "error" | "success"): Promise<void> };
  window: {
    showQuickPick(items: (string | { label: string; detail?: string; value?: unknown })[], options?: { title?: string }): Promise<unknown | null>;
    showInput(prompt: string, options?: { value?: string; title?: string }): Promise<string | null>;
    /** Open an http(s) link in the system browser. */
    openExternal(url: string): Promise<void>;
  };
  panels: {
    postMessage(panelId: string, message: unknown): Promise<void>;
    /** Messages from the panel's `camelcode.postMessage`; `{type:"camelcode.ready"}` when it (re)loads. */
    onMessage(panelId: string, fn: (message: any) => void): Promise<Unsubscribe>;
    reveal(panelId: string): Promise<void>;
  };
  /** Needs the "fs" permission. Limited to the open project and the plugin's own folder. */
  fs: {
    readFile(path: string): Promise<string>;
    writeFile(path: string, content: string): Promise<void>;
    list(path: string): Promise<{ name: string; path: string; dir: boolean }[]>;
    exists(path: string): Promise<boolean>;
  };
  /** Needs the "network" permission; only https:// hosts listed in manifest `network.hosts`. */
  net: {
    fetch(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; headers: Record<string, string>; body: string }>;
  };
  /** Needs the "exec" permission. Runs a program and resolves with its output. */
  exec(program: string, args: string[], opts?: { cwd?: string }): Promise<{ code: number | null; stdout: string; stderr: string }>;
  /** Needs the "terminal" permission (API 2.1). Tabs in the Terminal panel, with an interactive shell. */
  terminal: {
    create(options?: TerminalOptions): Promise<TerminalHandle>;
    /** Called with the terminal's id when its tab is closed or its shell exits. */
    onDidClose(fn: (id: number) => void): Promise<Unsubscribe>;
  };
  events: {
    on(event: "projectOpened" | "activeFileChanged" | "runStarted" | "runExited" | "settingsChanged" | "fsChanged" | "themeChanged", fn: (payload: any) => void): Promise<Unsubscribe>;
  };
}

const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

export function validateManifest(m: any): string | null {
  if (!m || typeof m !== "object") return "manifest.json is not an object";
  if (!m.id || !ID_RE.test(m.id) || m.id.includes("..")) return "manifest.id must be lowercase letters, digits, '.', '_' or '-'";
  if (m.folder && m.folder !== m.id) return `the plugin folder is called "${m.folder}" but manifest.id is "${m.id}"; rename one to match`;
  if (!m.name) return "manifest.name is required";
  if (!m.version) return "manifest.version is required";
  const engine = String(m.engines?.camelcode ?? "");
  if (m.main && !/^\^?2(\.|$)|^>=\s*2/.test(engine)) return `built for plugin API ${engine || "v1"}; it needs "engines": {"camelcode": "^2.0.0"} and the async v2 API (see docs/plugins.md)`;
  if (m.main && (typeof m.main !== "string" || m.main.includes(".."))) return "manifest.main must be a relative path inside the plugin";
  if (m.permissions && (!Array.isArray(m.permissions) || m.permissions.some((p: any) => !["exec", "fs", "network", "terminal"].includes(p)))) return 'manifest.permissions may only contain "exec", "fs", "network" and "terminal"';
  if (m.permissions?.includes("network") && !(m.network?.hosts?.length > 0)) return 'the "network" permission needs a "network": {"hosts": [...]} list';
  const c = m.contributes ?? {};
  for (const p of c.panels ?? []) {
    if (!p.id || !p.title || !p.html || !["side", "bottom"].includes(p.location)) return `panel "${p.id ?? "?"}" needs id, title, html and location "side" or "bottom"`;
  }
  for (const s of c.settings ?? []) {
    if (!s.key || !/^[a-zA-Z0-9_.-]+$/.test(s.key) || !s.title || !["boolean", "number", "string", "select", "list"].includes(s.type)) return `setting "${s.key ?? "?"}" needs a key, title and a valid type`;
  }
  for (const l of c.languages ?? []) {
    if (!l.id || !ID_RE.test(l.id) || !l.name || !l.grammar) return `language "${l.id ?? "?"}" needs id, name and grammar`;
  }
  for (const mn of c.menus ?? []) {
    if (!["tools", "editor/context", "projectTree/context"].includes(mn.location) || !mn.command) return `menu items need a command and a location of "tools", "editor/context" or "projectTree/context"`;
  }
  return null;
}
