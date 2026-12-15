// The plugin-side runtime. This function is serialised with `.toString()` and runs inside the
// sandbox (a Web Worker, or the sandboxed iframe itself as a fallback), so it must be fully
// self-contained: no imports, no references to anything outside its body.
//
// Protocol (structured-clone messages over a MessagePort):
//   host → plugin  {t:"load", id, dir, version, source, methods}   start the plugin
//                  {t:"result"|"error", id, value|message}         reply to a call
//                  {t:"invoke", rid, cb, args}                     call a plugin callback
//                  {t:"ping", n} / {t:"unload"}
//   plugin → host  {t:"ready", mode, checks}                       runtime started
//                  {t:"call", id, method, args}                    API call
//                  {t:"cbResult"|"cbError", rid, value|message}    callback reply
//                  {t:"activated"} / {t:"activateError", message}
//                  {t:"log", level, text} / {t:"pong", n}
// Functions crossing the boundary are replaced by references: plugin callbacks become
// {__cb:n}; host functions returned by the API (e.g. unsubscribe) become {__hfn:n}.

export function sandboxRuntime(port: any, mode: string, scope: any) {
  "use strict";
  let nextId = 1;
  let nextCb = 1;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  const callbacks = new Map<number, (...args: any[]) => any>();
  let mod: any = null;

  function encode(v: any, depth: number): any {
    if (depth > 20) return null;
    if (typeof v === "function") {
      const n = nextCb++;
      callbacks.set(n, v);
      return { __cb: n };
    }
    if (Array.isArray(v)) return v.map((x) => encode(x, depth + 1));
    if (v && typeof v === "object") {
      if (v instanceof Error) return { message: String(v.message) };
      const out: any = {};
      for (const k of Object.keys(v)) out[k] = encode(v[k], depth + 1);
      return out;
    }
    return v;
  }
  function decode(v: any): any {
    if (Array.isArray(v)) return v.map(decode);
    if (v && typeof v === "object") {
      if (typeof v.__hfn === "number") {
        const ref = v.__hfn;
        return (...args: any[]) => call("__hfn", [ref].concat(args));
      }
      const out: any = {};
      for (const k of Object.keys(v)) out[k] = decode(v[k]);
      return out;
    }
    return v;
  }
  function call(method: string, args: any[]): Promise<any> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      port.postMessage({ t: "call", id, method, args: encode(args, 0) });
    });
  }
  function fmt(args: any[]) {
    return args
      .map((a) => {
        if (typeof a === "string") return a;
        if (a instanceof Error) return a.stack || String(a);
        try {
          return JSON.stringify(a);
        } catch (e) {
          return String(a);
        }
      })
      .join(" ");
  }

  // Route console output to the plugin's log in the IDE.
  const consoleObj = scope.console || {};
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    consoleObj[level] = (...args: any[]) => port.postMessage({ t: "log", level, text: fmt(args) });
  }
  if (scope.addEventListener) {
    scope.addEventListener("error", (e: any) => port.postMessage({ t: "log", level: "error", text: "Uncaught " + (e.error ? e.error.stack || e.error : e.message) }));
    scope.addEventListener("unhandledrejection", (e: any) => port.postMessage({ t: "log", level: "error", text: "Unhandled rejection: " + fmt([e.reason]) }));
  }

  function buildApi(msg: any) {
    const api: any = { version: msg.version, plugin: { id: msg.id, dir: msg.dir } };
    for (const name of msg.methods as string[]) {
      const parts = name.split(".");
      let obj = api;
      for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]] = obj[parts[i]] || {};
      obj[parts[parts.length - 1]] = (...args: any[]) => call(name, args);
    }
    return Object.freeze(api);
  }

  async function load(msg: any) {
    try {
      const api = buildApi(msg);
      // (Tests supply `__sourceUrl` because Node can't import blob: URLs.)
      const url = scope.__sourceUrl ? scope.__sourceUrl(msg.source) : URL.createObjectURL(new Blob([msg.source], { type: "text/javascript" }));
      // `import()` comes from the sandbox page as plain text (see bootstrap.ts IMPORT_SHIM): this
      // function is serialised with toString(), and bundlers rewrite import() expressions.
      mod = await scope.__camelImport(url);
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      if (typeof mod.activate !== "function") throw new Error("main module does not export activate(api)");
      await mod.activate(api);
      port.postMessage({ t: "activated" });
    } catch (e: any) {
      port.postMessage({ t: "activateError", message: e && e.stack ? String(e.stack) : String(e) });
    }
  }

  port.onmessage = async (ev: any) => {
    const m = ev.data;
    if (!m || typeof m !== "object") return;
    switch (m.t) {
      case "load":
        load(m);
        break;
      case "result":
      case "error": {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.t === "result") p.resolve(decode(m.value));
        else p.reject(new Error(m.message));
        break;
      }
      case "invoke": {
        const fn = callbacks.get(m.cb);
        try {
          if (!fn) throw new Error("callback no longer exists");
          const value = await fn(...decode(m.args || []));
          port.postMessage({ t: "cbResult", rid: m.rid, value: encode(value, 0) });
        } catch (e: any) {
          port.postMessage({ t: "cbError", rid: m.rid, message: e && e.message ? String(e.message) : String(e) });
        }
        break;
      }
      case "ping":
        port.postMessage({ t: "pong", n: m.n });
        break;
      case "unload":
        try {
          if (mod && typeof mod.deactivate === "function") await mod.deactivate();
        } catch (e) {
          /* ignore */
        }
        port.postMessage({ t: "unloaded" });
        break;
    }
  };

  // Self-check: with the sandbox's CSP (connect-src 'none') even a data: URL fetch must fail.
  // This works offline, so a "blocked" result really means the policy is in force.
  const checks: any = { fetchBlocked: true, ipcInScope: [] as string[] };
  if (mode === "worker") {
    // Nothing injects into workers today; if a webview ever does, the host refuses to continue.
    try {
      for (const k of Object.getOwnPropertyNames(scope)) if (/^__TAURI|^ipc$/.test(k) && scope[k] != null) checks.ipcInScope.push(k);
      if (scope.chrome && scope.chrome.webview) checks.ipcInScope.push("chrome.webview");
      if (scope.webkit && scope.webkit.messageHandlers) checks.ipcInScope.push("webkit.messageHandlers");
    } catch (e) {
      /* ignore */
    }
  }
  const done = () => port.postMessage({ t: "ready", mode, checks });
  if (typeof scope.fetch === "function") {
    let settled = false;
    const finish = (blocked: boolean) => {
      if (settled) return;
      settled = true;
      checks.fetchBlocked = blocked;
      done();
    };
    try {
      scope.fetch("data:text/plain,camelcode").then(() => finish(false), () => finish(true));
    } catch (e) {
      finish(true);
    }
    setTimeout(() => finish(true), 2000);
  } else done();
}
