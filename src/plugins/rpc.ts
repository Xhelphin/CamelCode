// Host end of the plugin protocol (see sandbox/runtime.ts for the message formats).
// Plugin callbacks arrive as {__cb:n} and are turned into async functions that call back into
// the sandbox; host functions in results (unsubscribe, status-bar handles…) are sent as
// {__hfn:n} references the plugin can call.

export type Handler = (method: string, args: any[]) => Promise<any> | any;

export class HostEndpoint {
  private nextRid = 1;
  private nextFn = 1;
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: number }>();
  private hostFns = new Map<number, (...args: any[]) => any>();
  closed = false;

  constructor(
    private port: MessagePort,
    private handle: Handler,
    private onOther: (msg: any) => void,
  ) {
    port.onmessage = (ev) => this.receive(ev.data);
  }

  private receive(m: any) {
    if (this.closed || !m || typeof m !== "object" || typeof m.t !== "string") return;
    switch (m.t) {
      case "call":
        if (typeof m.id !== "number" || typeof m.method !== "string" || !Array.isArray(m.args)) return;
        this.serve(m.id, m.method, m.args);
        break;
      case "cbResult":
      case "cbError": {
        const w = this.waiting.get(m.rid);
        if (!w) return;
        this.waiting.delete(m.rid);
        clearTimeout(w.timer);
        if (m.t === "cbResult") w.resolve(this.decode(m.value));
        else w.reject(new Error(String(m.message)));
        break;
      }
      default:
        this.onOther(m);
    }
  }

  private async serve(id: number, method: string, args: any[]) {
    try {
      let value: any;
      if (method === "__hfn") {
        const fn = this.hostFns.get(args[0]);
        if (!fn) throw new Error("this handle is no longer valid");
        value = await fn(...args.slice(1).map((a) => this.decode(a)));
      } else {
        value = await this.handle(method, args.map((a) => this.decode(a)));
      }
      this.post({ t: "result", id, value: this.encode(value, 0) });
    } catch (e: any) {
      this.post({ t: "error", id, message: e?.message ? String(e.message) : String(e) });
    }
  }

  /** Plugin callback references become functions that invoke the plugin (with a timeout). */
  decode(v: any): any {
    if (Array.isArray(v)) return v.map((x) => this.decode(x));
    if (v && typeof v === "object") {
      if (typeof v.__cb === "number") {
        const cb = v.__cb;
        return (...args: any[]) => this.invoke(cb, args);
      }
      const out: any = {};
      for (const k of Object.keys(v)) out[k] = this.decode(v[k]);
      return out;
    }
    return v;
  }

  encode(v: any, depth: number): any {
    if (depth > 20) return null;
    if (typeof v === "function") {
      const n = this.nextFn++;
      this.hostFns.set(n, v);
      return { __hfn: n };
    }
    if (Array.isArray(v)) return v.map((x) => this.encode(x, depth + 1));
    if (v && typeof v === "object") {
      if (v instanceof Error) return { message: v.message };
      const out: any = {};
      for (const k of Object.keys(v)) out[k] = this.encode(v[k], depth + 1);
      return out;
    }
    return v;
  }

  invoke(cb: number, args: any[], timeoutMs = 30_000): Promise<any> {
    if (this.closed) return Promise.reject(new Error("plugin is not running"));
    const rid = this.nextRid++;
    return new Promise((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        this.waiting.delete(rid);
        reject(new Error("plugin did not answer in time"));
      }, timeoutMs);
      this.waiting.set(rid, { resolve, reject, timer });
      this.post({ t: "invoke", rid, cb, args: this.encode(args, 0) });
    });
  }

  post(m: any) {
    if (!this.closed) this.port.postMessage(m);
  }

  close() {
    this.closed = true;
    for (const w of this.waiting.values()) {
      clearTimeout(w.timer);
      w.reject(new Error("plugin stopped"));
    }
    this.waiting.clear();
    this.hostFns.clear();
    this.port.onmessage = null;
    this.port.close();
  }
}
