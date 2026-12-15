// Perl code intelligence: completion, hover documentation and go-to-definition, backed by the
// Rust indexer (module discovery over @INC + project sources).
import type { CompletionContext, CompletionResult, Completion } from "@codemirror/autocomplete";
import { EditorView, hoverTooltip, type Tooltip } from "@codemirror/view";
import { Facet, type EditorState } from "@codemirror/state";
import { api, type FileSymbols, type Location } from "../ipc/api";
import { PERL_BUILTINS, PERL_KEYWORDS } from "../lang/perl";
import { snippetsFor } from "./snippets";

export const filePath = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });

const moduleCache = new Map<string, Promise<FileSymbols | null>>();
function moduleSymbols(name: string): Promise<FileSymbols | null> {
  let p = moduleCache.get(name);
  if (!p) {
    p = api.indexModuleInfo(name).then((i) => i?.symbols ?? null).catch(() => null);
    moduleCache.set(name, p);
    setTimeout(() => moduleCache.delete(name), 30_000);
  }
  return p;
}
export function invalidateModuleCache() {
  moduleCache.clear();
}

/** Package in effect at a position (last `package X` before it). */
export function packageAt(state: EditorState, pos: number): string {
  const text = state.sliceDoc(0, pos);
  let pkg = "main";
  for (const m of text.matchAll(/^\s*package\s+([\w:]+)/gm)) pkg = m[1];
  return pkg;
}

function bufferSubs(state: EditorState): { name: string; detail?: string; pkg: string }[] {
  const out: { name: string; detail?: string; pkg: string }[] = [];
  let pkg = "main";
  const lines = state.doc.toString().split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const p = /^\s*package\s+([\w:]+)/.exec(l);
    if (p) pkg = p[1];
    const s = /^\s*sub\s+([A-Za-z_]\w*)/.exec(l);
    if (s) {
      const next = lines.slice(i, i + 4).join("\n");
      const a = /my\s*\(([^)]*)\)\s*=\s*@_/.exec(next);
      out.push({ name: s[1], detail: a ? `(${a[1].trim()})` : undefined, pkg });
    }
  }
  return out;
}

function bufferVariables(state: EditorState, pos: number): string[] {
  const text = state.sliceDoc(0, Math.min(state.doc.length, pos + 20_000));
  const vars = new Set<string>();
  for (const m of text.matchAll(/\b(?:my|our|local|state)\s*(\([^)]*\)|[$@%][A-Za-z_]\w*)/g)) {
    for (const v of m[1].matchAll(/[$@%][A-Za-z_]\w*/g)) vars.add(v[0]);
  }
  for (const m of text.matchAll(/\bfor(?:each)?\s+my\s+([$][A-Za-z_]\w*)/g)) vars.add(m[1]);
  return [...vars];
}

function usedModules(state: EditorState): string[] {
  const out: string[] = [];
  for (const m of state.doc.toString().matchAll(/^\s*use\s+([A-Z][\w:]*)/gm)) out.push(m[1]);
  return [...new Set(out)];
}

async function methodsOf(pkg: string, depth = 0, seen = new Set<string>()): Promise<Completion[]> {
  if (depth > 4 || seen.has(pkg)) return [];
  seen.add(pkg);
  const fs = await moduleSymbols(pkg);
  if (!fs) return [];
  const own: Completion[] = fs.symbols
    .filter((s) => (s.kind === "sub" || s.kind === "method" || s.kind === "attribute") && !s.name.startsWith("_"))
    .map((s) => ({ label: s.name, type: s.kind === "attribute" ? "property" : "method", detail: s.detail ?? undefined, info: fs.docs[s.name] ?? undefined, boost: -depth }));
  for (const name of Object.keys(fs.docs)) if (!own.some((o) => o.label === name)) own.push({ label: name, type: "method", info: fs.docs[name], boost: -depth - 1 });
  const parents = await Promise.all(fs.parents.map((p) => methodsOf(p, depth + 1, seen)));
  return [...own, ...parents.flat()];
}

export async function perlCompletion(ctx: CompletionContext): Promise<CompletionResult | null> {
  const line = ctx.state.doc.lineAt(ctx.pos);
  const before = line.text.slice(0, ctx.pos - line.from);
  if (/^\s*#/.test(before) || /(^|[^$@%\\])#[^{]*$/.test(before.replace(/(["'])(?:\\.|(?!\1).)*\1/g, ""))) return null;

  // use / require / no / parent / base: module names
  const useM = /^\s*(?:use|require|no)\s+([\w:]*)$|(?:use\s+(?:parent|base)\s+(?:-norequire\s*,\s*)?(?:qw\s*[(\/]\s*|['"]))([\w:]*)$/.exec(before);
  if (useM) {
    const prefix = useM[1] ?? useM[2] ?? "";
    const mods = await api.indexModules(prefix, 300).catch(() => []);
    const pragmas = ["strict", "warnings", "utf8", "constant", "parent", "base", "lib", "feature", "vars", "integer", "overload", "Exporter"];
    return {
      from: ctx.pos - prefix.length,
      options: [
        ...mods.map((m) => ({ label: m.name, type: "namespace", detail: m.project ? "project" : undefined, boost: m.project ? 2 : pragmas.includes(m.name) ? 1 : 0 })),
      ],
      validFor: /^[\w:]*$/,
    };
  }

  // Foo::Bar->method or $self->method / $obj->method
  const arrow = /([A-Za-z_][\w:]*|\$[A-Za-z_]\w*)\s*->\s*(\w*)$/.exec(before);
  if (arrow) {
    const target = arrow[1];
    const from = ctx.pos - arrow[2].length;
    let pkg: string | null = null;
    if (!target.startsWith("$")) pkg = target;
    else if (target === "$self" || target === "$class" || target === "$this") pkg = packageAt(ctx.state, ctx.pos);
    else {
      // my $obj = Foo::Bar->new(...)
      const assign = new RegExp(`\\${target}\\s*=\\s*([A-Z][\\w:]*)\\s*->\\s*new\\b`).exec(ctx.state.sliceDoc(0, ctx.pos));
      if (assign) pkg = assign[1];
    }
    const local = bufferSubs(ctx.state).filter((s) => !pkg || s.pkg === pkg);
    const options: Completion[] = local.map((s) => ({ label: s.name, type: "method", detail: s.detail, boost: 3 }));
    if (pkg) options.push(...(await methodsOf(pkg)));
    if (pkg && (target === "$self" || target === "$class")) {
      const parents = [...ctx.state.doc.toString().matchAll(/use\s+(?:parent|base)\s+(?:-norequire\s*,\s*)?(?:qw\s*[(/]([^)/]*)[)/]|['"]([\w:]+)['"])/g)].flatMap((m) => (m[1] ?? m[2]).split(/\s+/)).filter(Boolean);
      for (const p of parents) options.push(...(await methodsOf(p, 1)));
    }
    return { from, options: dedupe(options), validFor: /^\w*$/ };
  }

  // Foo::Bar::baz
  const qual = /([A-Za-z_]\w*(?:::\w+)*)::(\w*)$/.exec(before);
  if (qual && !/[$@%&]$/.test(before.slice(0, before.length - qual[0].length))) {
    const pkg = qual[1];
    const from = ctx.pos - qual[2].length;
    const [fs, subs] = await Promise.all([moduleSymbols(pkg), api.indexModules(pkg + "::" + qual[2], 100).catch(() => [])]);
    const options: Completion[] = [];
    for (const m of subs) {
      const rest = m.name.slice(pkg.length + 2);
      const head = rest.split("::")[0];
      if (head) options.push({ label: head, type: "namespace", boost: -1 });
    }
    if (fs) for (const s of fs.symbols) if (s.kind !== "package") options.push({ label: s.name.replace(/^[$@%]/, ""), type: s.kind === "variable" ? "variable" : s.kind === "constant" ? "constant" : "function", detail: s.detail ?? undefined, info: fs.docs[s.name] ?? undefined });
    return { from, options: dedupe(options), validFor: /^\w*$/ };
  }

  // Variables
  const varM = /[$@%][A-Za-z_]\w*$|[$@%]$/.exec(before);
  if (varM) {
    const sigil = varM[0][0];
    const vars = bufferVariables(ctx.state, ctx.pos);
    const specials = ["$_", "@_", "$0", "@ARGV", "%ENV", "$@", "$!", "$1", "$&", "%INC", "@INC", "$self"];
    const options: Completion[] = [];
    for (const v of [...vars, ...specials]) {
      const name = v.slice(1);
      // $hash{..} and $array[..] element access use the $ sigil
      if (sigil === "$" || v[0] === sigil) options.push({ label: sigil + name, type: "variable", detail: v[0] !== sigil ? v : undefined, apply: sigil + name });
    }
    return { from: ctx.pos - varM[0].length, options: dedupe(options), validFor: /^[$@%]\w*$/ };
  }

  // Bare words: keywords, builtins, buffer subs, imported subs, snippets
  const word = ctx.matchBefore(/[A-Za-z_]\w*/);
  if (!word && !ctx.explicit) return null;
  if (word && word.text.length < 2 && !ctx.explicit) return null;
  const from = word ? word.from : ctx.pos;
  const options: Completion[] = [];
  for (const k of PERL_KEYWORDS) options.push({ label: k, type: "keyword" });
  for (const k of ["my", "our", "local", "state", "sub", "package", "use", "no", "require", "return", "__PACKAGE__", "__END__", "__DATA__"]) options.push({ label: k, type: "keyword" });
  for (const b of PERL_BUILTINS) options.push({ label: b, type: "function", detail: "builtin", boost: -1 });
  for (const s of bufferSubs(ctx.state)) options.push({ label: s.name, type: "function", detail: s.detail, boost: 2 });
  const mods = usedModules(ctx.state);
  if (mods.length) {
    const ex = await api.moduleExports(mods).catch(() => ({}) as Record<string, [string[], string[]]>);
    for (const [mod, [exp, ok]] of Object.entries(ex)) {
      for (const e of exp) if (/^\w+$/.test(e)) options.push({ label: e, type: "function", detail: mod, boost: 1 });
      for (const e of ok) if (/^\w+$/.test(e)) options.push({ label: e, type: "function", detail: `${mod} (import)`, boost: 0 });
    }
  }
  options.push(...snippetsFor("perl"));
  return { from, options: dedupe(options), validFor: /^\w*$/ };
}

function dedupe(options: Completion[]): Completion[] {
  const seen = new Set<string>();
  return options.filter((o) => {
    const k = o.label + "|" + (o.type ?? "");
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Identifier (with package qualifiers / sigil) at a document position. */
export function wordAt(state: EditorState, pos: number): { from: number; to: number; text: string } | null {
  const line = state.doc.lineAt(pos);
  const re = /[$@%&]?[A-Za-z_]\w*(?:::\w+)*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line.text))) {
    const from = line.from + m.index;
    const to = from + m[0].length;
    if (pos >= from && pos <= to) return { from, to, text: m[0] };
  }
  return null;
}

/** Resolve the symbol under the cursor to definition locations. */
export async function resolveDefinition(state: EditorState, pos: number): Promise<Location[]> {
  const w = wordAt(state, pos);
  if (!w) return [];
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, w.from - line.from);
  const name = w.text;
  // Variables: jump to the nearest preceding declaration in this buffer.
  if (/^[$@%]/.test(name)) {
    const base = name.slice(1);
    const text = state.sliceDoc(0, w.from);
    const re = new RegExp(`\\b(?:my|our|local|state)\\s*(?:\\([^)]*[$@%]${base}\\b[^)]*\\)|[$@%]${base}\\b)`, "g");
    let last: RegExpExecArray | null = null;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) last = m;
    if (last) return [{ file: state.facet(filePath), line: state.doc.lineAt(last.index).number, name, kind: "variable", package: "" }];
    return [];
  }
  const isModuleContext = /^\s*(?:use|no|require)\s+$/.test(before) || /(?:parent|base)\s+.*$/.test(before) || (name.includes("::") && /^[A-Z]/.test(name) && !/\(\s*$/.test(line.text.slice(w.to - line.from, w.to - line.from + 2)));
  if (isModuleContext) {
    const r = await api.findDefinition(name, null);
    if (r.length) return r;
  }
  // Method call: Foo->bar / $self->bar
  const arrow = /([A-Za-z_][\w:]*|\$\w+)\s*->\s*$/.exec(before);
  let pkg: string | null = null;
  if (arrow) {
    if (!arrow[1].startsWith("$")) pkg = arrow[1];
    else if (arrow[1] === "$self" || arrow[1] === "$class") pkg = packageAt(state, pos);
  }
  // Same buffer first (unless clearly another package)
  if (!name.includes("::")) {
    const subs = bufferSubs(state);
    const lines = state.doc.toString().split("\n");
    const here = subs.filter((s) => s.name === name && (!pkg || s.pkg === pkg));
    if (here.length) {
      return here.map((s) => {
        const idx = lines.findIndex((l) => new RegExp(`^\\s*sub\\s+${s.name}\\b`).test(l));
        return { file: state.facet(filePath), line: idx + 1, name: s.name, kind: "sub", package: s.pkg };
      });
    }
  }
  if (!pkg && !name.includes("::")) {
    // Imported from a used module?
    const mods = usedModules(state);
    const ex = await api.moduleExports(mods).catch(() => ({}) as Record<string, [string[], string[]]>);
    for (const [mod, [exp, ok]] of Object.entries(ex)) {
      if (exp.includes(name) || ok.includes(name)) {
        const r = await api.findDefinition(name, mod);
        if (r.length) return r;
      }
    }
  }
  return api.findDefinition(name, pkg ?? (name.includes("::") ? null : packageAt(state, pos)));
}

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export const perlHover = hoverTooltip(async (view, pos): Promise<Tooltip | null> => {
  const w = wordAt(view.state, pos);
  if (!w || /^[$@%]/.test(w.text)) return null;
  const name = w.text.replace(/^&/, "");
  let html = "";
  if (PERL_BUILTINS.has(name)) html = `<b>${name}</b> <span class="muted">Perl builtin</span><div class="muted">See <code>perldoc -f ${name}</code></div>`;
  else {
    const locs = await resolveDefinition(view.state, pos).catch(() => []);
    if (!locs.length) return null;
    const l = locs[0];
    const where = l.file.split(/[\\/]/).slice(-3).join("/");
    html = `<b>${escapeHtml(l.kind === "package" ? l.name : (l.package && l.package !== "main" ? l.package + "::" : "") + l.name)}</b>${l.detail ? `<code>${escapeHtml(l.detail)}</code>` : ""} <span class="muted">${l.kind}</span>`;
    if (l.doc) html += `<div class="doc">${escapeHtml(l.doc).replace(/\n/g, "<br>")}</div>`;
    html += `<div class="muted">${escapeHtml(where)}:${l.line}</div>`;
  }
  return {
    pos: w.from,
    end: w.to,
    above: true,
    create() {
      const dom = document.createElement("div");
      dom.className = "cm-hover-doc";
      dom.innerHTML = html;
      return { dom };
    },
  };
});

/** Ctrl/Cmd+click navigation. `navigate` is provided by the editor manager. */
export function gotoDefinitionOnClick(navigate: (locs: Location[]) => void) {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      const mod = /Mac/.test(navigator.platform) ? event.metaKey : event.ctrlKey;
      if (!mod || event.button !== 0) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos == null) return false;
      event.preventDefault();
      resolveDefinition(view.state, pos).then(navigate);
      return true;
    },
  });
}
