// Languages contributed by plugins (manifest `contributes.languages`).
//
// A grammar is JSON describing a CodeMirror "simple mode" state machine:
//
//   { "states": { "start": [ { "regex": "\\bmy\\b", "token": "keyword" }, ... ], "string": [...] },
//     "regions": [ { "start": "<%", "end": "%>", "state": "perl" } ] }
//
// Token names are the theme's syntax keys (keyword, string, comment, templateDelimiter, ...), so
// contributed languages follow the active colour scheme.
//
// base "text" (default): the whole file is tokenised with the state machine.
// base "html": the file is highlighted as HTML, and every `regions` match is tokenised with the
// grammar on top of it. This is how template languages (Mason, HTML::Template, Mojo templates...)
// get HTML and directive highlighting together.
import { EditorState, RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { LanguageSupport, StreamLanguage, StringStream, type StreamParser } from "@codemirror/language";
import { simpleMode, type Rule } from "@codemirror/legacy-modes/mode/simple-mode";
import { html } from "@codemirror/lang-html";
import type { Tag } from "@lezer/highlight";
import { SYNTAX_KEYS, synVar } from "../themes/themes";
import type { ContributedLanguage } from "../plugins/api";
import { registerLanguage } from "./index";

export interface GrammarRule {
  regex: string;
  token?: string | string[] | null;
  sol?: boolean;
  next?: string;
  push?: string;
  pop?: boolean;
  indent?: boolean;
  dedent?: boolean;
}
export interface GrammarRegion {
  start: string;
  end: string;
  /** Grammar state used inside the region (default "start"). */
  state?: string;
  /** Token for the start/end delimiters (default "templateDelimiter"). */
  delimiter?: string;
  /** Regex flags for start/end; "m" is always added so ^ and $ match at line boundaries. */
  flags?: string;
}
export interface Grammar {
  states: Record<string, GrammarRule[]>;
  regions?: GrammarRegion[];
}

const KNOWN_TOKENS = new Set(Object.keys(SYNTAX_KEYS));

function tokensOf(t: GrammarRule["token"]): string[] {
  if (!t) return [];
  return (Array.isArray(t) ? t : [t]).flatMap((x) => (x ? x.split(/\s+/) : []));
}

/** Validate a grammar; returns a list of problems (empty when it is usable). */
export function validateGrammar(g: unknown, base: "text" | "html" = "text"): string[] {
  const errors: string[] = [];
  if (!g || typeof g !== "object") return ["grammar must be a JSON object"];
  const gr = g as Grammar;
  if (!gr.states || typeof gr.states !== "object") return ['grammar needs a "states" object'];
  if (!Array.isArray(gr.states.start)) errors.push('grammar needs a "start" state');
  const names = new Set(Object.keys(gr.states));
  for (const [state, rules] of Object.entries(gr.states)) {
    if (!Array.isArray(rules)) {
      errors.push(`state "${state}" must be a list of rules`);
      continue;
    }
    rules.forEach((r, i) => {
      const where = `${state}[${i}]`;
      if (typeof r?.regex !== "string") return errors.push(`${where}: "regex" must be a string`);
      try {
        if (new RegExp(r.regex).test("")) errors.push(`${where}: regex /${r.regex}/ matches empty text`);
      } catch (e: any) {
        errors.push(`${where}: bad regex /${r.regex}/: ${e.message}`);
      }
      for (const tok of tokensOf(r.token)) if (!KNOWN_TOKENS.has(tok)) errors.push(`${where}: unknown token "${tok}"`);
      for (const target of [r.next, r.push]) if (target && !names.has(target)) errors.push(`${where}: no state named "${target}"`);
    });
  }
  if (gr.regions !== undefined) {
    if (!Array.isArray(gr.regions)) errors.push('"regions" must be a list');
    else if (base !== "html") errors.push('"regions" only apply to languages with base "html"');
    else
      gr.regions.forEach((r, i) => {
        for (const k of ["start", "end"] as const) {
          try {
            const re = new RegExp(r[k], "m" + (r.flags ?? "").replace(/[gmy]/g, ""));
            if (k === "start" && re.test("")) errors.push(`regions[${i}]: start matches empty text`);
          } catch (e: any) {
            errors.push(`regions[${i}].${k}: bad regex: ${e.message}`);
          }
        }
        if (r.state && !names.has(r.state)) errors.push(`regions[${i}]: no state named "${r.state}"`);
        if (r.delimiter && !KNOWN_TOKENS.has(r.delimiter)) errors.push(`regions[${i}]: unknown token "${r.delimiter}"`);
      });
  }
  return errors;
}

/** Compile the grammar's state machine into a CodeMirror stream parser, starting in `startState`. */
export function compileGrammar(g: Grammar, comment?: ContributedLanguage["comment"], startState = "start"): StreamParser<any> {
  const states: Record<string, Rule[]> = {};
  for (const [name, rules] of Object.entries(g.states)) states[name] = rules.map((r) => ({ ...r, regex: new RegExp(r.regex) }));
  // simpleMode always begins in "start": alias it when a region asks for another state.
  if (startState !== "start") states.start = states[startState];
  const parser = simpleMode(states as any) as StreamParser<any>;
  const tokenTable: Record<string, Tag> = {};
  for (const [key, tags] of Object.entries(SYNTAX_KEYS)) tokenTable[key] = tags[0];
  const commentTokens = comment && { line: comment.line, block: comment.block && { open: comment.block[0], close: comment.block[1] } };
  return { ...parser, tokenTable, languageData: { ...(parser.languageData ?? {}), ...(commentTokens ? { commentTokens } : {}) } };
}

export interface OverlayToken {
  from: number;
  to: number;
  token: string;
}

/**
 * Find the grammar's regions in `text` and tokenise them. Returns region extents and tokens,
 * both sorted by position. Pure so it can be tested without an editor.
 */
export function tokenizeRegions(text: string, g: Grammar, limit = 2_000_000) {
  const regions: { from: number; to: number }[] = [];
  const tokens: OverlayToken[] = [];
  const defs = (g.regions ?? []).map((r) => {
    const flags = "gm" + (r.flags ?? "").replace(/[gmy]/g, "");
    return { start: new RegExp(r.start, flags), end: new RegExp(r.end, flags), delimiter: r.delimiter ?? "templateDelimiter", parser: compileGrammar(g, undefined, r.state ?? "start") };
  });
  if (!defs.length) return { regions, tokens };
  const max = Math.min(text.length, limit);
  let pos = 0;
  while (pos < max) {
    // Earliest start match; ties go to the region listed first.
    let best: { def: (typeof defs)[number]; m: RegExpExecArray } | null = null;
    for (const def of defs) {
      def.start.lastIndex = pos;
      const m = def.start.exec(text);
      if (m && m[0].length && (!best || m.index < best.m.index)) best = { def, m };
    }
    if (!best || best.m.index >= max) break;
    const { def, m } = best;
    const open = m.index;
    const innerFrom = open + m[0].length;
    def.end.lastIndex = innerFrom;
    const e = def.end.exec(text);
    const innerTo = e ? e.index : text.length;
    const close = e ? e.index + e[0].length : text.length;
    regions.push({ from: open, to: close });
    tokens.push({ from: open, to: innerFrom, token: def.delimiter });
    tokenizeSpan(text, innerFrom, innerTo, def.parser, tokens);
    if (close > innerTo) tokens.push({ from: innerTo, to: close, token: def.delimiter });
    // A zero-length end (like "$") must not stall the scan.
    pos = Math.max(close, innerFrom, open + 1);
  }
  return { regions, tokens };
}

function tokenizeSpan(text: string, from: number, to: number, parser: StreamParser<any>, out: OverlayToken[]) {
  const state = parser.startState!(2);
  let lineStart = from;
  while (lineStart <= to) {
    let lineEnd = text.indexOf("\n", lineStart);
    if (lineEnd < 0 || lineEnd > to) lineEnd = to;
    const line = text.slice(lineStart, lineEnd);
    if (!line.length) parser.blankLine?.(state, 2);
    const stream = new StringStream(line, 4, 2);
    let guard = 0;
    while (!stream.eol() && guard++ < 10_000) {
      const before = stream.pos;
      const style = parser.token(stream, state);
      if (stream.pos === before) stream.pos++; // never loop on a rule that matched nothing
      stream.start = stream.pos;
      if (style) for (const tok of style.split(/\s+/)) if (KNOWN_TOKENS.has(tok)) out.push({ from: lineStart + before, to: lineStart + stream.pos, token: tok });
    }
    if (lineEnd >= to) break;
    lineStart = lineEnd + 1;
  }
}

const regionMark = Decoration.mark({ class: "cm-tpl-region" });
const tokenMarks = new Map<string, Decoration>();
const markFor = (tok: string) => {
  let d = tokenMarks.get(tok);
  if (!d) tokenMarks.set(tok, (d = Decoration.mark({ class: `cm-tok-${tok}` })));
  return d;
};

function overlayDecorations(view: EditorView, g: Grammar): DecorationSet {
  const { regions, tokens } = tokenizeRegions(view.state.doc.toString(), g);
  const all: { from: number; to: number; deco: Decoration; rank: number }[] = [];
  for (const r of regions) if (r.to > r.from) all.push({ from: r.from, to: r.to, deco: regionMark, rank: 0 });
  for (const t of tokens) if (t.to > t.from) all.push({ from: t.from, to: t.to, deco: markFor(t.token), rank: 1 });
  all.sort((a, b) => a.from - b.from || a.rank - b.rank);
  const b = new RangeSetBuilder<Decoration>();
  for (const d of all) b.add(d.from, d.to, d.deco);
  return b.finish();
}

const overlayTheme = (() => {
  const spec: Record<string, Record<string, string>> = {
    // Inside a region the HTML highlighting underneath steps aside for the template tokens.
    ".cm-tpl-region span:not([class*='cm-tok-'])": { color: "inherit", fontStyle: "inherit", fontWeight: "inherit", textDecoration: "inherit" },
    ".cm-tpl-region": { color: "var(--c-editor-foreground)" },
  };
  for (const key of Object.keys(SYNTAX_KEYS))
    spec[`.cm-tok-${key}`] = {
      color: `var(${synVar(key, "color")})`,
      fontStyle: `var(${synVar(key, "style")})`,
      fontWeight: `var(${synVar(key, "weight")})`,
      textDecoration: `var(${synVar(key, "decoration")})`,
    };
  return EditorView.baseTheme(spec);
})();

function htmlOverlay(g: Grammar): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = overlayDecorations(view, g);
      }
      update(u: ViewUpdate) {
        if (u.docChanged) this.decorations = overlayDecorations(u.view, g);
      }
    },
    { decorations: (v) => v.decorations },
  );
  return [plugin, overlayTheme];
}

/** Build the editor extension for a contributed language. Throws if the grammar is invalid. */
export function contributedLanguageExtension(lang: ContributedLanguage, grammar: Grammar): () => Extension {
  const base = lang.base ?? "text";
  const errors = validateGrammar(grammar, base);
  if (errors.length) throw new Error(errors.slice(0, 5).join("; "));
  if (base === "html") {
    const commentTokens = lang.comment && { line: lang.comment.line, block: lang.comment.block && { open: lang.comment.block[0], close: lang.comment.block[1] } };
    return () => [html(), htmlOverlay(grammar), commentTokens ? EditorState.languageData.of(() => [{ commentTokens }]) : []];
  }
  const language = StreamLanguage.define({ name: lang.id, ...compileGrammar(grammar, lang.comment) });
  return () => new LanguageSupport(language);
}

/** Register a plugin's language; returns a function that removes it again. */
export function registerContributedLanguage(pluginId: string, lang: ContributedLanguage, grammar: Grammar): () => void {
  const load = contributedLanguageExtension(lang, grammar);
  let firstLine: RegExp | undefined;
  if (lang.firstLine) firstLine = new RegExp(lang.firstLine);
  return registerLanguage({
    id: lang.id,
    name: lang.name,
    plugin: pluginId,
    extensions: (lang.extensions ?? []).map((e) => e.replace(/^\./, "").toLowerCase()),
    filenames: (lang.filenames ?? []).map((f) => f.toLowerCase()),
    firstLine,
    load,
  });
}
