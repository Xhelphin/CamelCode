// Builds the `srcdoc` documents for plugin sandboxes and plugin panels.
//
// Both are loaded into <iframe sandbox="allow-scripts">: an opaque origin, so no access to
// the IDE's DOM, storage or Tauri IPC. A Content-Security-Policy <meta> additionally blocks
// every network request (connect-src 'none') and any script that isn't inline or a blob:
// URL, so plugins cannot fetch or import remote code; they go through the host API instead.
import { sandboxRuntime } from "./runtime";

export const SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";
export const PANEL_CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";

export interface IpcReport {
  /** Injected IPC objects that were deleted outright. */
  removed: string[];
  /** Objects that could not be deleted but whose functions were all replaced with stubs. */
  neutralised: string[];
  /** Objects that still expose a callable function after scrubbing. */
  live: string[];
  /** Message channels to the native side (WebView2 / WebKit) that are still callable. */
  transports: string[];
  /**
   * Channels removed from the window whose functions could not be stubbed: an injected
   * helper may still hold a reference to one, so `live` objects are only harmless without these.
   */
  detached: string[];
}

/**
 * Objects in `live` are harmless when every way they could reach the native side is dead:
 * no message channel is reachable or detached-but-callable, and the CSP refuses the IPC
 * endpoint. They are plain JS in the frame's own realm; with no channel left they can't send.
 */
export function liveIsInert(c: { transports?: string[]; detached?: string[]; ipcFetchBlocked?: boolean }): boolean {
  return !c.transports?.length && !c.detached?.length && !!c.ipcFetchBlocked;
}

/**
 * Remove, or failing that disable, IPC entry points a webview injected into this frame.
 * WebView2 runs the app's init scripts in child frames too and defines `__TAURI_INTERNALS__`
 * and `ipc` as non-configurable, so they can't be deleted: every function reachable from them
 * (own properties, nested objects and their prototype chains) is replaced with a stub and the
 * objects are frozen. Self-contained: it is serialised into the sandbox documents.
 */
export function scrubIpc(target?: any): IpcReport {
  const w: any = target || window;
  const report: IpcReport = { removed: [], neutralised: [], live: [], transports: [], detached: [] };
  const STUB = function camelcodeIpcDisabled() {
    throw new Error("IPC is not available to plugins");
  };
  // Never touch shared built-in prototypes (EventTarget, Object, ...): only objects the
  // webview injected and their own classes. Everything on the window's chain is shared.
  const stop: any[] = [Object.prototype, Function.prototype];
  for (const c of ["Object", "Function", "Array", "Promise", "Map", "Set", "Error", "EventTarget", "Node", "Window"]) {
    try {
      if (w[c] && w[c].prototype) stop.push(w[c].prototype);
    } catch (e) {
      /* ignore */
    }
  }
  try {
    for (let p = Object.getPrototypeOf(w); p; p = Object.getPrototypeOf(p)) stop.push(p);
  } catch (e) {
    /* ignore */
  }
  const get = (o: any, k: PropertyKey) => {
    try {
      return o[k];
    } catch (e) {
      return undefined;
    }
  };
  // Replace every function reachable from `obj` (depth-limited). Returns false if one survives.
  const neuter = (obj: any, depth: number, seen: Set<any>): boolean => {
    if (obj == null || (typeof obj !== "object" && typeof obj !== "function")) return true;
    if (seen.has(obj) || obj === w || stop.indexOf(obj) >= 0) return true;
    seen.add(obj);
    let ok = true;
    for (let level = obj; level && stop.indexOf(level) < 0; level = Object.getPrototypeOf(level)) {
      let keys: PropertyKey[] = [];
      try {
        keys = Reflect.ownKeys(level);
      } catch (e) {
        return false;
      }
      for (const k of keys) {
        if (k === "constructor") continue;
        let d: PropertyDescriptor | undefined;
        try {
          d = Object.getOwnPropertyDescriptor(level, k);
        } catch (e) {
          d = undefined;
        }
        if (!d) continue;
        const v = "value" in d ? d.value : undefined;
        if (d.get || d.set || typeof v === "function") {
          if (v === STUB) continue;
          try {
            delete level[k];
          } catch (e) {
            /* ignore */
          }
          try {
            if (Object.getOwnPropertyDescriptor(level, k)) Object.defineProperty(level, k, { value: STUB, writable: false, configurable: false });
          } catch (e) {
            /* ignore */
          }
          let after: PropertyDescriptor | undefined;
          try {
            after = Object.getOwnPropertyDescriptor(level, k);
          } catch (e) {
            after = undefined;
          }
          if (after && (after.get || after.set || (typeof after.value === "function" && after.value !== STUB))) {
            // A plain writable data property might still accept assignment.
            try {
              level[k] = STUB;
            } catch (e) {
              /* ignore */
            }
            if (get(level, k) !== STUB) ok = false;
          }
        } else if (v && typeof v === "object" && depth > 0) {
          if (!neuter(v, depth - 1, seen)) ok = false;
        }
      }
      try {
        Object.freeze(level);
      } catch (e) {
        /* ignore */
      }
    }
    return ok;
  };
  const scrubGlobal = (holder: any, name: string, label: string, list: "live" | "transports") => {
    let present = false;
    try {
      present = holder != null && name in holder && holder[name] != null;
    } catch (e) {
      present = false;
    }
    if (!present) return;
    // A native channel is stubbed before it is removed, so a reference an injected helper
    // captured earlier is dead too (each frame has its own copy of these objects).
    let channelDead = false;
    if (list === "transports") {
      const v0 = get(holder, name);
      channelDead = typeof v0 !== "function" && neuter(v0, 3, new Set());
    }
    try {
      delete holder[name];
    } catch (e) {
      /* non-configurable */
    }
    try {
      if (holder[name] != null) Object.defineProperty(holder, name, { value: undefined, writable: false, configurable: false });
    } catch (e) {
      /* ignore */
    }
    const v = get(holder, name);
    if (v == null) {
      report.removed.push(label);
      if (list === "transports" && !channelDead) report.detached.push(label);
      return;
    }
    if (channelDead || (typeof v !== "function" && neuter(v, 3, new Set()))) report.neutralised.push(label);
    else report[list].push(label);
  };
  const names = ["__TAURI_INTERNALS__", "__TAURI__", "__TAURI_IPC__", "__TAURI_METADATA__", "__TAURI_POST_MESSAGE__", "ipc"];
  try {
    // Plugins inject their own helpers too, e.g. __TAURI_EVENT_PLUGIN_INTERNALS__.
    for (const k of Object.getOwnPropertyNames(w)) if (/^__TAURI/.test(k) && names.indexOf(k) < 0) names.push(k);
  } catch (e) {
    /* ignore */
  }
  for (const n of names) {
    scrubGlobal(w, n, n, "live");
  }
  // The native message channels themselves.
  scrubGlobal(get(w, "chrome"), "webview", "chrome.webview", "transports");
  const handlers = get(get(w, "webkit"), "messageHandlers");
  if (handlers != null) {
    // WebKit resolves handlers by name and does not enumerate them.
    for (const n of ["ipc", "__TAURI__", "external"]) {
      const h = get(handlers, n);
      if (h != null && !neuter(h, 2, new Set())) report.transports.push("webkit.messageHandlers." + n);
    }
  }
  return report;
}

/** Resolves true when requests to Tauri's IPC endpoints are refused (by the CSP). */
function probeIpcFetch(): Promise<boolean> {
  const f: any = (self as any).fetch;
  if (typeof f !== "function") return Promise.resolve(true);
  const one = (url: string) =>
    new Promise<boolean>((resolve) => {
      try {
        f(url, { method: "POST", body: "{}" }).then(
          () => resolve(false),
          () => resolve(true),
        );
      } catch (e) {
        resolve(true);
      }
      setTimeout(() => resolve(false), 3000);
    });
  return Promise.all([one("http://ipc.localhost/plugin_check"), one("ipc://localhost/plugin_check")]).then((r) => r[0] && r[1]);
}

/** Runs first inside a plugin frame. Self-contained (serialised into the srcdoc). */
function frameBoot(
  runtime: (port: any, mode: string, scope: any) => void,
  scrub: () => IpcReport,
  probeIpc: () => Promise<boolean>,
  inert: (c: { transports?: string[]; detached?: string[]; ipcFetchBlocked?: boolean }) => boolean,
) {
  const ipc = scrub();
  const ipcFetch = probeIpc();
  let parentBlocked = false;
  try {
    void (window.parent as any).document.body;
  } catch (e) {
    parentBlocked = true;
  }
  let started = false;
  window.addEventListener("message", (e: MessageEvent) => {
    if (started || e.source !== window.parent || !e.data || e.data.t !== "init" || !e.ports || !e.ports[0]) return;
    started = true;
    const port = e.ports[0];
    ipcFetch.then((ipcFetchBlocked) => {
      port.postMessage({ t: "frame", info: { ...ipc, ipcFetchBlocked, parentBlocked } });
      // A sandbox the host will refuse must not start any plugin code at all.
      if (ipc.transports.length || !ipcFetchBlocked || !parentBlocked) return;
      boot(port, inert({ ...ipc, ipcFetchBlocked }));
    });
  });
  function boot(port: MessagePort, liveInert: boolean) {
    const runInFrame = () => runtime(port, "frame", window);
    // Prefer a Worker so a busy plugin can't freeze the IDE, but only if the Worker is also
    // under the CSP (probe: a data: fetch must fail inside it).
    let probe: Worker;
    try {
      const probeSrc = "try{fetch('data:text/plain,x').then(function(){postMessage('open')},function(){postMessage('blocked')})}catch(e){postMessage('blocked')}";
      probe = new Worker(URL.createObjectURL(new Blob([probeSrc], { type: "text/javascript" })));
    } catch (err) {
      decideNoWorker();
      return;
    }
    let decided = false;
    const decide = (useWorker: boolean) => {
      if (decided) return;
      decided = true;
      try {
        probe.terminate();
      } catch (err) {
        /* ignore */
      }
      // Frame mode would run plugin code beside the injected objects: only if they are dead.
      if (!useWorker) return decideNoWorker();
      try {
        const src = "self.__camelImport=function(u){return import(u)};self.onmessage=function(e){self.onmessage=null;(" + runtime.toString() + ")(e.data.port,'worker',self)};";
        const w = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
        w.onerror = (ev) => port.postMessage({ t: "log", level: "error", text: "Worker error: " + (ev.message || "unknown") });
        w.postMessage({ port }, [port]);
      } catch (err) {
        decideNoWorker();
      }
    };
    function decideNoWorker() {
      if (ipc.live.length && !liveInert) port.postMessage({ t: "ready", mode: "frame", checks: { fetchBlocked: true, liveInFrame: ipc.live } });
      else runInFrame();
    }
    probe.onmessage = (m) => decide(m.data === "blocked");
    probe.onerror = () => decide(false);
    setTimeout(() => decide(false), 1500);
  }
}

/**
 * Runs first inside a panel frame and gives the panel's own scripts `window.camelcode`.
 * The plugin's scripts arrive inert (type="text/x-camelcode", see panelSrcdoc) and only run
 * once this frame has passed the same isolation check as plugin sandboxes.
 */
function panelBridge(
  scrub: () => IpcReport,
  probeIpc: () => Promise<boolean>,
  inert: (c: { transports?: string[]; detached?: string[]; ipcFetchBlocked?: boolean }) => boolean,
) {
  const ipc = scrub();
  let parentBlocked = false;
  try {
    void (window.parent as any).document.body;
  } catch (e) {
    parentBlocked = true;
  }
  const check = probeIpc().then((ipcFetchBlocked) => ({ ...ipc, ipcFetchBlocked, parentBlocked }));
  const domReady = new Promise<void>((r) => (document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", () => r()) : r()));
  let port: MessagePort | null = null;
  let ready = false;
  const queue: any[] = [];
  const handlers: ((data: any) => void)[] = [];
  const send = (m: any) => (port && ready ? port.postMessage(m) : queue.push(m));
  const applyVars = (vars: Record<string, string>) => {
    for (const k of Object.keys(vars || {})) document.documentElement.style.setProperty(k, vars[k]);
  };
  (window as any).camelcode = Object.freeze({
    postMessage: (data: any) => send({ t: "msg", data }),
    onMessage: (fn: (data: any) => void) => {
      handlers.push(fn);
    },
    /** Run one of this plugin's own commands. */
    executeCommand: (id: string, arg?: any) => send({ t: "command", id, arg }),
  });
  const verdict = Promise.all([check, domReady]).then(([c]) => {
    const problems: string[] = [];
    if (c.transports.length) problems.push("native message channel reachable: " + c.transports.join(", "));
    // Helpers that can't be stubbed are only a problem while a channel they could use survives.
    if (c.live.length && !inert(c)) problems.push("IPC objects could not be disabled: " + c.live.join(", "));
    if (!c.ipcFetchBlocked) problems.push("requests to the IPC endpoint are not blocked");
    if (!c.parentBlocked) problems.push("the panel can access the IDE window");
    if (problems.length) {
      // Drop the plugin's markup (and any inline handlers) and show why.
      const p = document.createElement("p");
      p.style.cssText = "padding:12px;color:var(--c-error,#e55)";
      p.textContent = "This panel was blocked: " + problems.join("; ") + ".";
      document.body.replaceChildren(p);
    } else {
      for (const old of Array.from(document.querySelectorAll('script[type="text/x-camelcode"]'))) {
        const el = document.createElement("script");
        const t = old.getAttribute("data-camelcode-type");
        if (t) el.type = t;
        el.textContent = old.textContent;
        old.replaceWith(el);
      }
    }
    return { report: c, problems };
  });
  window.addEventListener("message", (e: MessageEvent) => {
    if (port || e.source !== window.parent || !e.data || e.data.t !== "init" || !e.ports || !e.ports[0]) return;
    const p = e.ports[0];
    port = p;
    applyVars(e.data.vars);
    if (e.data.themeType) document.documentElement.style.colorScheme = e.data.themeType;
    verdict.then((v) => {
      p.postMessage({ t: "ready", check: v.report, problems: v.problems });
      if (v.problems.length) return;
      ready = true;
      p.onmessage = (ev) => {
        const m = ev.data;
        if (!m) return;
        if (m.t === "msg") {
          for (const h of handlers) {
            try {
              h(m.data);
            } catch (err) {
              console.error(err);
            }
          }
        } else if (m.t === "theme") {
          applyVars(m.vars);
          document.documentElement.style.colorScheme = m.themeType || "";
        }
      };
      for (const m of queue.splice(0)) p.postMessage(m);
    });
  });
}

const esc = (s: string) => s.replace(/<\/script/gi, "<\\/script");

/** Kept as a string so no bundler rewrites the import() (the runtime is serialised with toString). */
const IMPORT_SHIM = "window.__camelImport=function(u){return import(u)};";

export function sandboxSrcdoc(): string {
  const boot = `(${frameBoot.toString()})(${sandboxRuntime.toString()}, ${scrubIpc.toString()}, ${probeIpcFetch.toString()}, ${liveIsInert.toString()});`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}"><script>${IMPORT_SHIM}${esc(boot)}</script></head><body></body></html>`;
}

/**
 * Wrap a plugin's panel HTML: CSP first, then theme variables and the bridge, then the
 * plugin's own markup (its <html>/<head> wrappers are dropped; browsers accept the rest).
 */
/** Make the plugin's scripts inert until the panel bridge has checked the frame. */
export function deferScripts(html: string): string {
  return html.replace(/<script\b([^>]*)>/gi, (_m, attrs: string) => {
    const kept = attrs.replace(/\stype\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, (_t, v: string) => ` data-camelcode-type=${v}`);
    return `<script type="text/x-camelcode"${kept}>`;
  });
}

export function panelSrcdoc(pluginHtml: string, vars: Record<string, string>): string {
  const rootVars = Object.entries(vars)
    .map(([k, v]) => `${k}:${v.replace(/[<>]/g, "")}`)
    .join(";");
  const body = pluginHtml
    .replace(/<!doctype[^>]*>/i, "")
    .replace(/<\/?html[^>]*>/gi, "")
    .replace(/<head[^>]*>/i, "")
    .replace(/<\/head>/i, "")
    .replace(/<meta[^>]+http-equiv[^>]*>/gi, "");
  const bridge = `(${panelBridge.toString()})(${scrubIpc.toString()}, ${probeIpcFetch.toString()}, ${liveIsInert.toString()});`;
  return (
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PANEL_CSP}">` +
    `<style>:root{${rootVars}}html,body{margin:0;background:var(--c-panel-background);color:var(--c-foreground);font-family:var(--ui-font);font-size:var(--ui-font-size,13px)}a{color:var(--c-accent)}</style>` +
    `<script>${esc(bridge)}</script></head>${deferScripts(body)}</html>`
  );
}

/** Inline `<script src>` and `<link rel=stylesheet>` that point at files inside the plugin. */
export async function inlinePanelAssets(html: string, read: (file: string) => Promise<string>): Promise<string> {
  const local = (u: string) => !/^[a-z]+:|^\/\//i.test(u) && !u.includes("..");
  let out = html;
  for (const m of [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi)]) {
    if (!local(m[1])) continue;
    const src = await read(m[1]).catch(() => `console.error(${JSON.stringify("cannot load " + m[1])})`);
    out = out.replace(m[0], () => `<script>${esc(src)}</script>`);
  }
  for (const m of [...html.matchAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*>/gi)]) {
    const href = /\bhref=["']([^"']+)["']/i.exec(m[0])?.[1];
    if (!href || !local(href)) continue;
    const css = await read(href).catch(() => "");
    out = out.replace(m[0], () => `<style>${css.replace(/<\/style/gi, "<\\/style")}</style>`);
  }
  return out;
}
