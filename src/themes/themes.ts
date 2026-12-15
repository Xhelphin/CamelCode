// Theme model: JSON files map UI colour keys and syntax keys to colours.
// Everything is applied through CSS custom properties, so switching themes never
// reconfigures editors. See docs/themes.md for the file format.
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t, type Tag } from "@lezer/highlight";
import { customTags } from "../lang/tags";
import camelDark from "./camel-dark.json";
import camelLight from "./camel-light.json";

export interface SyntaxStyle { color?: string; fontStyle?: string; fontWeight?: string; textDecoration?: string }
export interface Theme {
  id: string;
  name: string;
  type: "dark" | "light";
  ui: Record<string, string>;
  syntax: Record<string, SyntaxStyle | string>;
  file?: string;
}

export const BUILTIN_THEMES: Theme[] = [camelDark as Theme, camelLight as Theme];

/** Syntax keys that theme files can set, with the highlight tags they apply to. */
export const SYNTAX_KEYS: Record<string, Tag[]> = {
  keyword: [t.keyword, t.modifier, t.self],
  controlKeyword: [t.controlKeyword],
  definitionKeyword: [t.definitionKeyword],
  operatorKeyword: [t.operatorKeyword],
  string: [t.string, t.character],
  specialString: [t.special(t.string)],
  regexp: [t.regexp],
  escape: [t.escape],
  number: [t.number, t.integer, t.float],
  atom: [t.atom, t.bool, t.null],
  comment: [t.comment, t.lineComment, t.blockComment],
  docComment: [t.docComment],
  variable: [t.variableName],
  variableSpecial: [t.special(t.variableName), t.local(t.variableName)],
  function: [t.function(t.variableName)],
  functionDefinition: [t.definition(t.function(t.variableName)), t.function(t.definition(t.variableName))],
  builtin: [t.standard(t.variableName), t.standard(t.function(t.variableName))],
  constant: [t.constant(t.variableName)],
  property: [t.propertyName],
  method: [t.function(t.propertyName)],
  namespace: [t.namespace],
  type: [t.typeName, t.className],
  tag: [t.tagName],
  attribute: [t.attributeName],
  attributeValue: [t.attributeValue],
  operator: [t.operator, t.derefOperator, t.definitionOperator],
  punctuation: [t.punctuation, t.separator],
  bracket: [t.paren, t.brace, t.squareBracket, t.angleBracket],
  meta: [t.meta, t.processingInstruction, t.documentMeta],
  label: [t.labelName],
  heading: [t.heading],
  link: [t.link, t.url],
  invalid: [t.invalid],
  templateDelimiter: [customTags.templateDelimiter],
  templateKeyword: [customTags.templateKeyword],
};

/** Fallback chain for keys a theme doesn't define. */
const FALLBACK: Record<string, string> = {
  controlKeyword: "keyword",
  definitionKeyword: "keyword",
  operatorKeyword: "keyword",
  specialString: "string",
  regexp: "string",
  escape: "keyword",
  docComment: "comment",
  variableSpecial: "variable",
  functionDefinition: "function",
  builtin: "function",
  constant: "variable",
  method: "function",
  type: "namespace",
  attributeValue: "string",
  bracket: "punctuation",
  templateKeyword: "keyword",
  templateDelimiter: "meta",
};

export const cssVar = (key: string) => `--c-${key.replace(/\./g, "-")}`;
export const synVar = (key: string, prop: string) => `--s-${key}-${prop}`;

function resolveSyntax(theme: Theme, key: string): SyntaxStyle {
  let k: string | undefined = key;
  while (k) {
    const v = theme.syntax[k];
    if (v) return typeof v === "string" ? { color: v } : v;
    k = FALLBACK[k];
  }
  return {};
}

/** Fill in UI keys missing from a user theme using the built-in theme of the same type. */
export function completeTheme(theme: Theme): Theme {
  const base = theme.type === "light" ? (camelLight as Theme) : (camelDark as Theme);
  return { ...theme, ui: { ...base.ui, ...theme.ui }, syntax: { ...theme.syntax } };
}

export function themeVariables(theme: Theme): Record<string, string> {
  const full = completeTheme(theme);
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(full.ui)) vars[cssVar(k)] = v;
  for (const key of Object.keys(SYNTAX_KEYS)) {
    const s = resolveSyntax(full, key);
    vars[synVar(key, "color")] = s.color ?? "inherit";
    vars[synVar(key, "style")] = s.fontStyle ?? "normal";
    vars[synVar(key, "weight")] = s.fontWeight ?? "normal";
    vars[synVar(key, "decoration")] = s.textDecoration ?? "none";
  }
  return vars;
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  for (const [k, v] of Object.entries(themeVariables(theme))) root.style.setProperty(k, v);
  root.dataset.theme = theme.type;
  root.style.colorScheme = theme.type;
}

export const themeHighlighting = syntaxHighlighting(
  HighlightStyle.define(
    Object.entries(SYNTAX_KEYS).map(([key, tags]) => ({
      tag: tags,
      color: `var(${synVar(key, "color")})`,
      fontStyle: `var(${synVar(key, "style")})`,
      fontWeight: `var(${synVar(key, "weight")})`,
      textDecoration: `var(${synVar(key, "decoration")})`,
    })),
  ),
);

const v = (k: string) => `var(${cssVar(k)})`;
export const editorChrome = EditorView.theme({
  "&": { color: v("editor.foreground"), backgroundColor: v("editor.background"), height: "100%" },
  ".cm-content": { caretColor: v("editor.cursor") },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: v("editor.cursor") },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: v("editor.selection") + " !important" },
  ".cm-activeLine": { backgroundColor: v("editor.lineHighlight") },
  ".cm-gutters": { backgroundColor: v("editor.gutterBackground"), color: v("editor.gutterForeground"), border: "none" },
  ".cm-activeLineGutter": { backgroundColor: v("editor.lineHighlight"), color: v("editor.gutterActiveForeground") },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: v("editor.matchingBracket"), outline: "none" },
  ".cm-searchMatch": { backgroundColor: v("editor.searchMatch") },
  ".cm-searchMatch.cm-searchMatch-selected": { outline: `1px solid ${v("accent")}` },
  ".cm-selectionMatch": { backgroundColor: v("editor.searchMatch") },
  ".cm-foldPlaceholder": { backgroundColor: v("list.hover"), border: "none", color: v("foregroundMuted") },
  ".cm-tooltip": { backgroundColor: v("panel.background"), color: v("foreground"), border: `1px solid ${v("border")}` },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: v("list.active"), color: v("foreground") },
  ".cm-panels": { backgroundColor: v("toolbar.background"), color: v("foreground") },
  ".cm-panels input, .cm-panels button": { color: v("foreground") },
  ".cm-highlightSpace": { backgroundImage: `radial-gradient(circle at 50% 55%, ${v("editor.whitespace")} 11%, transparent 5%)` },
  ".cm-highlightTab": { backgroundImage: "none", borderBottom: `1px solid ${v("editor.whitespace")}` },
});

// ---- VS Code theme import -------------------------------------------------

const VSCODE_SCOPES: [string, string][] = [
  ["comment.block.documentation", "docComment"],
  ["comment", "comment"],
  ["string.regexp", "regexp"],
  ["string.interpolated", "specialString"],
  ["string", "string"],
  ["constant.character.escape", "escape"],
  ["constant.numeric", "number"],
  ["constant.language", "atom"],
  ["constant", "constant"],
  ["keyword.control", "controlKeyword"],
  ["keyword.operator", "operator"],
  ["keyword", "keyword"],
  ["storage.type", "definitionKeyword"],
  ["storage", "keyword"],
  ["entity.name.function", "functionDefinition"],
  ["support.function", "builtin"],
  ["meta.function-call", "function"],
  ["variable.language", "variableSpecial"],
  ["variable.other.predefined", "variableSpecial"],
  ["variable.other.property", "property"],
  ["variable", "variable"],
  ["entity.name.tag", "tag"],
  ["entity.other.attribute-name", "attribute"],
  ["entity.name.type", "type"],
  ["entity.name.class", "type"],
  ["entity.name.namespace", "namespace"],
  ["support.class", "namespace"],
  ["support.type.property-name", "property"],
  ["punctuation.section.embedded", "templateDelimiter"],
  ["punctuation", "punctuation"],
  ["markup.heading", "heading"],
  ["markup.underline.link", "link"],
  ["invalid", "invalid"],
  ["meta.preprocessor", "meta"],
];

const VSCODE_COLORS: Record<string, string> = {
  "editor.background": "editor.background",
  "editor.foreground": "editor.foreground",
  "editor.lineHighlightBackground": "editor.lineHighlight",
  "editor.selectionBackground": "editor.selection",
  "editorCursor.foreground": "editor.cursor",
  "editorLineNumber.foreground": "editor.gutterForeground",
  "editorLineNumber.activeForeground": "editor.gutterActiveForeground",
  "editorGutter.background": "editor.gutterBackground",
  "editorBracketMatch.background": "editor.matchingBracket",
  "editor.findMatchHighlightBackground": "editor.searchMatch",
  "editorWhitespace.foreground": "editor.whitespace",
  "sideBar.background": "sidebar.background",
  "titleBar.activeBackground": "toolbar.background",
  "panel.background": "panel.background",
  "statusBar.background": "statusBar.background",
  "statusBar.foreground": "statusBar.foreground",
  "tab.activeBackground": "tab.activeBackground",
  "tab.inactiveBackground": "tab.inactiveBackground",
  "tab.activeBorderTop": "tab.activeBorder",
  "focusBorder": "accent",
  "foreground": "foreground",
  "descriptionForeground": "foregroundMuted",
  "panel.border": "border",
  "list.hoverBackground": "list.hover",
  "list.activeSelectionBackground": "list.active",
  "input.background": "input.background",
  "input.border": "input.border",
  "button.background": "button.background",
  "button.foreground": "button.foreground",
  "editorError.foreground": "error",
  "editorWarning.foreground": "warning",
  "editorInfo.foreground": "info",
  "editorGutter.addedBackground": "git.added",
  "editorGutter.modifiedBackground": "git.modified",
  "editorGutter.deletedBackground": "git.deleted",
};

export function isVSCodeTheme(json: any): boolean {
  return json && (Array.isArray(json.tokenColors) || (json.colors && !json.ui));
}

export function fromVSCodeTheme(json: any, fallbackName = "Imported theme"): Theme {
  const type: "dark" | "light" = json.type === "light" ? "light" : json.type === "dark" ? "dark" : /light/i.test(json.name ?? "") ? "light" : "dark";
  const ui: Record<string, string> = {};
  for (const [vk, ok] of Object.entries(VSCODE_COLORS)) if (json.colors?.[vk]) ui[ok] = json.colors[vk];
  if (ui["editor.background"] && !ui["background"]) ui["background"] = ui["editor.background"];
  if (ui["editor.foreground"] && !ui["foreground"]) ui["foreground"] = ui["editor.foreground"];
  const syntax: Record<string, SyntaxStyle> = {};
  const rules: { scope: string; settings: any }[] = [];
  for (const tc of json.tokenColors ?? []) {
    const scopes = Array.isArray(tc.scope) ? tc.scope : typeof tc.scope === "string" ? tc.scope.split(",") : [];
    for (const s of scopes) rules.push({ scope: s.trim(), settings: tc.settings ?? {} });
  }
  for (const [prefix, key] of VSCODE_SCOPES) {
    if (syntax[key]) continue;
    // most specific rule whose scope starts with the prefix
    const match = rules.filter((r) => r.scope === prefix || r.scope.startsWith(prefix + ".")).sort((a, b) => a.scope.length - b.scope.length)[0];
    if (match?.settings.foreground) {
      const fs: string = match.settings.fontStyle ?? "";
      syntax[key] = {
        color: match.settings.foreground,
        fontStyle: fs.includes("italic") ? "italic" : undefined,
        fontWeight: fs.includes("bold") ? "bold" : undefined,
      };
    }
  }
  const defaults = (json.tokenColors ?? []).find((tc: any) => !tc.scope)?.settings;
  if (defaults?.foreground && !syntax.variable) syntax.variable = { color: defaults.foreground };
  return { id: "vscode-" + (json.name ?? fallbackName).toLowerCase().replace(/\W+/g, "-"), name: json.name ?? fallbackName, type, ui, syntax };
}

/** Normalise a theme JSON file from the user's themes folder. */
export function loadThemeFile(json: any): Theme | null {
  if (!json || typeof json !== "object") return null;
  const name = json.name ?? (json.file ? String(json.file).split(/[\\/]/).pop()!.replace(/\.json$/, "") : "Untitled");
  if (isVSCodeTheme(json)) return { ...fromVSCodeTheme(json, name), file: json.file };
  return {
    id: json.id ?? "user-" + name.toLowerCase().replace(/\W+/g, "-"),
    name,
    type: json.type === "light" ? "light" : "dark",
    ui: json.ui ?? {},
    syntax: json.syntax ?? {},
    file: json.file,
  };
}
