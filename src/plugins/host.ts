// Plugin host (v1): loads plugins from <config>/plugins/<id>/. Declarative contributions
// (themes, snippets) need no code; `main` (an ES module) is imported and its `activate(api)`
// called with the CamelCode API. Plugins run with the IDE's privileges, so CamelCode asks the
// user to trust a plugin once before running its code.
import { api, listen } from "../ipc/api";
import { registerCommand, runCommand } from "../app/commands";
import { getState, setState, notify } from "../app/store";
import { pluginEvents } from "./events";
import type { CamelCodeAPI, PluginManifest } from "./api";
import * as editor from "../editor/manager";
import { SNIPPETS } from "../editor/snippets";
import { loadThemeFile, type Theme } from "../themes/themes";
import { applyCurrentTheme } from "../app/project";
import { askConfirm } from "../app/modal";
import { join } from "../app/paths";

export interface LoadedPlugin {
  manifest: PluginManifest;
  status: "active" | "disabled" | "error" | "untrusted" | "declarative";
  error?: string;
  dispose: (() => void)[];
}

export const loadedPlugins: LoadedPlugin[] = [];
const TRUST_KEY = "camelcode.trustedPlugins";

function trusted(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(TRUST_KEY) ?? "{}");
  } catch {
    return {};
  }
}

export function validateManifest(m: any): string | null {
  if (!m || typeof m !== "object") return "manifest.json is not an object";
  if (!m.id || !/^[a-z0-9][a-z0-9._-]*$/.test(m.id)) return "manifest.id must be lowercase letters, digits, '.', '_' or '-'";
  if (!m.name) return "manifest.name is required";
  if (!m.version) return "manifest.version is required";
  if (m.main && (typeof m.main !== "string" || m.main.includes(".."))) return "manifest.main must be a relative path inside the plugin";
  if (m.permissions && !Array.isArray(m.permissions)) return "manifest.permissions must be an array";
  return null;
}

function makeApi(m: PluginManifest, disposers: (() => void)[]): CamelCodeAPI {
  const can = (p: string) => (m.permissions ?? []).includes(p as any);
  return {
    version: "1.0.0",
    plugin: { id: m.id, dir: m.dir ?? "" },
    commands: {
      register(id, title, run, keys) {
        disposers.push(registerCommand({ id: `${m.id}.${id}`, title, category: m.name, run, keys, plugin: m.id }));
      },
      execute: (id, arg) => runCommand(id, arg),
    },
    statusBar: {
      add(item) {
        const id = `${m.id}.${item.id}`;
        const entry = { id, text: item.text, tooltip: item.tooltip, onClick: item.command ? () => runCommand(item.command!) : undefined };
        setState((s) => ({ pluginStatusItems: [...s.pluginStatusItems.filter((x) => x.id !== id), entry] }));
        const remove = () => setState((s) => ({ pluginStatusItems: s.pluginStatusItems.filter((x) => x.id !== id) }));
        disposers.push(remove);
        return {
          update: (text: string) => setState((s) => ({ pluginStatusItems: s.pluginStatusItems.map((x) => (x.id === id ? { ...x, text } : x)) })),
          remove,
        };
      },
    },
    editor: {
      activeFile: () => getState().active,
      getText: (path) => editor.getText(path ?? getState().active ?? ""),
      insertText: (t) => editor.insertText(t),
      selection: () => editor.editorSelectionText(),
      open: (path, line) => editor.openFile(path, { line }),
      onDidOpen: (fn) => {
        const d = pluginEvents.on("didOpen", fn);
        disposers.push(d);
        return d;
      },
      onDidSave: (fn) => {
        const d = pluginEvents.on("didSave", fn);
        disposers.push(d);
        return d;
      },
    },
    diagnostics: {
      registerProvider(languages, provide) {
        const run = async (e: { path: string; language: string; text: string }) => {
          if (!languages.includes(e.language) && !languages.includes("*")) return;
          try {
            const diags = await provide(e.path, e.text);
            editor.setFileDiagnostics(e.path, diags.map((d) => ({ ...d, file: e.path, source: m.id })), `plugin:${m.id}`);
          } catch (err) {
            console.error(`[${m.id}] diagnostics provider failed`, err);
          }
        };
        disposers.push(pluginEvents.on("didOpen", run), pluginEvents.on("didSave", run));
      },
    },
    completion: {
      register(language, provide) {
        disposers.push(
          editor.registerCompletionSource(language, async (ctx) => {
            const line = ctx.state.doc.lineAt(ctx.pos);
            const word = ctx.matchBefore(/\w*/);
            const items = await provide({ text: ctx.state.doc.toString(), pos: ctx.pos, lineBefore: line.text.slice(0, ctx.pos - line.from) });
            if (!items?.length) return null;
            return { from: word ? word.from : ctx.pos, options: items.map((i) => ({ label: i.label, detail: i.detail, type: i.type ?? "text", apply: i.insert })) };
          }),
        );
      },
    },
    snippets: {
      register(language, label, body, detail) {
        const s = { language, label, body, detail: detail ?? m.name };
        SNIPPETS.push(s);
        disposers.push(() => {
          const i = SNIPPETS.indexOf(s);
          if (i >= 0) SNIPPETS.splice(i, 1);
        });
      },
    },
    themes: {
      register(json) {
        const th = loadThemeFile(json);
        if (!th) return;
        (th as any).plugin = m.id;
        setState((s) => ({ themes: [...s.themes.filter((t) => t.id !== th.id), th] }));
        applyCurrentTheme();
        disposers.push(() => setState((s) => ({ themes: s.themes.filter((t) => t.id !== th.id) })));
      },
    },
    workspace: { root: () => getState().root, settings: () => ({ ...getState().settings }) },
    notifications: { show: (message, kind = "info") => notify(kind, `${m.name}: ${message}`) },
    async exec(program, args, opts) {
      if (!can("exec")) throw new Error(`Plugin ${m.id} lacks the "exec" permission`);
      return execCapture(program, args, opts?.cwd ?? getState().root ?? undefined);
    },
    events: {
      on(event, fn) {
        const d = pluginEvents.on(event, fn);
        disposers.push(d);
        return d;
      },
    },
  };
}

/** Run a program through the run backend and collect its output. */
async function execCapture(program: string, args: string[], cwd?: string) {
  // Use perl as a portable launcher: `perl -e 'exec @ARGV' program args...`.
  // Listeners are attached before the process starts so no early output is lost.
  let id: number | null = null;
  const early: any[] = [];
  let stdout = "";
  let stderr = "";
  let finish: (r: { code: number | null; stdout: string; stderr: string }) => void = () => {};
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((r) => (finish = r));
  const handle = (kind: "out" | "exit", p: any) => {
    if (id === null) return early.push([kind, p]);
    if (p.id !== id) return;
    if (kind === "out") {
      if (p.stream === "stdout") stdout += p.data;
      else stderr += p.data;
    } else {
      un1();
      un2();
      finish({ code: p.code, stdout, stderr });
    }
  };
  const un1 = await listen<any>("run-output", (p) => handle("out", p));
  const un2 = await listen<any>("run-exit", (p) => handle("exit", p));
  try {
    id = await api.runStart({ perl: getState().settings["perl.path"], script: "-e", args: ["exec { $ARGV[0] } @ARGV or die qq{cannot run $ARGV[0]: $!\\n}", program, ...args], perl_flags: [], includes: [], cwd: cwd ?? "", env: {}, mode: "script", cgi: null, stdin: "" });
  } catch (e) {
    un1();
    un2();
    throw e;
  }
  for (const [kind, p] of early.splice(0)) handle(kind, p);
  return done;
}

async function activatePlugin(m: PluginManifest): Promise<LoadedPlugin> {
  const lp: LoadedPlugin = { manifest: m, status: "declarative", dispose: [] };
  const disabled = getState().settings["plugins.disabled"];
  if (disabled.includes(m.id)) {
    lp.status = "disabled";
    return lp;
  }
  const err = validateManifest(m);
  if (err) return { ...lp, status: "error", error: err };
  const pluginApi = makeApi(m, lp.dispose);
  // Declarative contributions
  for (const file of m.contributes?.themes ?? []) {
    try {
      pluginApi.themes.register({ ...JSON.parse(await api.pluginReadFile(m.id, file)), file: join(m.dir ?? "", file) });
    } catch (e) {
      console.warn(`[${m.id}] theme ${file}:`, e);
    }
  }
  for (const s of m.contributes?.snippets ?? []) pluginApi.snippets.register(s.language, s.label, s.body, s.detail);
  if (!m.main) return lp;
  // Code plugins need a one-time trust decision (re-asked when the version changes).
  const t = trusted();
  if (t[m.id] !== m.version) {
    const perms = (m.permissions ?? []).length ? ` It requests: ${m.permissions!.join(", ")}.` : "";
    const answer = await askConfirm("Enable plugin?", `"${m.name}" ${m.version} wants to run code inside CamelCode.${perms} Only enable plugins you trust.`, [
      { label: "Not now", value: "no" },
      { label: "Trust and enable", value: "yes", primary: true },
    ]);
    if (answer !== "yes") return { ...lp, status: "untrusted" };
    localStorage.setItem(TRUST_KEY, JSON.stringify({ ...t, [m.id]: m.version }));
  }
  try {
    const source = await api.pluginReadFile(m.id, m.main);
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const mod = await import(/* @vite-ignore */ url);
    URL.revokeObjectURL(url);
    if (typeof mod.activate !== "function") throw new Error("main module does not export activate(api)");
    const deactivate = await mod.activate(pluginApi);
    if (typeof deactivate === "function") lp.dispose.push(deactivate);
    if (typeof mod.deactivate === "function") lp.dispose.push(() => mod.deactivate());
    lp.status = "active";
  } catch (e) {
    lp.status = "error";
    lp.error = String(e);
    notify("error", `Plugin ${m.name} failed to load: ${e}`);
  }
  return lp;
}

export async function loadPlugins() {
  const manifests = (await api.pluginsList().catch(() => [])) as PluginManifest[];
  for (const m of manifests) loadedPlugins.push(await activatePlugin(m));
  setState({ statusMessage: loadedPlugins.length ? `${loadedPlugins.filter((p) => p.status === "active" || p.status === "declarative").length} plugin(s) loaded` : "" });
}

export async function reloadPlugins() {
  for (const p of loadedPlugins.splice(0)) for (const d of p.dispose) try { d(); } catch { /* ignore */ }
  await loadPlugins();
}

export type { Theme };
