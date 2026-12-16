// Terminal tabs shown in the Terminal bottom panel. The tab list lives in the store so that code
// outside React (commands, plugins via api.terminal) can open, show, write to and close tabs.
// Each tab's PTY is started by its TermView when the panel is mounted; text sent before that is
// queued and written, in order, once the PTY exists.
import { api } from "../ipc/api";
import { getState, setState, type TerminalTab } from "../app/store";

interface Live {
  pty: number | null;
  pending: string[];
  /** The tab's shell has exited or the tab was closed: closed listeners were told. */
  ended: boolean;
  owner?: string;
}

let counter = 0;
const live = new Map<number, Live>();
const closedListeners = new Set<(key: number, owner?: string) => void>();

export interface NewTerminal {
  title?: string;
  owner?: string;
  cwd?: string | null;
  shell?: string | null;
  env?: Record<string, string>;
}

/** Add a tab and make it the active one (when `activate`); returns its key. */
export function openTerminal(opts: NewTerminal = {}, activate = true): number {
  const key = ++counter;
  const title = opts.title || (key === 1 ? "Local" : `Local (${key})`);
  live.set(key, { pty: null, pending: [], ended: false, owner: opts.owner });
  const tab: TerminalTab = { key, title, owner: opts.owner, cwd: opts.cwd, shell: opts.shell, env: opts.env };
  setState((s) => ({ terminalTabs: [...s.terminalTabs, tab], activeTerminal: activate || s.activeTerminal == null ? key : s.activeTerminal }));
  return key;
}

export function terminalExists(key: number): boolean {
  return getState().terminalTabs.some((t) => t.key === key);
}

/** Write to a tab's shell (queued until its PTY has started). */
export function sendText(key: number, text: string): void {
  const l = live.get(key);
  if (!l || !terminalExists(key)) throw new Error("this terminal has been closed");
  if (l.ended) throw new Error("this terminal's shell has exited");
  if (l.pty == null) l.pending.push(text);
  else void api.termWrite(l.pty, text);
}

/** Open the Terminal panel on this tab. */
export function showTerminal(key: number): void {
  if (!terminalExists(key)) throw new Error("this terminal has been closed");
  setState({ bottomPanel: "terminal", activeTerminal: key });
}

/** Remove a tab; its TermView closes the PTY when it unmounts. */
export function closeTerminal(key: number): void {
  const tabs = getState().terminalTabs;
  if (!tabs.some((t) => t.key === key)) return;
  const rest = tabs.filter((t) => t.key !== key);
  setState((s) => ({ terminalTabs: rest, activeTerminal: s.activeTerminal === key ? (rest[rest.length - 1]?.key ?? null) : s.activeTerminal }));
  ended(key);
  live.delete(key);
}

/** Called (once per tab) when a tab is closed or its shell exits. Returns an unsubscribe function. */
export function onTerminalClosed(fn: (key: number, owner?: string) => void): () => void {
  closedListeners.add(fn);
  return () => closedListeners.delete(fn);
}

// ---- used by TermView ----

/** The tab's PTY has started: flush the queued text. */
export function terminalAttached(key: number, pty: number): void {
  const l = live.get(key);
  if (!l) return;
  l.pty = pty;
  for (const text of l.pending.splice(0)) void api.termWrite(pty, text);
}

/** The tab's shell exited (or could not start). */
export function terminalExited(key: number): void {
  ended(key);
}

function ended(key: number) {
  const l = live.get(key);
  if (!l || l.ended) return;
  l.ended = true;
  l.pending.length = 0;
  for (const fn of [...closedListeners]) {
    try {
      fn(key, l.owner);
    } catch {
      /* a listener's problem */
    }
  }
}

/** For tests. */
export function _resetTerminals() {
  counter = 0;
  live.clear();
  closedListeners.clear();
  setState({ terminalTabs: [], activeTerminal: null });
}
