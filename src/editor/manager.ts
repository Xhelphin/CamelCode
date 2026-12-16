// Editor manager: one CodeMirror view, one EditorState per open file (keeps undo history,
// selections and scroll position per tab). Also owns save / check / format / navigation.
import { EditorState, Compartment, type Extension, Transaction, RangeSetBuilder } from "@codemirror/state";
import {
  EditorView, keymap, lineNumbers, highlightActiveLineGutter, highlightSpecialChars, drawSelection, dropCursor,
  rectangularSelection, crosshairCursor, highlightWhitespace, highlightTrailingWhitespace,
  ViewPlugin, Decoration, type DecorationSet, type ViewUpdate,
} from "@codemirror/view";
import { indentOnInput, bracketMatching, foldGutter, foldKeymap, indentUnit, codeFolding } from "@codemirror/language";
import {
  history, defaultKeymap, historyKeymap, indentWithTab, toggleComment, copyLineDown, deleteLine, moveLineUp, moveLineDown,
  selectParentSyntax, cursorMatchingBracket, insertBlankLine, simplifySelection,
} from "@codemirror/commands";
import { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap, type CompletionSource } from "@codemirror/autocomplete";
import { searchKeymap, highlightSelectionMatches, search, selectNextOccurrence, openSearchPanel } from "@codemirror/search";
import { lintGutter, setDiagnostics, lintKeymap, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { api, type Diagnostic, type Location } from "../ipc/api";
import { getState, setState, notify, updateTab, type Tab } from "../app/store";
import { detectLanguage, languageExtension, LANGUAGE_NAMES, contributedLanguages } from "../lang/index";
import { setTTTags } from "../lang/tt/index";
import { themeHighlighting, editorChrome } from "../themes/themes";
import { breakpointGutter, setBreakpointsEffect, getBreakpoints, debugLineField, setDebugLineEffect, vcsGutter, setChangesEffect } from "./gutters";
import { perlCompletion, perlHover, gotoDefinitionOnClick, filePath, resolveDefinition, invalidateModuleCache } from "./perlIntel";
import { snippetsFor } from "./snippets";
import { basename, samePath, relative } from "../app/paths";
import { effectiveIncludes } from "../app/project";
import { pluginEvents } from "../plugins/events";
import { askConfirm, askInput } from "../app/modal";
import { lspExtensions, lspDidOpen, lspDidChange, lspDidSave, lspDidClose, lspCompletion } from "./lsp";

/**
 * Like CodeMirror's highlightActiveLine(), but only for empty (collapsed) cursors, as VS Code does.
 * Themes often use an opaque line-highlight colour, and with drawSelection() the selection layer
 * sits behind the line elements, so a highlighted line would hide the selection on it.
 */
const activeLineDeco = Decoration.line({ class: "cm-activeLine" });
const activeLineWhenCollapsed = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(u: ViewUpdate) {
    if (u.docChanged || u.selectionSet || u.viewportChanged) this.decorations = this.build(u.view);
  }
  build(view: EditorView): DecorationSet {
    const builder = new RangeSetBuilder<typeof activeLineDeco>();
    let last = -1;
    for (const r of view.state.selection.ranges) {
      if (!r.empty) continue;
      const line = view.lineBlockAt(r.head);
      if (line.from > last) {
        builder.add(line.from, line.from, activeLineDeco);
        last = line.from;
      }
    }
    return builder.finish();
  }
}, { decorations: (v) => v.decorations });

let view: EditorView | null = null;
const states = new Map<string, EditorState>();
const saved = new Map<string, string>(); // last saved text per path
const scrollPos = new Map<string, number>();
const viewListeners = new Set<() => void>();
const checkTimers = new Map<string, number>();
const extraCompletions: { language: string; source: CompletionSource }[] = [];

const comp = {
  tab: new Compartment(),
  wrap: new Compartment(),
  whitespace: new Compartment(),
  brackets: new Compartment(),
  font: new Compartment(),
  keys: new Compartment(),
};
/** Holds each state's language so plugin languages can be swapped in without reopening tabs. */
const langComp = new Compartment();

export function getView() {
  return view;
}
export function onViewChange(fn: () => void) {
  viewListeners.add(fn);
  return () => viewListeners.delete(fn);
}

export function attachView(v: EditorView | null) {
  view = v;
  const active = getState().active;
  if (v && active && states.has(active)) v.setState(states.get(active)!);
  viewListeners.forEach((f) => f());
}

export function registerCompletionSource(language: string, source: CompletionSource) {
  extraCompletions.push({ language, source });
  return () => {
    const i = extraCompletions.findIndex((c) => c.source === source);
    if (i >= 0) extraCompletions.splice(i, 1);
  };
}

function settingsExtensions(): Record<keyof typeof comp, Extension> {
  const s = getState().settings;
  const unit = s["editor.insertSpaces"] ? " ".repeat(Math.max(1, s["editor.tabSize"])) : "\t";
  return {
    tab: [EditorState.tabSize.of(s["editor.tabSize"]), indentUnit.of(unit)],
    wrap: s["editor.wordWrap"] ? EditorView.lineWrapping : [],
    whitespace: s["editor.showWhitespace"] ? [highlightWhitespace(), highlightTrailingWhitespace()] : [],
    brackets: s["editor.autoCloseBrackets"] ? closeBrackets() : [],
    font: EditorView.theme({
      "&": { fontSize: `${s["editor.fontSize"]}px` },
      ".cm-scroller": { fontFamily: s["editor.fontFamily"], lineHeight: String(s["editor.lineHeight"]), fontVariantLigatures: s["editor.fontLigatures"] ? "normal" : "none" },
    }),
    keys: keymap.of(presetKeymap(s["workbench.keymap"])),
  };
}

function presetKeymap(preset: "jetbrains" | "vscode") {
  if (preset === "vscode") {
    return [
      { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
      { key: "Mod-Shift-k", run: deleteLine },
      { key: "Alt-ArrowUp", run: moveLineUp },
      { key: "Alt-ArrowDown", run: moveLineDown },
      { key: "Shift-Alt-ArrowDown", run: copyLineDown },
      { key: "Mod-/", run: toggleComment },
      { key: "Mod-Enter", run: insertBlankLine },
      { key: "Mod-Shift-\\", run: cursorMatchingBracket },
      { key: "Shift-Alt-ArrowRight", run: selectParentSyntax },
    ];
  }
  return [
    { key: "Mod-d", run: copyLineDown, preventDefault: true },
    { key: "Mod-y", run: deleteLine, preventDefault: true },
    { key: "Alt-j", run: selectNextOccurrence },
    { key: "Mod-Shift-ArrowUp", run: moveLineUp },
    { key: "Mod-Shift-ArrowDown", run: moveLineDown },
    { key: "Alt-Shift-ArrowUp", run: moveLineUp },
    { key: "Alt-Shift-ArrowDown", run: moveLineDown },
    { key: "Mod-/", run: toggleComment },
    { key: "Mod-w", run: selectParentSyntax, preventDefault: true },
    { key: "Mod-Shift-m", run: cursorMatchingBracket },
    { key: "Shift-Enter", run: insertBlankLine },
    { key: "Escape", run: simplifySelection },
  ];
}

/**
 * Re-detect the language of every open file (after a plugin language was added or removed) and
 * swap the highlighting of those that changed, or that use a plugin language.
 */
export function refreshEditorLanguages() {
  const changed = new Map<string, string>();
  const active = getState().active;
  if (view && active && states.has(active)) states.set(active, view.state);
  const isPlugin = (id: string) => contributedLanguages().some((l) => l.id === id);
  for (const [path, st] of states) {
    const tab = getState().tabs.find((t) => t.path === path);
    if (!tab || tab.kind !== "file") continue;
    const language = detectLanguage(path, st.doc.sliceString(0, 2000));
    if (language === tab.language && !isPlugin(language)) continue;
    states.set(path, st.update({ effects: langComp.reconfigure(languageExtension(language)) }).state);
    if (language !== tab.language) changed.set(path, language);
  }
  if (changed.size) setState((s) => ({ tabs: s.tabs.map((t) => (changed.has(t.path) ? { ...t, language: changed.get(t.path)! } : t)) }));
  if (view && active && states.has(active) && view.state !== states.get(active)) view.setState(states.get(active)!);
}

/** Re-apply settings-driven extensions to every open state. */
export function applySettings() {
  const s = getState().settings;
  setTTTags(s["tt.startTag"], s["tt.endTag"]);
  const ext = settingsExtensions();
  const effects = (Object.keys(comp) as (keyof typeof comp)[]).map((k) => comp[k].reconfigure(ext[k]));
  for (const [path, st] of states) states.set(path, st.update({ effects }).state);
  if (view) {
    const active = getState().active;
    if (active && states.has(active)) view.setState(states.get(active)!);
    else view.dispatch({ effects });
  }
}

function completionFor(language: string, path: string): CompletionSource[] {
  const extra = extraCompletions.filter((c) => c.language === language || c.language === "*").map((c) => c.source);
  if (language === "perl") return [perlCompletion, (ctx) => lspCompletion(ctx, path), ...extra];
  if (language === "tt" || language === "html") {
    const snips = snippetsFor("tt");
    const snippetSource: CompletionSource = (ctx) => {
      const w = ctx.matchBefore(/\w+/);
      if (!w && !ctx.explicit) return null;
      return { from: w ? w.from : ctx.pos, options: snips, validFor: /^\w*$/ };
    };
    return [snippetSource, ...extra];
  }
  return extra;
}

function buildExtensions(path: string, language: string): Extension[] {
  const ext = settingsExtensions();
  const sources = completionFor(language, path);
  const langExt = languageExtension(language);
  return [
    filePath.of(path),
    lineNumbers(),
    language === "perl" ? breakpointGutter(toggleBreakpointAt) : [],
    vcsGutter,
    foldGutter({ openText: "⌄", closedText: "›" }),
    lintGutter(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    codeFolding(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    rectangularSelection(),
    crosshairCursor(),
    activeLineWhenCollapsed,
    highlightSelectionMatches(),
    search({ top: true }),
    debugLineField,
    themeHighlighting,
    editorChrome,
    langComp.of(langExt),
    // Language-provided completions (HTML/CSS/JS) come from language data; add ours on top.
    sources.length
      ? autocompletion({ override: language === "perl" ? sources : undefined, activateOnTyping: true, maxRenderedOptions: 80 })
      : autocompletion(),
    ...(language !== "perl" ? sources.map((s) => EditorState.languageData.of(() => [{ autocomplete: s }])) : []),
    language === "perl" ? [perlHover, gotoDefinitionOnClick(navigateTo)] : [],
    lspExtensions(path, language),
    comp.tab.of(ext.tab),
    comp.wrap.of(ext.wrap),
    comp.whitespace.of(ext.whitespace),
    comp.brackets.of(ext.brackets),
    comp.font.of(ext.font),
    comp.keys.of(ext.keys),
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      ...lintKeymap,
      indentWithTab,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onDocChanged(path, u.state, u.transactions);
      if (u.selectionSet || u.docChanged) {
        const sel = u.state.selection.main;
        const line = u.state.doc.lineAt(sel.head);
        setState({ cursor: { line: line.number, col: sel.head - line.from + 1, selected: Math.abs(sel.to - sel.from) } });
      }
    }),
  ];
}

function onDocChanged(path: string, state: EditorState, trs: readonly Transaction[]) {
  states.set(path, state);
  const text = state.doc.toString();
  const dirty = text !== saved.get(path);
  const tab = getState().tabs.find((t) => t.path === path);
  if (tab && tab.dirty !== dirty) updateTab(path, { dirty });
  if (trs.some((t) => t.isUserEvent("input") || t.isUserEvent("delete") || t.isUserEvent("undo") || t.isUserEvent("redo") || t.isUserEvent("move"))) {
    scheduleCheck(path, 1200, true);
    lspDidChange(path, text);
    const s = getState().settings;
    if (s["files.autoSave"] === "afterDelay") scheduleAutoSave(path);
    refreshOutlineSoon();
  }
}

const autoSaveTimers = new Map<string, number>();
function scheduleAutoSave(path: string) {
  clearTimeout(autoSaveTimers.get(path));
  autoSaveTimers.set(path, window.setTimeout(() => saveFile(path, { auto: true }), 1500));
}

// ---------------------------------------------------------------------------- opening

export interface OpenOptions { line?: number; col?: number; focus?: boolean; select?: { from: number; to: number } }

export async function openFile(path: string, opts: OpenOptions = {}) {
  const st = getState();
  let tab = st.tabs.find((t) => samePath(t.path, path));
  if (!tab) {
    let content;
    try {
      content = await api.readFile(path);
    } catch (e) {
      notify("error", `Cannot open ${path}: ${e}`);
      return;
    }
    if (content.text.length > 20_000_000) {
      notify("warning", "File is too large to open in the editor.");
      return;
    }
    const language = detectLanguage(path, content.text);
    const state = EditorState.create({ doc: content.text, extensions: buildExtensions(path, language) });
    states.set(path, state);
    saved.set(path, content.text);
    tab = { path, name: basename(path), language, eol: content.eol, encoding: content.encoding, dirty: false, kind: "file" };
    // Insert after the active tab like JetBrains IDEs
    setState((s) => {
      const i = s.tabs.findIndex((t) => t.path === s.active);
      const tabs = [...s.tabs];
      tabs.splice(i >= 0 ? i + 1 : tabs.length, 0, tab!);
      return { tabs };
    });
    applyBreakpointsTo(path);
    lspDidOpen(path, language, content.text);
    pluginEvents.emit("didOpen", { path, language, text: content.text });
    if (language === "perl") scheduleCheck(path, 50, false);
    refreshGitLines(path);
  }
  activate(tab.path, opts);
}

export function activate(path: string, opts: OpenOptions = {}) {
  const prev = getState().active;
  if (view && prev && states.has(prev) && prev !== path) {
    states.set(prev, view.state);
    scrollPos.set(prev, view.scrollDOM.scrollTop);
    if (getState().settings["files.autoSave"] === "onFocusChange") saveFile(prev, { auto: true });
  }
  if (prev !== path) pushHistory(prev);
  setState({ active: path });
  if (prev !== path) pluginEvents.emit("activeFileChanged", { path });
  if (!view) return;
  const state = states.get(path);
  if (!state) return;
  if (view.state !== state) {
    view.setState(state);
    const top = scrollPos.get(path);
    if (top != null) requestAnimationFrame(() => view && (view.scrollDOM.scrollTop = top));
  }
  const debug = getState().debug;
  if (debug?.status === "stopped") {
    const f = debug.frames[debug.selectedFrame];
    view.dispatch({ effects: setDebugLineEffect.of(f && samePath(f.file, path) ? f.line : null) });
  }
  if (opts.line) gotoLine(opts.line, opts.col);
  else if (opts.select) {
    view.dispatch({ selection: { anchor: opts.select.from, head: opts.select.to }, scrollIntoView: true });
  }
  if (opts.focus !== false) view.focus();
  refreshOutlineSoon(0);
  viewListeners.forEach((f) => f());
}

export function gotoLine(line: number, col?: number) {
  if (!view) return;
  const doc = view.state.doc;
  const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
  const pos = Math.min(l.to, l.from + Math.max(0, (col ?? 1) - 1));
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
}

// ---------------------------------------------------------------------------- navigation history
const back: { path: string; pos: number }[] = [];
const forward: { path: string; pos: number }[] = [];
function pushHistory(path: string | null) {
  if (!path || !view) return;
  back.push({ path, pos: view.state.selection.main.head });
  if (back.length > 100) back.shift();
  forward.length = 0;
}
export async function navigateBack() {
  const e = back.pop();
  if (!e || !view) return;
  const cur = getState().active;
  if (cur) forward.push({ path: cur, pos: view.state.selection.main.head });
  await openFile(e.path);
  view.dispatch({ selection: { anchor: Math.min(e.pos, view.state.doc.length) }, scrollIntoView: true });
  back.pop(); // activate() pushed the location we just left
}
export async function navigateForward() {
  const e = forward.pop();
  if (!e || !view) return;
  await openFile(e.path);
  view.dispatch({ selection: { anchor: Math.min(e.pos, view.state.doc.length) }, scrollIntoView: true });
}

export function navigateTo(locs: Location[]) {
  if (!locs.length) {
    setState({ statusMessage: "Cannot find declaration to go to" });
    return;
  }
  if (locs.length === 1) {
    openFile(locs[0].file, { line: locs[0].line });
    return;
  }
  const root = getState().root;
  setState({
    dialog: {
      kind: "pick",
      data: {
        title: "Choose Declaration",
        items: locs.map((l) => ({ label: (l.package && l.package !== "main" ? l.package + "::" : "") + l.name, detail: `${relative(root, l.file)}:${l.line}`, run: () => openFile(l.file, { line: l.line }) })),
      },
    },
  });
}

export async function gotoDefinitionAtCursor() {
  if (!view) return;
  const locs = await resolveDefinition(view.state, view.state.selection.main.head);
  navigateTo(locs);
}

// ---------------------------------------------------------------------------- saving

export function getText(path: string): string | undefined {
  if (view && getState().active === path) return view.state.doc.toString();
  return states.get(path)?.doc.toString();
}

function replaceDoc(path: string, text: string) {
  const st = path === getState().active && view ? view.state : states.get(path);
  if (!st || st.doc.toString() === text) return;
  const tr = st.update({ changes: { from: 0, to: st.doc.length, insert: text }, userEvent: "format" });
  if (view && path === getState().active) view.dispatch(tr);
  else states.set(path, tr.state);
}

function cleanupText(text: string): string {
  const s = getState().settings;
  if (s["files.trimTrailingWhitespace"]) text = text.replace(/[ \t]+$/gm, "");
  if (s["files.insertFinalNewline"] && text.length && !text.endsWith("\n")) text += "\n";
  return text;
}

export async function saveFile(path: string | null = getState().active, opts: { auto?: boolean } = {}) {
  if (!path) return;
  const tab = getState().tabs.find((t) => t.path === path);
  if (!tab || tab.kind === "diff") return;
  let text = getText(path);
  if (text == null) return;
  if (opts.auto && !tab.dirty) return;
  const s = getState().settings;
  if (tab.language === "perl" && s["perl.tidyOnSave"] && !opts.auto) {
    try {
      text = await api.perlTidy(s["perl.path"], text, getState().root);
    } catch (e) {
      notify("warning", String(e));
    }
  }
  const cleaned = cleanupText(text);
  if (cleaned !== getText(path)) replaceDoc(path, cleaned);
  try {
    await api.writeFile(path, { text: cleaned, eol: tab.eol, encoding: tab.encoding });
  } catch (e) {
    notify("error", `Could not save ${tab.name}: ${e}`);
    return;
  }
  saved.set(path, cleaned);
  updateTab(path, { dirty: false });
  if (tab.language === "perl") {
    api.indexUpdateFile(path, cleaned).catch(() => {});
    invalidateModuleCache();
    if (s["perl.checkOnSave"]) scheduleCheck(path, 0, false);
  }
  lspDidSave(path, cleaned);
  refreshGitLines(path);
  pluginEvents.emit("didSave", { path, language: tab.language, text: cleaned });
  setState({ statusMessage: opts.auto ? "" : `Saved ${tab.name}` });
}

export async function saveAll() {
  for (const t of getState().tabs) if (t.dirty) await saveFile(t.path);
}

export async function closeTab(path: string, force = false) {
  const st = getState();
  const tab = st.tabs.find((t) => t.path === path);
  if (!tab) return;
  if (tab.dirty && !force) {
    const choice = await askConfirm("Unsaved changes", `${tab.name} has unsaved changes.`, [
      { label: "Cancel", value: "cancel" },
      { label: "Don't Save", value: "discard", danger: true },
      { label: "Save", value: "save", primary: true },
    ]);
    if (choice === "save") await saveFile(path);
    else if (choice !== "discard") return;
  }
  const idx = st.tabs.findIndex((t) => t.path === path);
  const tabs = st.tabs.filter((t) => t.path !== path);
  states.delete(path);
  saved.delete(path);
  scrollPos.delete(path);
  lspDidClose(path);
  let active = st.active;
  if (active === path) active = tabs[Math.min(idx, tabs.length - 1)]?.path ?? null;
  setState({ tabs, active: null });
  if (active) activate(active);
  else {
    setState({ outline: null });
    viewListeners.forEach((f) => f());
  }
}

export async function closeAll(except?: string) {
  for (const t of [...getState().tabs]) if (t.path !== except) await closeTab(t.path);
}

/** Called when the file watcher reports a change on disk. */
export async function reloadIfClean(path: string) {
  const tab = getState().tabs.find((t) => samePath(t.path, path));
  if (!tab || tab.kind === "diff") return;
  let content;
  try {
    content = await api.readFile(tab.path);
  } catch {
    return;
  }
  if (content.text === saved.get(tab.path)) return;
  if (tab.dirty) {
    notify("warning", `${tab.name} changed on disk but has unsaved changes here.`, [{ label: "Reload", run: () => { saved.set(tab.path, ""); updateTab(tab.path, { dirty: false }); replaceDoc(tab.path, content!.text); saved.set(tab.path, content!.text); } }]);
    return;
  }
  saved.set(tab.path, content.text);
  replaceDoc(tab.path, content.text);
  updateTab(tab.path, { dirty: false });
}

export function renamePath(from: string, to: string) {
  setState((s) => ({
    tabs: s.tabs.map((t) => {
      if (!samePath(t.path, from) && !t.path.startsWith(from + "/")) return t;
      const np = to + t.path.slice(from.length);
      for (const m of [states, saved, scrollPos] as Map<string, any>[]) if (m.has(t.path)) { m.set(np, m.get(t.path)); m.delete(t.path); }
      return { ...t, path: np, name: basename(np) };
    }),
    active: s.active && (samePath(s.active, from) || s.active.startsWith(from + "/")) ? to + s.active.slice(from.length) : s.active,
  }));
}

// ---------------------------------------------------------------------------- diff tabs
export async function openDiff(file: string) {
  const root = getState().root;
  if (!root) return;
  let head = "";
  try {
    head = await api.gitHeadContent(root, file);
  } catch {
    head = "";
  }
  const current = getText(file) ?? (await api.readFile(file)).text;
  const id = "diff:" + file;
  if (!getState().tabs.some((t) => t.path === id)) {
    setState((s) => ({ tabs: [...s.tabs, { path: id, name: basename(file) + " (diff)", language: detectLanguage(file, current), eol: "LF", encoding: "UTF-8", dirty: false, kind: "diff", title: file } as Tab] }));
  }
  diffSources.set(id, { original: head, modified: current, file });
  setState({ active: id });
}
export const diffSources = new Map<string, { original: string; modified: string; file: string }>();

// ---------------------------------------------------------------------------- formatting
export async function formatDocument() {
  const path = getState().active;
  const tab = getState().tabs.find((t) => t.path === path);
  if (!path || !tab || !view) return;
  if (tab.language !== "perl") {
    notify("info", `No formatter available for ${LANGUAGE_NAMES[tab.language as keyof typeof LANGUAGE_NAMES] ?? tab.language}.`);
    return;
  }
  try {
    const sel = view.state.selection.main;
    const text = view.state.doc.toString();
    const out = await api.perlTidy(getState().settings["perl.path"], text, getState().root);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: out }, selection: { anchor: Math.min(sel.head, out.length) }, userEvent: "format" });
    setState({ statusMessage: "Reformatted with perltidy" });
  } catch (e) {
    notify("error", String(e));
  }
}

export function openFind() {
  if (view) openSearchPanel(view);
}

// ---------------------------------------------------------------------------- diagnostics

export function scheduleCheck(path: string, delay: number, typing: boolean) {
  const tab = getState().tabs.find((t) => t.path === path);
  if (!tab || tab.language !== "perl") return;
  const s = getState().settings;
  if (typing && !s["perl.checkWhileTyping"]) return;
  clearTimeout(checkTimers.get(path));
  checkTimers.set(path, window.setTimeout(() => runCheck(path), delay));
}

export async function runCheck(path: string) {
  const text = getText(path);
  if (text == null) return;
  const st = getState();
  if (!st.perl) return;
  let diags: Diagnostic[];
  try {
    diags = await api.perlCheck({
      perl: st.settings["perl.path"],
      includes: effectiveIncludes(),
      file: path,
      text,
      critic: st.settings["perl.critic.enabled"],
      critic_severity: st.settings["perl.critic.severity"],
      project_root: st.root,
    });
  } catch (e) {
    console.warn("check failed", e);
    return;
  }
  // The buffer may have changed while perl ran; still apply (positions are line-based).
  const own = diags.filter((d) => samePath(d.file, path));
  const foreign = diags.filter((d) => !samePath(d.file, path));
  // Errors inside other files (e.g. a used module) are shown on line 1 of this file too.
  const shown = [...own, ...foreign.map((d) => ({ ...d, line: 1, message: `${basename(d.file)}:${d.line}: ${d.message}` }))];
  setFileDiagnostics(path, shown, "perl");
}

const diagSources = new Map<string, Map<string, Diagnostic[]>>();

/** Diagnostics are merged per source (perl, perlcritic, lsp, plugin:<id>). */
export function setFileDiagnostics(path: string, diags: Diagnostic[], source: string) {
  let bySource = diagSources.get(path);
  if (!bySource) diagSources.set(path, (bySource = new Map()));
  bySource.set(source, diags);
  const all = [...bySource.values()].flat();
  setState((s) => ({ diagnostics: { ...s.diagnostics, [path]: all } }));
  const st = path === getState().active && view ? view.state : states.get(path);
  if (!st) return;
  const cm: CmDiagnostic[] = all
    .filter((d) => d.line >= 1 && d.line <= st.doc.lines)
    .map((d) => {
      const line = st.doc.line(d.line);
      const indent = line.text.length - line.text.trimStart().length;
      const from = d.column > 0 ? Math.min(line.to, line.from + d.column - 1) : line.from + indent;
      const to = d.column > 0 ? Math.min(line.to, wordEnd(line.text, d.column - 1) + line.from) : line.to;
      const actions = /Can't locate .* in @INC/.test(d.message)
        ? [{ name: "Configure include paths…", apply: () => setState({ dialog: { kind: "settings", data: { section: "Perl" } } }) }]
        : undefined;
      return { from, to: Math.max(from, to), severity: d.severity === "info" ? "info" : d.severity, message: d.message, source: d.source, actions } as CmDiagnostic;
    });
  const tr = st.update(setDiagnostics(st, cm));
  if (view && path === getState().active) view.dispatch(tr);
  else states.set(path, tr.state);
}

function wordEnd(text: string, start: number) {
  const m = /^\w+/.exec(text.slice(start));
  return start + (m ? m[0].length : text.length - start);
}

export async function recheckAll() {
  for (const t of getState().tabs) if (t.language === "perl") await runCheck(t.path);
}

// ---------------------------------------------------------------------------- breakpoints

async function toggleBreakpointAt(view: EditorView, line: number, withCondition: boolean) {
  const path = view.state.facet(filePath);
  const current = getState().breakpoints[path] ?? [];
  let next = current.filter((b) => b.line !== line);
  if (next.length === current.length) {
    let condition: string | undefined;
    if (withCondition) {
      const c = await askInput("Conditional breakpoint", "", { message: `Break at line ${line} when this Perl expression is true:`, placeholder: "$count > 10" });
      if (c === null) return;
      condition = c || undefined;
    }
    next = [...current, { line, condition }];
  }
  setBreakpoints(path, next);
}

export function toggleBreakpointAtCursor() {
  if (!view) return;
  const path = getState().active;
  const tab = getState().tabs.find((t) => t.path === path);
  if (!tab || tab.language !== "perl") return;
  toggleBreakpointAt(view, view.state.doc.lineAt(view.state.selection.main.head).number, false);
}

export function setBreakpoints(path: string, bps: { line: number; condition?: string }[]) {
  setState((s) => ({ breakpoints: { ...s.breakpoints, [path]: bps } }));
  applyBreakpointsTo(path);
  pluginEvents.emit("breakpointsChanged", { path, breakpoints: bps });
}

function applyBreakpointsTo(path: string) {
  const bps = getState().breakpoints[path] ?? [];
  const st = path === getState().active && view ? view.state : states.get(path);
  if (!st) return;
  try {
    const tr = st.update({ effects: setBreakpointsEffect.of(bps) });
    if (view && path === getState().active) view.dispatch(tr);
    else states.set(path, tr.state);
  } catch {
    /* gutter not present for non-perl files */
  }
}

/** Breakpoint line numbers shift as the user edits; read them back from the editor. */
export function currentBreakpoints(): Record<string, { line: number; condition?: string }[]> {
  const out: Record<string, { line: number; condition?: string }[]> = { ...getState().breakpoints };
  for (const [path, bps] of Object.entries(out)) {
    const st = path === getState().active && view ? view.state : states.get(path);
    if (!st || !bps.length) continue;
    const tmp = { state: st } as EditorView;
    try {
      const lines = getBreakpoints(tmp);
      out[path] = lines.map((l) => ({ line: l.line, condition: bps.find((b) => b.line === l.line)?.condition ?? (l.condition ? bps.find((b) => b.condition)?.condition : undefined) }));
    } catch {
      /* ignore */
    }
  }
  return out;
}

export function showDebugLine(file: string | null, line: number | null) {
  for (const [path, st] of states) {
    const isTarget = file != null && samePath(path, file);
    const eff = setDebugLineEffect.of(isTarget ? line : null);
    if (view && path === getState().active) view.dispatch({ effects: eff });
    else states.set(path, st.update({ effects: eff }).state);
  }
}

// ---------------------------------------------------------------------------- git markers
export async function refreshGitLines(path: string) {
  const root = getState().root;
  if (!root || !getState().git) return;
  let changes: { line: number; count: number; kind: string }[];
  try {
    changes = await api.gitLineChanges(root, path);
  } catch {
    changes = [];
  }
  const st = path === getState().active && view ? view.state : states.get(path);
  if (!st) return;
  const tr = st.update({ effects: setChangesEffect.of(changes) });
  if (view && path === getState().active) view.dispatch(tr);
  else states.set(path, tr.state);
}

// ---------------------------------------------------------------------------- outline
let outlineTimer = 0;
export function refreshOutlineSoon(delay = 600) {
  clearTimeout(outlineTimer);
  outlineTimer = window.setTimeout(async () => {
    const path = getState().active;
    const tab = getState().tabs.find((t) => t.path === path);
    if (!path || !tab) return setState({ outline: null });
    const text = getText(path) ?? "";
    if (tab.language === "perl") {
      try {
        setState({ outline: await api.outline(text) });
      } catch {
        /* ignore */
      }
    } else if (tab.language === "tt" || tab.language === "html") {
      const symbols = [];
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const m = /\[%-?\s*(BLOCK|MACRO|WRAPPER|INCLUDE|PROCESS)\s+([\w.\/'"$]+)/.exec(lines[i]);
        if (m) symbols.push({ name: m[2].replace(/['"]/g, ""), kind: m[1].toLowerCase(), line: i + 1, package: "", detail: m[1] });
        const id = /<(\w+)[^>]*\bid="([^"]+)"/.exec(lines[i]);
        if (id) symbols.push({ name: `${id[1]}#${id[2]}`, kind: "element", line: i + 1, package: "", detail: null });
      }
      setState({ outline: { symbols, exports: [], export_ok: [], parents: [], uses: [], docs: {} } as any });
    } else if (tab.language === "javascript") {
      const symbols = [];
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const m = /^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*(\w+)|^\s*(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>)|^\s*class\s+(\w+)/.exec(lines[i]);
        if (m) symbols.push({ name: m[1] ?? m[2] ?? m[3], kind: m[3] ? "package" : "sub", line: i + 1, package: "", detail: null });
      }
      setState({ outline: { symbols, exports: [], export_ok: [], parents: [], uses: [], docs: {} } as any });
    } else if (tab.language === "css") {
      const symbols = [];
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const m = /^([^{}@/][^{]*?)\s*\{/.exec(lines[i]);
        if (m) symbols.push({ name: m[1].trim(), kind: "element", line: i + 1, package: "", detail: null });
      }
      setState({ outline: { symbols, exports: [], export_ok: [], parents: [], uses: [], docs: {} } as any });
    } else setState({ outline: null });
  }, delay);
}

export function insertText(text: string) {
  if (!view) return;
  view.dispatch(view.state.replaceSelection(text));
  view.focus();
}

export function editorSelectionText(): string {
  if (!view) return "";
  const s = view.state.selection.main;
  return view.state.sliceDoc(s.from, s.to);
}

/** Selection details for plugins (offsets are document character positions). */
export function editorSelection(): { text: string; from: number; to: number; line: number; col: number } | null {
  if (!view) return null;
  const s = view.state.selection.main;
  const line = view.state.doc.lineAt(s.head);
  return { text: view.state.sliceDoc(s.from, s.to), from: s.from, to: s.to, line: line.number, col: s.head - line.from + 1 };
}

export function replaceRange(from: number, to: number, text: string) {
  if (!view) return;
  const len = view.state.doc.length;
  const a = Math.max(0, Math.min(len, from));
  const b = Math.max(a, Math.min(len, to));
  view.dispatch({ changes: { from: a, to: b, insert: text }, userEvent: "input.plugin" });
}

/** The identifier under the cursor, including Perl package separators (Foo::Bar). */
export function wordAtCursor(): string | null {
  if (!view) return null;
  const pos = view.state.selection.main.head;
  const line = view.state.doc.lineAt(pos);
  const re = /[\w:]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line.text))) {
    const from = line.from + m.index;
    if (pos >= from && pos <= from + m[0].length) return m[0].replace(/^:+|:+$/g, "") || null;
  }
  return null;
}
