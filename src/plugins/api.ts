// The public plugin API (v1). Plugins receive an object of this shape in `activate(api)`.
// See docs/plugins.md for the full design and the roadmap towards sandboxed plugins.
import type { Diagnostic } from "../ipc/api";

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  main?: string;
  engines?: { camelcode?: string };
  permissions?: ("exec" | "fs" | "network")[];
  contributes?: {
    themes?: string[];
    snippets?: { language: string; label: string; detail?: string; body: string }[];
    commands?: { id: string; title: string; keys?: { jetbrains?: string; vscode?: string } }[];
  };
  dir?: string;
}

export interface CamelCodeAPI {
  readonly version: string;
  readonly plugin: { id: string; dir: string };
  commands: {
    register(id: string, title: string, run: (arg?: unknown) => unknown, keys?: { jetbrains?: string; vscode?: string }): void;
    execute(id: string, arg?: unknown): Promise<unknown>;
  };
  statusBar: {
    add(item: { id: string; text: string; tooltip?: string; command?: string }): { update(text: string): void; remove(): void };
  };
  editor: {
    activeFile(): string | null;
    getText(path?: string): string | undefined;
    insertText(text: string): void;
    selection(): string;
    open(path: string, line?: number): Promise<void>;
    onDidOpen(fn: (e: { path: string; language: string; text: string }) => void): () => void;
    onDidSave(fn: (e: { path: string; language: string; text: string }) => void): () => void;
  };
  diagnostics: {
    /** Linter called on open/save; return diagnostics for the file. */
    registerProvider(languages: string[], provide: (file: string, text: string) => Promise<Omit<Diagnostic, "file" | "source">[]> | Omit<Diagnostic, "file" | "source">[]): void;
  };
  completion: {
    register(language: string, provide: (ctx: { text: string; pos: number; lineBefore: string }) => Promise<{ label: string; detail?: string; type?: string; insert?: string }[]> | { label: string; detail?: string; type?: string; insert?: string }[]): void;
  };
  snippets: { register(language: string, label: string, body: string, detail?: string): void };
  themes: { register(theme: unknown): void };
  workspace: { root(): string | null; settings(): Record<string, unknown> };
  notifications: { show(message: string, kind?: "info" | "warning" | "error" | "success"): void };
  /** Requires "exec" permission. Runs a program and resolves with its output. */
  exec(program: string, args: string[], opts?: { cwd?: string }): Promise<{ code: number | null; stdout: string; stderr: string }>;
  events: { on(event: "projectOpened" | "runStarted" | "runExited" | "settingsChanged" | "fsChanged", fn: (payload: any) => void): () => void };
}
