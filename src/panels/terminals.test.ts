import { describe, it, expect, vi, beforeEach } from "vitest";

const writes: [number, string][] = [];
vi.mock("../ipc/api", () => ({ api: { termWrite: (id: number, data: string) => (writes.push([id, data]), Promise.resolve()) } }));

const t = await import("./terminals");
const { getState } = await import("../app/store");

describe("terminal registry", () => {
  beforeEach(() => {
    writes.length = 0;
    t._resetTerminals();
  });

  it("queues text until the PTY starts, then writes it in order", () => {
    const key = t.openTerminal({ title: "Claude Code", owner: "claude-code" }, false);
    expect(getState().terminalTabs.map((x) => x.title)).toEqual(["Claude Code"]);
    t.sendText(key, "claude\r");
    t.sendText(key, "more");
    expect(writes).toEqual([]);
    t.terminalAttached(key, 7);
    expect(writes).toEqual([[7, "claude\r"], [7, "more"]]);
    t.sendText(key, "x");
    expect(writes.at(-1)).toEqual([7, "x"]);
  });

  it("names local tabs and activates them", () => {
    const a = t.openTerminal();
    const b = t.openTerminal();
    expect(getState().terminalTabs.map((x) => x.title)).toEqual(["Local", "Local (2)"]);
    expect(getState().activeTerminal).toBe(b);
    t.closeTerminal(b);
    expect(getState().activeTerminal).toBe(a);
  });

  it("tells listeners once when a tab's shell exits or the tab closes", () => {
    const seen: [number, string | undefined][] = [];
    const off = t.onTerminalClosed((k, owner) => seen.push([k, owner]));
    const key = t.openTerminal({ owner: "p" });
    t.terminalExited(key);
    t.closeTerminal(key);
    expect(seen).toEqual([[key, "p"]]);
    expect(() => t.sendText(key, "x")).toThrow(/closed/);
    const k2 = t.openTerminal();
    t.terminalExited(k2);
    expect(() => t.sendText(k2, "x")).toThrow(/exited/);
    off();
  });

  it("shows a tab in the Terminal panel", () => {
    const key = t.openTerminal({}, false);
    const other = t.openTerminal();
    expect(getState().activeTerminal).toBe(other);
    t.showTerminal(key);
    expect(getState().bottomPanel).toBe("terminal");
    expect(getState().activeTerminal).toBe(key);
  });
});
