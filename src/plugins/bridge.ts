// Host-side implementation of every API method a sandboxed plugin can call.
// Permission checks happen here, outside the plugin's reach.
import { api, listen, isTauri } from "../ipc/api";
import { openUrl } from "@tauri-apps/plugin-opener";
import { registerCommand, runCommand } from "../app/commands";
import { getState, setState, notify, useStore } from "../app/store";
import { pluginEvents } from "./events";
import type { PluginManifest } from "./api";
import * as editor from "../editor/manager";
import { SNIPPETS } from "../editor/snippets";
import { loadThemeFile } from "../themes/themes";
import { applyCurrentTheme } from "../app/project";
import { askInput } from "../app/modal";
import { relative } from "../app/paths";
import * as terminals from "../panels/terminals";

/** Most text a plugin may type into a terminal in one call. */
const MAX_TERMINAL_TEXT = 64 * 1024;

export interface Running {
  manifest: PluginManifest;
  /** Cleanup for everything the plugin registered. */
  dispose: (() => void)[];
  /** Commands implemented by the plugin's code. */
  commands: Map<string, (arg?: unknown) => Promise<unknown>>;
  panelHandlers: Map<string, Set<(msg: unknown) => Promise<unknown>>>;
  postToPanel: (panelId: string, msg: unknown) => void;
  revealPanel: (panelId: string) => void;
  log: (level: string, text: string) => void;
}

const has = (m: PluginManifest, p: string) => (m.permissions ?? []).includes(p as any);
const need = (m: PluginManifest, p: string) => {
  if (!has(m, p)) throw new Error(`this plugin does not have the "${p}" permission (add it to manifest.json)`);
};

export const settingKey = (pluginId: string, key: string) => `plugin.${pluginId}.${key}`;

export function pluginSettingValue(m: PluginManifest, key: string): unknown {
  const decl = m.contributes?.settings?.find((s) => s.key === key);
  const all = getState().settings as unknown as Record<string, unknown>;
  if (decl) {
    const v = all[settingKey(m.id, key)];
    return v === undefined ? decl.default ?? null : v;
  }
  return key in all ? all[key] : null;
}

/** Convert a glob (`**`, `*`, `?`, `{a,b}`) to a RegExp over /-separated relative paths. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end < 0) re += "\\{";
      else {
        re += "(?:" + glob.slice(i + 1, end).split(",").map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")).join("|") + ")";
        i = end;
      }
    } else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$");
}

function fsRoots(m: PluginManifest): string[] {
  return [getState().root ?? "", m.dir ?? ""].filter(Boolean);
}

/** Run a program through the run backend and collect its output. */
export async function execCapture(program: string, args: string[], cwd?: string) {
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

export function pickOne(items: any[], title?: string): Promise<unknown | null> {
  return new Promise((resolve) => {
    let picked = false;
    const norm = items.map((it) => (typeof it === "string" ? { label: it, value: it } : { label: String(it.label), detail: it.detail ? String(it.detail) : undefined, value: "value" in it ? it.value : it.label }));
    setState({
      dialog: {
        kind: "pick",
        data: { title: title ?? "", items: norm.map((it) => ({ label: it.label, detail: it.detail, run: () => { picked = true; resolve(it.value); } })) },
      },
    });
    const dialog = getState().dialog;
    const unsub = useStore.subscribe((s) => {
      if (s.dialog !== dialog) {
        unsub();
        if (!picked) setTimeout(() => !picked && resolve(null), 0);
      }
    });
  });
}

export function makeHandler(r: Running) {
  const m = r.manifest;
  const own = (d: () => void) => {
    r.dispose.push(d);
    return d;
  };
  /** Wrap an unsubscribe so it also leaves the dispose list. */
  const sub = (d: () => void) => {
    own(d);
    return () => {
      d();
      const i = r.dispose.indexOf(d);
      if (i >= 0) r.dispose.splice(i, 1);
    };
  };
  const fileEvents = (event: "didOpen" | "didSave", fn: any) => sub(pluginEvents.on(event, (e) => fn(e).catch((err: Error) => r.log("error", `${event} handler: ${err.message}`))));

  const methods: Record<string, (...a: any[]) => any> = {
    "commands.register": (id: string, fn: (arg?: unknown) => Promise<unknown>) => {
      if (typeof id !== "string" || typeof fn !== "function") throw new Error("commands.register(id, fn)");
      r.commands.set(id, fn);
      const full = `${m.id}.${id}`;
      // Commands not declared in the manifest still work, titled by their id.
      if (!m.contributes?.commands?.some((c) => c.id === id)) {
        own(registerCommand({ id: full, title: id, category: m.name, plugin: m.id, run: (arg) => fn(arg) }));
      }
    },
    "commands.execute": (id: string, arg?: unknown) => runCommand(id, arg),

    "statusBar.add": (item: { id: string; text: string; tooltip?: string; command?: string }) => {
      const id = `${m.id}.${item.id}`;
      const entry = { id, text: String(item.text ?? ""), tooltip: item.tooltip, onClick: item.command ? () => runCommand(item.command!.includes(".") ? item.command! : `${m.id}.${item.command}`) : undefined };
      setState((s) => ({ pluginStatusItems: [...s.pluginStatusItems.filter((x) => x.id !== id), entry] }));
      const remove = () => setState((s) => ({ pluginStatusItems: s.pluginStatusItems.filter((x) => x.id !== id) }));
      own(remove);
      return {
        update: (text: string) => setState((s) => ({ pluginStatusItems: s.pluginStatusItems.map((x) => (x.id === id ? { ...x, text: String(text) } : x)) })),
        remove,
      };
    },

    "editor.activeFile": () => {
      const a = getState().active;
      return a && !a.startsWith("diff:") ? a : null;
    },
    "editor.getText": (path?: string) => editor.getText(path ?? getState().active ?? ""),
    "editor.getSelection": () => editor.editorSelection(),
    "editor.replaceRange": (from: number, to: number, text: string) => editor.replaceRange(Number(from), Number(to), String(text)),
    "editor.insertText": (text: string) => editor.insertText(String(text)),
    "editor.wordAtCursor": () => editor.wordAtCursor(),
    "editor.open": (path: string, line?: number) => editor.openFile(String(path), { line }),
    "editor.onDidOpen": (fn: any) => fileEvents("didOpen", fn),
    "editor.onDidSave": (fn: any) => fileEvents("didSave", fn),

    "diagnostics.registerProvider": (languages: string[], provide: any) => {
      const run = async (e: { path: string; language: string; text: string }) => {
        if (!languages.includes(e.language) && !languages.includes("*")) return;
        try {
          const diags = (await provide(e.path, e.text)) ?? [];
          editor.setFileDiagnostics(
            e.path,
            diags.slice(0, 1000).map((d: any) => ({ line: Number(d.line) || 1, column: Number(d.column) || 0, severity: ["error", "warning", "info"].includes(d.severity) ? d.severity : "info", message: String(d.message ?? ""), file: e.path, source: m.id })),
            `plugin:${m.id}`,
          );
        } catch (err: any) {
          r.log("error", `diagnostics provider: ${err.message}`);
        }
      };
      own(pluginEvents.on("didOpen", run));
      own(pluginEvents.on("didSave", run));
      // Lint files that are already open.
      for (const t of getState().tabs) {
        const text = t.kind === "diff" ? undefined : editor.getText(t.path);
        if (text !== undefined) run({ path: t.path, language: String(t.language), text });
      }
    },

    "completion.register": (language: string, provide: any) => {
      own(
        editor.registerCompletionSource(language, async (ctx) => {
          const line = ctx.state.doc.lineAt(ctx.pos);
          const word = ctx.matchBefore(/\w*/);
          let items: any[] = [];
          try {
            items = (await provide({ text: ctx.state.doc.toString(), pos: ctx.pos, lineBefore: line.text.slice(0, ctx.pos - line.from) })) ?? [];
          } catch (err: any) {
            r.log("error", `completion provider: ${err.message}`);
          }
          if (!items.length) return null;
          return { from: word ? word.from : ctx.pos, options: items.slice(0, 500).map((i) => ({ label: String(i.label), detail: i.detail, type: i.type ?? "text", apply: i.insert })) };
        }),
      );
    },

    "snippets.register": (language: string, label: string, body: string, detail?: string) => {
      const s = { language, label, body, detail: detail ?? m.name };
      SNIPPETS.push(s);
      own(() => {
        const i = SNIPPETS.indexOf(s);
        if (i >= 0) SNIPPETS.splice(i, 1);
      });
    },

    "themes.register": (json: unknown) => {
      const th = loadThemeFile(json);
      if (!th) throw new Error("not a valid theme");
      (th as any).plugin = m.id;
      setState((s) => ({ themes: [...s.themes.filter((t) => t.id !== th.id), th] }));
      applyCurrentTheme();
      own(() => setState((s) => ({ themes: s.themes.filter((t) => t.id !== th.id) })));
    },

    "workspace.root": () => getState().root,
    "workspace.findFiles": async (glob: string, limit = 1000) => {
      const root = getState().root;
      if (!root) return [];
      const re = globToRegExp(String(glob));
      const files = await api.listFiles(root);
      return files.filter((f) => re.test(relative(root, f))).slice(0, Math.min(Number(limit) || 1000, 10000));
    },

    "settings.get": (key: string) => pluginSettingValue(m, String(key)),
    "settings.onDidChange": (fn: any) =>
      sub(
        pluginEvents.on("settingsChanged", (e: { key: string; value: unknown }) => {
          const prefix = `plugin.${m.id}.`;
          const key = e.key.startsWith(prefix) ? e.key.slice(prefix.length) : e.key.startsWith("plugin.") ? null : e.key;
          if (key !== null) fn({ key, value: e.value }).catch(() => {});
        }),
      ),

    "notifications.show": (message: string, kind: any = "info") => notify(["info", "warning", "error", "success"].includes(kind) ? kind : "info", `${m.name}: ${String(message)}`),
    "window.showQuickPick": (items: any[], opts?: { title?: string }) => pickOne(Array.isArray(items) ? items.slice(0, 5000) : [], opts?.title ?? m.name),
    "window.openExternal": async (url: string) => {
      const u = new URL(String(url));
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("only http(s) links can be opened");
      if (isTauri) await openUrl(u.href);
      else window.open(u.href, "_blank", "noopener");
    },
    "window.showInput": (prompt: string, opts?: { value?: string; title?: string }) => askInput(opts?.title ?? m.name, opts?.value ?? "", { message: String(prompt) }),

    "panels.postMessage": (panelId: string, msg: unknown) => r.postToPanel(String(panelId), msg),
    "panels.onMessage": (panelId: string, fn: any) => {
      const id = String(panelId);
      if (!r.panelHandlers.has(id)) r.panelHandlers.set(id, new Set());
      r.panelHandlers.get(id)!.add(fn);
      return sub(() => r.panelHandlers.get(id)?.delete(fn));
    },
    "panels.reveal": (panelId: string) => r.revealPanel(String(panelId)),

    "fs.readFile": (path: string) => (need(m, "fs"), api.pluginFs({ op: "read", path: String(path), roots: fsRoots(m) })),
    "fs.writeFile": async (path: string, content: string) => {
      need(m, "fs");
      await api.pluginFs({ op: "write", path: String(path), content: String(content), roots: fsRoots(m) });
      editor.reloadIfClean(String(path));
    },
    "fs.list": (path: string) => (need(m, "fs"), api.pluginFs({ op: "list", path: String(path), roots: fsRoots(m) })),
    "fs.exists": (path: string) => (need(m, "fs"), api.pluginFs({ op: "exists", path: String(path), roots: fsRoots(m) })),

    "net.fetch": (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
      need(m, "network");
      return api.pluginHttp({ url: String(url), method: init?.method, headers: init?.headers ?? {}, body: init?.body, allowed_hosts: m.network?.hosts ?? [] });
    },

    exec: (program: string, args: string[], opts?: { cwd?: string }) => {
      need(m, "exec");
      return execCapture(String(program), (args ?? []).map(String), opts?.cwd ?? getState().root ?? undefined);
    },

    "terminal.create": (opts?: { title?: string; cwd?: string; shell?: string; env?: Record<string, string> }) => {
      need(m, "terminal");
      if (!isTauri) throw new Error("terminals need the desktop app");
      const o = opts && typeof opts === "object" ? opts : {};
      const env: Record<string, string> = {};
      if (o.env && typeof o.env === "object") for (const [k, v] of Object.entries(o.env)) env[String(k)] = String(v);
      const key = terminals.openTerminal(
        { title: String(o.title || "Terminal").slice(0, 60), owner: m.id, cwd: o.cwd ? String(o.cwd) : getState().root, shell: o.shell ? String(o.shell) : null, env },
        false,
      );
      // The plugin's tabs go away with it (disabled, reloaded or uninstalled).
      const close = () => terminals.closeTerminal(key);
      const forget = sub(close);
      return {
        id: key,
        sendText: (text: string, addNewLine = true) => {
          const t = String(text ?? "");
          if (t.length > MAX_TERMINAL_TEXT) throw new Error(`sendText takes at most ${MAX_TERMINAL_TEXT} characters`);
          terminals.sendText(key, addNewLine ? `${t}\r` : t);
        },
        show: () => terminals.showTerminal(key),
        dispose: () => forget(),
      };
    },
    "terminal.onDidClose": (fn: any) => {
      need(m, "terminal");
      return sub(terminals.onTerminalClosed((key, owner) => {
        if (owner === m.id) fn(key).catch(() => {});
      }));
    },

    "events.on": (event: string, fn: any) => sub(pluginEvents.on(String(event), (p) => fn(p).catch(() => {}))),
  };

  return {
    methods: Object.keys(methods),
    handle: (method: string, args: any[]) => {
      const fn = methods[method];
      if (!fn) throw new Error(`unknown API method ${method}`);
      return fn(...args);
    },
  };
}
