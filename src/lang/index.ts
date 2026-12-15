// Map files to languages.
import type { Extension } from "@codemirror/state";
import { LanguageSupport, StreamLanguage } from "@codemirror/language";
import { javascript } from "@codemirror/lang-javascript";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { yaml } from "@codemirror/lang-yaml";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { standardSQL } from "@codemirror/legacy-modes/mode/sql";
import { perl } from "./perl";
import { templateToolkit, looksLikeTT } from "./tt/index";

export type BuiltinLanguageId = "perl" | "tt" | "html" | "javascript" | "typescript" | "css" | "json" | "markdown" | "yaml" | "shell" | "sql" | "text";
/** Built-in ids, or the id of a language contributed by a plugin. */
export type LanguageId = BuiltinLanguageId | (string & {});

export const LANGUAGE_NAMES: Record<string, string> = {
  perl: "Perl",
  tt: "Template Toolkit",
  html: "HTML",
  javascript: "JavaScript",
  typescript: "TypeScript",
  css: "CSS",
  json: "JSON",
  markdown: "Markdown",
  yaml: "YAML",
  shell: "Shell",
  sql: "SQL",
  text: "Plain Text",
};

const EXT: Record<string, LanguageId> = {
  pl: "perl", pm: "perl", cgi: "perl", t: "perl", psgi: "perl", fcgi: "perl", pod: "perl", plx: "perl",
  tt: "tt", tt2: "tt", tmpl: "tt", tpl: "tt", inc: "tt",
  html: "html", htm: "html", xhtml: "html",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", tsx: "typescript",
  css: "css", scss: "css", less: "css",
  json: "json",
  md: "markdown", markdown: "markdown",
  yml: "yaml", yaml: "yaml",
  sh: "shell", bash: "shell", zsh: "shell",
  sql: "sql",
};

/** A language contributed by a plugin (see src/lang/contributed.ts and docs/plugins.md). */
export interface RegisteredLanguage {
  id: string;
  name: string;
  plugin: string;
  extensions: string[];
  filenames: string[];
  firstLine?: RegExp;
  load: () => Extension;
}
const contributed: RegisteredLanguage[] = [];

export function registerLanguage(lang: RegisteredLanguage): () => void {
  const prevName = LANGUAGE_NAMES[lang.id];
  contributed.unshift(lang);
  LANGUAGE_NAMES[lang.id] = lang.name;
  return () => {
    const i = contributed.indexOf(lang);
    if (i >= 0) contributed.splice(i, 1);
    const next = contributed.find((l) => l.id === lang.id);
    if (next) LANGUAGE_NAMES[lang.id] = next.name;
    else if (prevName !== undefined) LANGUAGE_NAMES[lang.id] = prevName;
    else delete LANGUAGE_NAMES[lang.id];
  };
}

export function contributedLanguages(): readonly RegisteredLanguage[] {
  return contributed;
}

function detectContributed(lower: string, text: string): string | null {
  if (!contributed.length) return null;
  // Longest extension wins so "html.ep" beats "html".
  let best: { id: string; len: number } | null = null;
  for (const l of contributed) {
    if (l.filenames.includes(lower)) return l.id;
    for (const e of l.extensions) if (lower.endsWith("." + e) && (!best || e.length > best.len)) best = { id: l.id, len: e.length };
  }
  if (best) return best.id;
  const first = text.slice(0, 300).split("\n")[0];
  return contributed.find((l) => l.firstLine?.test(first))?.id ?? null;
}

export function detectLanguage(path: string, text: string): LanguageId {
  const name = path.split(/[\\/]/).pop() ?? "";
  const lower = name.toLowerCase();
  const plugin = detectContributed(lower, text);
  if (plugin) return plugin;
  if (lower.endsWith(".html.tt") || lower.endsWith(".tt.html")) return "tt";
  const ext = lower.includes(".") ? lower.split(".").pop()! : "";
  let id = EXT[ext];
  if (!id) {
    const first = text.slice(0, 200).split("\n")[0];
    if (/^#!.*\bperl\b/.test(first)) return "perl";
    if (/^#!.*\b(ba|z)?sh\b/.test(first)) return "shell";
    if (lower === "makefile.pl" || lower === "cpanfile" || lower === "build.pl") return "perl";
    return "text";
  }
  if (id === "html" && looksLikeTT(text)) id = "tt";
  return id;
}

export function languageExtension(id: LanguageId): Extension {
  switch (contributed.some((l) => l.id === id) ? "" : id) {
    case "perl":
      return perl();
    case "tt":
      return templateToolkit();
    case "html":
      return html();
    case "javascript":
      return javascript({ jsx: true });
    case "typescript":
      return javascript({ typescript: true, jsx: true });
    case "css":
      return css();
    case "json":
      return json();
    case "markdown":
      return markdown();
    case "yaml":
      return yaml();
    case "shell":
      return new LanguageSupport(StreamLanguage.define(shell));
    case "sql":
      return new LanguageSupport(StreamLanguage.define(standardSQL));
    default: {
      const extra = contributed.find((l) => l.id === id);
      if (!extra) return [];
      try {
        return extra.load();
      } catch (e) {
        console.warn(`language ${id} failed to load`, e);
        return [];
      }
    }
  }
}
