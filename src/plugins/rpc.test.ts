import { describe, it, expect } from "vitest";
import { HostEndpoint } from "./rpc";
import { sandboxRuntime } from "./sandbox/runtime";

function start(source: string, handler: (method: string, args: any[]) => any) {
  const ch = new MessageChannel();
  const events: any[] = [];
  const logs: string[] = [];
  let resolveReady: (v: any) => void;
  const ready = new Promise<any>((r) => (resolveReady = r));
  let resolveActive: (v: any) => void;
  const activated = new Promise<any>((r) => (resolveActive = r));
  const host = new HostEndpoint(ch.port1 as any, handler, (m) => {
    events.push(m);
    if (m.t === "ready") resolveReady(m);
    if (m.t === "activated" || m.t === "activateError") resolveActive(m);
    if (m.t === "log") logs.push(m.level + ": " + m.text);
  });
  const scope = {
    console: {} as any,
    fetch: () => Promise.reject(new Error("blocked by CSP")),
    __camelImport: (u: string) => import(/* @vite-ignore */ u),
    __sourceUrl: (src: string) => "data:text/javascript," + encodeURIComponent(src),
  };
  sandboxRuntime(ch.port2, "test", scope);
  host.post({ t: "load", id: "t", dir: "/p", version: "2.0.0", source, methods: ["echo", "commands.register", "events.on", "fail"] });
  return { host, ready, activated, events, logs, scope, close: () => { host.close(); ch.port2.close(); } };
}

describe("plugin RPC", () => {
  it("round-trips calls, callbacks, host functions and errors", async () => {
    const registered: Record<string, (...a: any[]) => Promise<any>> = {};
    let unsubscribed = false;
    const t = start(
      `export async function activate(api) {
         globalThis.__api = api;
         const r = await api.echo({ n: 41 });
         await api.commands.register("inc", (x) => x + r.n + 1);
         const off = await api.events.on("thing", () => {});
         await off();
         try { await api.fail(); } catch (e) { await api.echo({ caught: e.message }); }
       }`,
      async (method, args) => {
        if (method === "echo") return args[0];
        if (method === "commands.register") registered[args[0]] = args[1];
        if (method === "events.on") return () => { unsubscribed = true; };
        if (method === "fail") throw new Error("nope");
      },
    );
    const ready = await t.ready;
    expect(ready.checks.fetchBlocked).toBe(true);
    const act = await t.activated;
    expect(act.t).toBe("activated");
    expect(await registered.inc(1)).toBe(43);
    expect(unsubscribed).toBe(true);
    // In a real sandbox `console` is the scope's console, which the runtime redirects.
    t.scope.console.log("hello", { a: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(t.logs).toContain('log: hello {"a":1}');
    t.close();
  });

  it("reports activation errors and missing activate()", async () => {
    const t = start(`export const x = 1;`, () => null);
    const act = await t.activated;
    expect(act.t).toBe("activateError");
    expect(act.message).toMatch(/activate/);
    t.close();
  });

  it("reports when fetch is NOT blocked", async () => {
    const ch = new MessageChannel();
    const got = new Promise<any>((r) => (ch.port1.onmessage = (e: any) => r(e.data)));
    sandboxRuntime(ch.port2, "test", { console: {}, fetch: () => Promise.resolve({}) });
    const m = await got;
    expect(m.t).toBe("ready");
    expect(m.checks.fetchBlocked).toBe(false);
    ch.port1.close();
    ch.port2.close();
  });
});
