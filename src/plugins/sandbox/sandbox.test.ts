import { describe, it, expect } from "vitest";
import { scrubIpc, liveIsInert, deferScripts, panelSrcdoc } from "./bootstrap";

/** A window-like object with Tauri's objects defined the way WebView2 leaves them in a frame. */
function fakeWindow() {
  const w: any = {};
  let sent = 0;
  const internals = {
    invoke: () => "real invoke",
    transformCallback: () => 1,
    metadata: { currentWindow: { label: "main" } },
    plugins: { event: { emit: () => "real emit" } },
  };
  Object.defineProperty(w, "__TAURI_INTERNALS__", { value: internals, writable: false, configurable: false, enumerable: true });
  Object.defineProperty(w, "ipc", { value: { postMessage: () => sent++ }, writable: false, configurable: false });
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => 0 };
  return { w, sent: () => sent };
}

/** Deleted, or replaced by a stub that throws. */
const dead = (f: unknown) => f === undefined || (typeof f === "function" && (() => { try { f(); return false; } catch (e: any) { return /not available/.test(e.message); } })());

describe("scrubIpc", () => {
  it("disables non-configurable Tauri objects it cannot delete", () => {
    const { w, sent } = fakeWindow();
    const r = scrubIpc(w);
    expect(r.removed).toEqual(["__TAURI_EVENT_PLUGIN_INTERNALS__"]);
    expect(r.neutralised.sort()).toEqual(["__TAURI_INTERNALS__", "ipc"]);
    expect(r.live).toEqual([]);
    expect(r.transports).toEqual([]);
    expect(dead(w.__TAURI_INTERNALS__.invoke)).toBe(true);
    expect(dead(w.__TAURI_INTERNALS__.plugins.event.emit)).toBe(true);
    expect(dead(w.ipc.postMessage)).toBe(true);
    expect(sent()).toBe(0);
    // Frozen: the originals can't be put back.
    expect(() => {
      "use strict";
      w.__TAURI_INTERNALS__.invoke = () => 1;
    }).toThrow();
  });

  it("disables functions on the object's own class too", () => {
    class Channel {
      postMessage() {
        return "sent";
      }
    }
    const w: any = { chrome: {} };
    Object.defineProperty(w.chrome, "webview", { value: new Channel(), configurable: false });
    const r = scrubIpc(w);
    expect(r.transports).toEqual([]);
    expect(r.neutralised).toEqual(["chrome.webview"]);
    // The method is gone from the class (or a stub), so reaching for the prototype gets nothing.
    expect(dead(Object.getPrototypeOf(w.chrome.webview).postMessage)).toBe(true);
    expect(dead(w.chrome.webview.postMessage)).toBe(true);
  });

  it("reports what it cannot disable", () => {
    const w: any = { chrome: {} };
    const frozen = Object.freeze({ invoke: () => "real" });
    Object.defineProperty(w, "__TAURI_INTERNALS__", { value: frozen, configurable: false });
    Object.defineProperty(w.chrome, "webview", { value: Object.freeze({ postMessage: () => 1 }), configurable: false });
    Object.defineProperty(w, "ipc", { value: () => 1, configurable: false });
    const r = scrubIpc(w);
    expect(r.live.sort()).toEqual(["__TAURI_INTERNALS__", "ipc"]);
    expect(r.transports).toEqual(["chrome.webview"]);
  });

  it("treats frozen helpers as inert once the channel they call is stubbed (WebView2 panels)", () => {
    let sent = 0;
    const w: any = { chrome: {} };
    // wry/Tauri: frozen helpers that look the channel up on every call.
    Object.defineProperty(w, "ipc", { value: Object.freeze({ postMessage: (m: any) => w.chrome.webview?.postMessage(m) }), configurable: false });
    Object.defineProperty(w, "__TAURI_INTERNALS__", { value: Object.freeze({ invoke: () => 1 }), configurable: false });
    const channel = { postMessage: () => sent++ };
    w.chrome.webview = channel;
    const captured = channel; // a reference an injected helper may hold
    const r = scrubIpc(w);
    expect(r.live.sort()).toEqual(["__TAURI_INTERNALS__", "ipc"]);
    expect(r.removed).toEqual(["chrome.webview"]);
    expect(r.transports).toEqual([]);
    expect(r.detached).toEqual([]);
    expect(dead(captured.postMessage)).toBe(true);
    expect(liveIsInert({ ...r, ipcFetchBlocked: true })).toBe(true);
    expect(liveIsInert({ ...r, ipcFetchBlocked: false })).toBe(false);
    w.ipc.postMessage("x");
    expect(sent).toBe(0);
  });

  it("is not inert while a removed channel still works through a captured reference", () => {
    const w: any = { chrome: {} };
    Object.defineProperty(w, "ipc", { value: Object.freeze({ postMessage: () => 1 }), configurable: false });
    w.chrome.webview = Object.freeze({ postMessage: () => 1 });
    const r = scrubIpc(w);
    expect(r.removed).toEqual(["chrome.webview"]);
    expect(r.detached).toEqual(["chrome.webview"]);
    expect(liveIsInert({ ...r, ipcFetchBlocked: true })).toBe(false);
  });

  it("removes what it can and leaves shared prototypes alone", () => {
    const w: any = { __TAURI__: { core: {} }, chrome: { webview: { postMessage() {} } } };
    const r = scrubIpc(w);
    expect(r.removed.sort()).toEqual(["__TAURI__", "chrome.webview"]);
    expect(typeof Object.prototype.hasOwnProperty).toBe("function");
    expect(Object.isFrozen(Object.prototype)).toBe(false);
  });
});

describe("panel documents", () => {
  it("keep plugin scripts inert until the bridge has checked the frame", () => {
    expect(deferScripts('<script>go()</script><script type="module" src="x.js"></script>')).toBe(
      '<script type="text/x-camelcode">go()</script><script type="text/x-camelcode" data-camelcode-type="module" src="x.js"></script>',
    );
    const doc = panelSrcdoc("<body><script>alert(1)</script></body>", {});
    expect(doc).toContain('<script type="text/x-camelcode">alert(1)</script>');
    expect(doc).toContain("Content-Security-Policy");
  });
});
