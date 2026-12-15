// Minimal Language Server Protocol client used when an external Perl language server
// (e.g. PerlNavigator) is enabled. Diagnostics, completion and go-to-definition are merged
// with CamelCode's built-in intelligence.
import type { Extension } from "@codemirror/state";
import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { api, listen, type Location } from "../ipc/api";
import { getState, notify } from "../app/store";

let running = false;
let nextId = 1;
const pending = new Map<number, (v: any) => void>();
const versions = new Map<string, number>();
let unlisten: (() => void) | null = null;
let diagnosticsSink: ((path: string, diags: any[]) => void) | null = null;

const toUri = (path: string) => "file://" + (path.startsWith("/") ? "" : "/") + encodeURI(path.replace(/\\/g, "/"));
const fromUri = (uri: string) => {
  let p = decodeURI(uri.replace(/^file:\/\//, ""));
  if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
  return p;
};

function send(msg: any) {
  return api.lspSend({ jsonrpc: "2.0", ...msg }).catch(() => {});
}
function request<T = any>(method: string, params: any, timeout = 5000): Promise<T | null> {
  if (!running) return Promise.resolve(null);
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send({ id, method, params });
    setTimeout(() => {
      if (pending.delete(id)) resolve(null);
    }, timeout);
  });
}
function notifyServer(method: string, params: any) {
  if (running) send({ method, params });
}

export function setLspDiagnosticsSink(fn: (path: string, diags: any[]) => void) {
  diagnosticsSink = fn;
}

export async function startLsp() {
  await stopLsp();
  const s = getState().settings;
  if (!s["perl.lsp.enabled"]) return;
  try {
    await api.lspStart(s["perl.lsp.command"], s["perl.lsp.args"], getState().root);
  } catch (e) {
    notify("warning", `Language server: ${e}`);
    return;
  }
  unlisten = await listen<any>("lsp-message", (msg) => {
    if (msg.id != null && pending.has(msg.id)) {
      pending.get(msg.id)!(msg.result);
      pending.delete(msg.id);
    } else if (msg.id != null && msg.method) {
      send({ id: msg.id, result: null }); // e.g. workspace/configuration
    } else if (msg.method === "textDocument/publishDiagnostics") {
      diagnosticsSink?.(fromUri(msg.params.uri), msg.params.diagnostics);
    }
  });
  running = true;
  const root = getState().root;
  await request("initialize", {
    processId: null,
    rootUri: root ? toUri(root) : null,
    capabilities: { textDocument: { completion: { completionItem: { snippetSupport: false } }, hover: {}, definition: {}, publishDiagnostics: {} } },
    initializationOptions: { perlPath: s["perl.path"] || "perl", includePaths: s["perl.includePaths"] },
  }, 15000);
  notifyServer("initialized", {});
  notifyServer("workspace/didChangeConfiguration", { settings: { perlnavigator: { perlPath: s["perl.path"] || "perl", includePaths: s["perl.includePaths"] } } });
}

export async function stopLsp() {
  if (!running) return;
  running = false;
  unlisten?.();
  await api.lspStop().catch(() => {});
}

export function lspExtensions(_path: string, _language: string): Extension {
  return [];
}

export function lspDidOpen(path: string, language: string, text: string) {
  if (language !== "perl") return;
  versions.set(path, 1);
  notifyServer("textDocument/didOpen", { textDocument: { uri: toUri(path), languageId: "perl", version: 1, text } });
}
export function lspDidChange(path: string, text: string) {
  if (!versions.has(path)) return;
  const v = versions.get(path)! + 1;
  versions.set(path, v);
  notifyServer("textDocument/didChange", { textDocument: { uri: toUri(path), version: v }, contentChanges: [{ text }] });
}
export function lspDidSave(path: string, text: string) {
  if (versions.has(path)) notifyServer("textDocument/didSave", { textDocument: { uri: toUri(path) }, text });
}
export function lspDidClose(path: string) {
  if (versions.delete(path)) notifyServer("textDocument/didClose", { textDocument: { uri: toUri(path) } });
}

export async function lspCompletion(ctx: CompletionContext, path: string): Promise<CompletionResult | null> {
  if (!running || !versions.has(path)) return null;
  const line = ctx.state.doc.lineAt(ctx.pos);
  const res: any = await request("textDocument/completion", { textDocument: { uri: toUri(path) }, position: { line: line.number - 1, character: ctx.pos - line.from } }, 1500);
  const items: any[] = Array.isArray(res) ? res : res?.items ?? [];
  if (!items.length) return null;
  const word = ctx.matchBefore(/[\w$@%:]*/);
  return { from: word ? word.from : ctx.pos, options: items.map((i) => ({ label: i.label, detail: i.detail, type: "function", boost: -2 })) };
}

export async function lspDefinition(path: string, line: number, character: number): Promise<Location[]> {
  if (!running) return [];
  const res: any = await request("textDocument/definition", { textDocument: { uri: toUri(path) }, position: { line: line - 1, character } });
  const arr = Array.isArray(res) ? res : res ? [res] : [];
  return arr.map((l: any) => ({ file: fromUri(l.uri ?? l.targetUri), line: (l.range ?? l.targetRange).start.line + 1, name: "", kind: "sub", package: "" }));
}

export const lspRunning = () => running;
