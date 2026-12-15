// Builds the `srcdoc` documents for plugin sandboxes and plugin panels.
//
// Both are loaded into <iframe sandbox="allow-scripts">: an opaque origin, so no access to
// the IDE's DOM, storage or Tauri IPC. A Content-Security-Policy <meta> additionally blocks
// every network request (connect-src 'none') and any script that isn't inline or a blob:
// URL, so plugins cannot fetch or import remote code; they go through the host API instead.
import { sandboxRuntime } from "./runtime";

export const SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";
export const PANEL_CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";

/** Remove IPC entry points a webview may have injected into child frames. Self-contained. */
function scrubIpc(): { found: string[]; remaining: string[] } {
  const w: any = window;
  const names = ["__TAURI_INTERNALS__", "__TAURI__", "__TAURI_IPC__", "__TAURI_METADATA__", "__TAURI_POST_MESSAGE__", "ipc"];
  const found: string[] = [];
  for (const n of names) {
    let present = false;
    try {
      present = n in w && w[n] != null;
    } catch (e) {
      present = false;
    }
    if (!present) continue;
    found.push(n);
    try {
      delete w[n];
    } catch (e) {
      /* non-configurable */
    }
    try {
      if (w[n] != null) Object.defineProperty(w, n, { value: undefined, writable: false, configurable: false });
    } catch (e) {
      /* ignore */
    }
  }
  try {
    if (w.chrome && w.chrome.webview) {
      found.push("chrome.webview");
      try {
        delete w.chrome.webview;
      } catch (e) {
        /* ignore */
      }
      try {
        if (w.chrome.webview) Object.defineProperty(w.chrome, "webview", { value: undefined, writable: false, configurable: false });
      } catch (e) {
        /* ignore */
      }
    }
  } catch (e) {
    /* ignore */
  }
  const remaining = names.filter((n) => {
    try {
      return w[n] != null;
    } catch (e) {
      return false;
    }
  });
  try {
    if (w.chrome && w.chrome.webview) remaining.push("chrome.webview");
  } catch (e) {
    /* ignore */
  }
  return { found, remaining };
}

/** Runs first inside a plugin frame. Self-contained (serialised into the srcdoc). */
function frameBoot(runtime: (port: any, mode: string, scope: any) => void, scrub: () => { found: string[]; remaining: string[] }) {
  const ipc = scrub();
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
    port.postMessage({ t: "frame", info: { ipcFound: ipc.found, ipcRemaining: ipc.remaining, parentBlocked } });
    const runInFrame = () => runtime(port, "frame", window);
    // Prefer a Worker so a busy plugin can't freeze the IDE, but only if the Worker is also
    // under the CSP (probe: a data: fetch must fail inside it).
    let probe: Worker;
    try {
      const probeSrc = "try{fetch('data:text/plain,x').then(function(){postMessage('open')},function(){postMessage('blocked')})}catch(e){postMessage('blocked')}";
      probe = new Worker(URL.createObjectURL(new Blob([probeSrc], { type: "text/javascript" })));
    } catch (err) {
      runInFrame();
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
      if (!useWorker) return runInFrame();
      try {
        const src = "self.__camelImport=function(u){return import(u)};self.onmessage=function(e){self.onmessage=null;(" + runtime.toString() + ")(e.data.port,'worker',self)};";
        const w = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
        w.onerror = (ev) => port.postMessage({ t: "log", level: "error", text: "Worker error: " + (ev.message || "unknown") });
        w.postMessage({ port }, [port]);
      } catch (err) {
        runInFrame();
      }
    };
    probe.onmessage = (m) => decide(m.data === "blocked");
    probe.onerror = () => decide(false);
    setTimeout(() => decide(false), 1500);
  });
}

/** Runs first inside a panel frame and gives the panel's own scripts `window.camelcode`. */
function panelBridge(scrub: () => { found: string[]; remaining: string[] }) {
  scrub();
  let port: MessagePort | null = null;
  const queue: any[] = [];
  const handlers: ((data: any) => void)[] = [];
  const send = (m: any) => (port ? port.postMessage(m) : queue.push(m));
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
  window.addEventListener("message", (e: MessageEvent) => {
    if (port || e.source !== window.parent || !e.data || e.data.t !== "init" || !e.ports || !e.ports[0]) return;
    port = e.ports[0];
    applyVars(e.data.vars);
    if (e.data.themeType) document.documentElement.style.colorScheme = e.data.themeType;
    port.onmessage = (ev) => {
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
    for (const m of queue.splice(0)) port.postMessage(m);
    port.postMessage({ t: "ready" });
  });
}

const esc = (s: string) => s.replace(/<\/script/gi, "<\\/script");

/** Kept as a string so no bundler rewrites the import() (the runtime is serialised with toString). */
const IMPORT_SHIM = "window.__camelImport=function(u){return import(u)};";

export function sandboxSrcdoc(): string {
  const boot = `(${frameBoot.toString()})(${sandboxRuntime.toString()}, ${scrubIpc.toString()});`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}"><script>${IMPORT_SHIM}${esc(boot)}</script></head><body></body></html>`;
}

/**
 * Wrap a plugin's panel HTML: CSP first, then theme variables and the bridge, then the
 * plugin's own markup (its <html>/<head> wrappers are dropped; browsers accept the rest).
 */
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
  const bridge = `(${panelBridge.toString()})(${scrubIpc.toString()});`;
  return (
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PANEL_CSP}">` +
    `<style>:root{${rootVars}}html,body{margin:0;background:var(--c-panel-background);color:var(--c-foreground);font-family:var(--ui-font);font-size:var(--ui-font-size,13px)}a{color:var(--c-accent)}</style>` +
    `<script>${esc(bridge)}</script></head>${body}</html>`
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
