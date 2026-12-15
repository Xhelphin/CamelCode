// Command registry: every user-facing action is a command with an id, title and key bindings
// per keymap preset. Menus, the command palette, global shortcuts and plugins all use this.
import { getState } from "./store";

export interface Command {
  id: string;
  title: string;
  category?: string;
  keys?: { jetbrains?: string | string[]; vscode?: string | string[] };
  /** If set, the command is only listed/enabled when this returns true. */
  when?: () => boolean;
  run: (arg?: any) => unknown;
  /** Contributed by a plugin. */
  plugin?: string;
}

const registry = new Map<string, Command>();
const listeners = new Set<() => void>();

export function registerCommand(cmd: Command): () => void {
  registry.set(cmd.id, cmd);
  listeners.forEach((l) => l());
  return () => {
    registry.delete(cmd.id);
    listeners.forEach((l) => l());
  };
}

export function onCommandsChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function allCommands(): Command[] {
  return [...registry.values()].filter((c) => !c.when || c.when());
}

export function getCommand(id: string) {
  return registry.get(id);
}

export async function runCommand(id: string, arg?: any) {
  const c = registry.get(id);
  if (!c) throw new Error(`Unknown command: ${id}`);
  if (c.when && !c.when()) return;
  return c.run(arg);
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function keysFor(cmd: Command): string[] {
  const preset = getState().settings["workbench.keymap"];
  const k = cmd.keys?.[preset];
  return k ? (Array.isArray(k) ? k : [k]) : [];
}

/** Format "Mod-Shift-n" for display. */
export function formatKey(key: string): string {
  return key
    .split(/-(?!$)/)
    .map((p) => {
      if (p === "Mod") return isMac ? "⌘" : "Ctrl";
      if (p === "Ctrl") return isMac ? "⌃" : "Ctrl";
      if (p === "Alt") return isMac ? "⌥" : "Alt";
      if (p === "Shift") return isMac ? "⇧" : "Shift";
      if (p.length === 1) return p.toUpperCase();
      return p;
    })
    .join(isMac ? "" : "+");
}

/** Does a keyboard event match a binding like "Mod-Shift-n" / "F9" / "Alt-Enter"? */
export function matchesKey(e: KeyboardEvent, binding: string): boolean {
  const parts = binding.split(/-(?!$)/);
  const key = parts.pop()!;
  const want = { mod: false, ctrl: false, alt: false, shift: false };
  for (const p of parts) {
    if (p === "Mod") want.mod = true;
    else if (p === "Ctrl") want.ctrl = true;
    else if (p === "Alt") want.alt = true;
    else if (p === "Shift") want.shift = true;
  }
  const modPressed = isMac ? e.metaKey : e.ctrlKey;
  const ctrlPressed = isMac ? e.ctrlKey : false;
  if (want.mod !== modPressed) return false;
  if (isMac && want.ctrl !== ctrlPressed) return false;
  if (!isMac && want.ctrl && !e.ctrlKey) return false;
  if (want.alt !== e.altKey) return false;
  if (want.shift !== e.shiftKey) return false;
  const ek = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const k = key.length === 1 ? key.toLowerCase() : key;
  if (ek === k) return true;
  // Use the physical key when modifiers change e.key (e.g. Alt on macOS, Shift+digits)
  const code = e.code;
  if (k.length === 1 && /[a-z]/.test(k) && code === `Key${k.toUpperCase()}`) return true;
  if (k.length === 1 && /[0-9]/.test(k) && code === `Digit${k}`) return true;
  if (k === "/" && code === "Slash") return true;
  return false;
}

export function commandForEvent(e: KeyboardEvent): Command | undefined {
  for (const c of allCommands()) for (const k of keysFor(c)) if (matchesKey(e, k)) return c;
  return undefined;
}
