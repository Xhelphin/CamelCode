// Typed wrappers around the Tauri backend commands and events.
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

type Mock = { invoke: (cmd: string, args: any) => Promise<any>; listen: (ev: string, cb: (p: any) => void) => UnlistenFn };
let mock: Mock | null = null;
export function installMock(m: Mock) {
  mock = m;
}

export function invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (mock) return mock.invoke(cmd, args);
  return tauriInvoke<T>(cmd, args);
}

export async function listen<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  if (mock) return mock.listen(event, cb);
  return tauriListen<T>(event, (e) => cb(e.payload));
}

// ---- types mirrored from the Rust side ----
export interface DirEntry { name: string; path: string; is_dir: boolean }
export interface FileContent { text: string; eol: "LF" | "CRLF"; encoding: string }
export interface PerlInfo { path: string; version: string; inc: string[]; perltidy?: string; perlcritic?: string; prove?: string }
export interface Diagnostic { file: string; line: number; column: number; severity: "error" | "warning" | "info"; message: string; source: string }
export interface Symbol { name: string; kind: string; line: number; package: string; detail?: string | null }
export interface FileSymbols { symbols: Symbol[]; exports: string[]; export_ok: string[]; parents: string[]; uses: string[]; summary?: string | null; docs: Record<string, string> }
export interface ModuleEntry { name: string; file: string; project: boolean }
export interface ModuleInfo { name: string; file: string; symbols: FileSymbols }
export interface Location { file: string; line: number; name: string; kind: string; package: string; detail?: string | null; doc?: string | null }
export interface IndexSummary { modules: number; project_files: number; inc: string[]; perl_version: string }
export interface CgiRequest { method: string; query: string; body: string; content_type: string; cookie: string; path_info: string; headers: Record<string, string>; remote_user: string }
export interface RunConfig {
  perl: string; script: string; args: string[]; perl_flags: string[]; includes: string[]; cwd: string;
  env: Record<string, string>; mode: "script" | "cgi"; cgi?: CgiRequest | null; stdin: string;
}
export interface TestCase { number: number; ok: boolean; name: string; directive?: string | null; diag: string[]; subtests: TestCase[] }
export interface TestFileResult { file: string; passed: boolean; planned?: number | null; tests: TestCase[]; exit_code?: number | null; stderr: string; duration_ms: number; bail_out?: string | null }
export interface SearchQuery { root: string; pattern: string; regex: boolean; case_sensitive: boolean; whole_word: boolean; include: string; exclude: string }
export interface SearchMatch { file: string; line: number; column: number; length: number; text: string }
export interface GitFile { path: string; code: string; staged: boolean }
export interface GitStatus { branch: string; ahead: number; behind: number; files: GitFile[] }
export interface LineChange { line: number; count: number; kind: "added" | "modified" | "deleted" }
export interface AppPaths { config: string; themes: string; plugins: string; resources: string }
export interface VarNode { name: string; value: string | number; type?: string; children?: VarNode[]; truncated?: boolean }
export interface Frame { package: string; file: string; line: number; sub: string }

export const api = {
  appInfo: () => invoke<{ version: string; os: string; arch: string; pathSeparator: string }>("app_info"),
  updateCheck: () => invoke<{ version: string; current_version: string; notes: string | null; date: string | null } | null>("update_check"),
  updateInstall: () => invoke<void>("update_install"),
  launchPaths: () => invoke<{ path: string; is_dir: boolean }[]>("launch_paths"),
  // files
  readDir: (path: string) => invoke<DirEntry[]>("fs_read_dir", { path }),
  readFile: (path: string) => invoke<FileContent>("fs_read_file", { path }),
  writeFile: (path: string, content: FileContent) => invoke<void>("fs_write_file", { path, content }),
  exists: (path: string) => invoke<boolean>("fs_exists", { path }),
  createDir: (path: string) => invoke<void>("fs_create_dir", { path }),
  rename: (from: string, to: string) => invoke<void>("fs_rename", { from, to }),
  remove: (path: string) => invoke<void>("fs_delete", { path }),
  listFiles: (root: string) => invoke<string[]>("fs_list_files", { root }),
  watch: (root: string) => invoke<void>("fs_watch", { root }),
  // settings
  appPaths: () => invoke<AppPaths>("app_paths"),
  loadGlobalSettings: () => invoke<Record<string, any>>("settings_load_global"),
  saveGlobalSettings: (value: unknown) => invoke<void>("settings_save_global", { value }),
  projectRead: (root: string, name: string) => invoke<any>("project_read_json", { root, name }),
  projectWrite: (root: string, name: string, value: unknown) => invoke<void>("project_write_json", { root, name, value }),
  stateRead: () => invoke<any>("state_read"),
  stateWrite: (value: unknown) => invoke<void>("state_write", { value }),
  themesList: () => invoke<any[]>("themes_list"),
  pluginsList: () => invoke<any[]>("plugins_list"),
  pluginReadFile: (id: string, file: string) => invoke<string>("plugin_read_file", { id, file }),
  pluginInstall: (source: string) => invoke<{ id: string; name: string; version: string; replaced_version: string | null; dir: string }>("plugin_install", { source }),
  pluginUninstall: (id: string) => invoke<void>("plugin_uninstall", { id }),
  pluginScaffold: (id: string, name: string) => invoke<string>("plugin_scaffold", { id, name }),
  pluginPackage: (id: string, dest: string) => invoke<void>("plugin_package", { id, dest }),
  pluginFs: (req: { op: "read" | "write" | "list" | "exists"; path: string; content?: string; roots: string[] }) => invoke<any>("plugin_fs", { req }),
  pluginHttp: (req: { url: string; method?: string; headers?: Record<string, string>; body?: string; allowed_hosts: string[] }) =>
    invoke<{ status: number; headers: Record<string, string>; body: string }>("plugin_http", { req }),
  // perl
  perlDetect: () => invoke<PerlInfo[]>("perl_detect"),
  perlInfo: (perl: string, includes: string[]) => invoke<PerlInfo>("perl_info", { perl, includes }),
  perlCheck: (req: { perl: string; includes: string[]; file: string; text: string; critic: boolean; critic_severity?: number; project_root?: string | null }) =>
    invoke<Diagnostic[]>("perl_check", { req }),
  perlTidy: (perl: string, text: string, projectRoot: string | null) => invoke<string>("perl_tidy", { perl, text, projectRoot }),
  indexBuild: (root: string | null, perl: string, includes: string[]) => invoke<IndexSummary>("index_build", { root, perl, includes }),
  indexUpdateFile: (path: string, text: string) => invoke<void>("index_update_file", { path, text }),
  indexModules: (prefix: string, limit = 200) => invoke<ModuleEntry[]>("index_modules", { prefix, limit }),
  indexModuleInfo: (name: string) => invoke<ModuleInfo | null>("index_module_info", { name }),
  indexMissingModules: (names: string[]) => invoke<string[]>("index_missing_modules", { names }),
  findDefinition: (name: string, pkg?: string | null) => invoke<Location[]>("index_find_definition", { name, package: pkg ?? null }),
  workspaceSymbols: (query: string, limit = 200) => invoke<Location[]>("index_workspace_symbols", { query, limit }),
  moduleExports: (names: string[]) => invoke<Record<string, [string[], string[]]>>("index_module_exports", { names }),
  outline: (text: string) => invoke<FileSymbols>("perl_outline", { text }),
  // run / test / debug
  runStart: (config: RunConfig) => invoke<number>("run_start", { config }),
  runStop: (id: number) => invoke<void>("run_stop", { id }),
  runWriteStdin: (id: number, data: string) => invoke<void>("run_write_stdin", { id, data }),
  testsRun: (req: { perl: string; includes: string[]; root: string; files: string[] }) => invoke<TestFileResult[]>("tests_run", { req }),
  testsDiscover: (root: string) => invoke<string[]>("tests_discover", { root }),
  debugStart: (launch: { config: RunConfig; breakpoints: Record<string, { line: number; condition?: string | null }[]>; stop_on_entry: boolean }) =>
    invoke<number>("debug_start", { launch }),
  debugRequest: (session: number, message: Record<string, unknown>) => invoke<any>("debug_request", { session, message }),
  debugEnd: (session: number) => invoke<void>("debug_end", { session }),
  // terminal
  termOpen: (cwd: string | null, shell: string | null, cols: number, rows: number, env?: Record<string, string>) =>
    invoke<number>("term_open", { cwd, shell, cols, rows, env: env ?? null }),
  termWrite: (id: number, data: string) => invoke<void>("term_write", { id, data }),
  termResize: (id: number, cols: number, rows: number) => invoke<void>("term_resize", { id, cols, rows }),
  termClose: (id: number) => invoke<void>("term_close", { id }),
  // search
  search: (query: SearchQuery) => invoke<SearchMatch[]>("search_project", { query }),
  replaceInFiles: (query: SearchQuery, replacement: string, files: string[]) => invoke<number>("replace_in_files", { query, replacement, files }),
  // git
  gitStatus: (root: string) => invoke<GitStatus>("git_status", { root }),
  gitLineChanges: (root: string, file: string) => invoke<LineChange[]>("git_line_changes", { root, file }),
  gitHeadContent: (root: string, file: string) => invoke<string>("git_head_content", { root, file }),
  gitStage: (root: string, files: string[], stage: boolean) => invoke<void>("git_stage", { root, files, stage }),
  gitCommit: (root: string, message: string, amend: boolean) => invoke<string>("git_commit", { root, message, amend }),
  gitLog: (root: string, limit: number) => invoke<{ hash: string; author: string; date: string; subject: string }[]>("git_log", { root, limit }),
  // cgi server
  cgiServerStart: (config: { perl: string; includes: string[]; docroot: string; port: number; env: Record<string, string> }) => invoke<string>("cgi_server_start", { config }),
  cgiServerStop: () => invoke<void>("cgi_server_stop"),
  // lsp
  lspStart: (program: string, args: string[], cwd: string | null) => invoke<void>("lsp_start", { program, args, cwd }),
  lspSend: (message: unknown) => invoke<void>("lsp_send", { message }),
  lspStop: () => invoke<void>("lsp_stop"),
};
