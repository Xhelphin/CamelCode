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

export type LanguageId = "perl" | "tt" | "html" | "javascript" | "typescript" | "css" | "json" | "markdown" | "yaml" | "shell" | "sql" | "text";

export const LANGUAGE_NAMES: Record<LanguageId, string> = {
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

/** Language registry that plugins can extend (see docs/plugins.md). */
export const extraLanguages: { test: (path: string) => boolean; id: string; name: string; load: () => Extension }[] = [];

export function detectLanguage(path: string, text: string): LanguageId {
  const name = path.split(/[\\/]/).pop() ?? "";
  const lower = name.toLowerCase();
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

export function languageExtension(id: LanguageId | string): Extension {
  switch (id) {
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
      const extra = extraLanguages.find((l) => l.id === id);
      return extra ? extra.load() : [];
    }
  }
}
