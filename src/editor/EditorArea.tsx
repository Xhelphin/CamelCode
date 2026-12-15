import { useEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { useStore, setState } from "../app/store";
import { attachView, activate, closeTab, diffSources, closeAll, getView, wordAtCursor, editorSelectionText } from "./manager";
import { usePluginMenuItems, PluginMenuEntries } from "../plugins/panels";
import { runCommand } from "../app/commands";
import { FileIcon, Icon } from "../ui/Icon";
import { languageExtension } from "../lang/index";
import { themeHighlighting, editorChrome } from "../themes/themes";
import { relative } from "../app/paths";
import { runCurrent, debugCurrent } from "../app/runner";

export function EditorArea() {
  const tabs = useStore((s) => s.tabs);
  const active = useStore((s) => s.active);
  const root = useStore((s) => s.root);
  const diagnostics = useStore((s) => s.diagnostics);
  const host = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const [editorMenu, setEditorMenu] = useState<{ x: number; y: number; word: string } | null>(null);

  useEffect(() => {
    const view = new EditorView({ parent: host.current! });
    attachView(view);
    return () => {
      attachView(null);
      view.destroy();
    };
  }, []);

  const activeTab = tabs.find((t) => t.path === active);
  const isDiff = activeTab?.kind === "diff";

  useEffect(() => {
    const close = () => {
      setMenu(null);
      setEditorMenu(null);
    };
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  return (
    <div className="editor-area">
      <div className="tab-bar" onWheel={(e) => (e.currentTarget.scrollLeft += e.deltaY)}>
        {tabs.map((t) => {
          const errs = (diagnostics[t.path] ?? []).filter((d) => d.severity === "error").length;
          return (
            <div
              key={t.path}
              className={"tab" + (t.path === active ? " active" : "") + (errs ? " has-errors" : "")}
              title={t.kind === "diff" ? t.title : t.path}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  closeTab(t.path);
                } else if (e.button === 0) activate(t.path);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, path: t.path });
              }}
            >
              <FileIcon name={t.name} />
              <span className="tab-name">{t.name}</span>
              {t.dirty && <span className="dirty-dot" />}
              <button
                className="tab-close"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.path);
                }}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          );
        })}
      </div>
      {activeTab && !isDiff && (
        <div className="breadcrumbs">
          {relative(root, activeTab.path)
            .split("/")
            .map((p, i, a) => (
              <span key={i}>
                {p}
                {i < a.length - 1 && <Icon name="chevronRight" size={10} />}
              </span>
            ))}
        </div>
      )}
      <div
        className="editor-host"
        ref={host}
        style={{ display: activeTab && !isDiff ? "block" : "none" }}
        onContextMenu={(e) => {
          e.preventDefault();
          const view = getView();
          if (view) {
            // Move the cursor to the click unless it lands inside the selection, like other editors.
            const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
            const sel = view.state.selection.main;
            if (pos != null && (pos < sel.from || pos > sel.to)) view.dispatch({ selection: { anchor: pos } });
          }
          setMenu(null);
          setEditorMenu({ x: e.clientX, y: e.clientY, word: wordAtCursor() ?? "" });
        }}
      />
      {editorMenu && activeTab && <EditorContextMenu x={editorMenu.x} y={editorMenu.y} word={editorMenu.word} path={activeTab.path} language={String(activeTab.language)} />}
      {isDiff && <DiffView id={activeTab!.path} language={String(activeTab!.language)} />}
      {!activeTab && <EmptyEditor />}
      {menu && (
        <div className="context-menu" style={{ left: menu.x, top: menu.y }}>
          <div onClick={() => closeTab(menu.path)}>Close</div>
          <div onClick={() => closeAll(menu.path)}>Close Others</div>
          <div onClick={() => closeAll()}>Close All</div>
          <hr />
          <div onClick={() => navigator.clipboard.writeText(menu.path)}>Copy Path</div>
          {/\.(pl|cgi|t|psgi)$/.test(menu.path) && (
            <>
              <hr />
              <div onClick={() => runCurrent(menu.path)}>Run '{menu.path.split("/").pop()}'</div>
              <div onClick={() => debugCurrent(menu.path)}>Debug '{menu.path.split("/").pop()}'</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function EditorContextMenu({ x, y, word, path, language }: { x: number; y: number; word: string; path: string; language: string }) {
  const items = usePluginMenuItems("editor/context", { language });
  const selection = editorSelectionText();
  const clip = async (cut: boolean) => {
    const view = getView();
    if (!view || !selection) return;
    await navigator.clipboard.writeText(selection);
    if (cut) view.dispatch(view.state.replaceSelection(""));
    view.focus();
  };
  const paste = async () => {
    const view = getView();
    const text = await navigator.clipboard.readText().catch(() => "");
    if (view && text) view.dispatch(view.state.replaceSelection(text));
    view?.focus();
  };
  return (
    <div className="context-menu" style={{ left: x, top: y }}>
      <div className={selection ? "" : "disabled"} onClick={() => clip(true)}>Cut</div>
      <div className={selection ? "" : "disabled"} onClick={() => clip(false)}>Copy</div>
      <div onClick={paste}>Paste</div>
      {language === "perl" && (
        <>
          <hr />
          <div onClick={() => runCommand("nav.gotoDefinition")}>Go to Declaration{word ? ` of '${word}'` : ""}</div>
        </>
      )}
      <hr />
      <div onClick={() => runCommand("code.reformat")}>Reformat Code</div>
      {/\.(pl|cgi|t|psgi)$/.test(path) && <div onClick={() => runCurrent(path)}>Run '{path.split(/[\\/]/).pop()}'</div>}
      <PluginMenuEntries items={items} arg={{ path, word, selection }} />
    </div>
  );
}

function DiffView({ id, language }: { id: string; language: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const src = diffSources.get(id);
    if (!src || !ref.current) return;
    const ext = [languageExtension(language), themeHighlighting, editorChrome, EditorState.readOnly.of(true), EditorView.editable.of(false)];
    const mv = new MergeView({
      a: { doc: src.original, extensions: ext },
      b: { doc: src.modified, extensions: ext },
      parent: ref.current,
      collapseUnchanged: { margin: 3, minSize: 6 },
    });
    return () => mv.destroy();
  }, [id, language]);
  return (
    <div className="diff-host">
      <div className="diff-header">
        <span>HEAD</span>
        <span>Working tree</span>
      </div>
      <div className="diff-body" ref={ref} />
    </div>
  );
}

function EmptyEditor() {
  const keymap = useStore((s) => s.settings["workbench.keymap"]);
  const jb = keymap === "jetbrains";
  const rows: [string, string][] = [
    ["Search Everywhere", jb ? "Double Shift" : "Double Shift"],
    ["Go to File", jb ? "Ctrl+Shift+N" : "Ctrl+P"],
    ["Find Action", jb ? "Ctrl+Shift+A" : "Ctrl+Shift+P"],
    ["Run current script", jb ? "Shift+F10" : "Ctrl+F5"],
    ["Debug", jb ? "Shift+F9" : "F5"],
    ["Terminal", jb ? "Alt+F12" : "Ctrl+`"],
  ];
  return (
    <div className="empty-editor">
      <div className="hint-table">
        {rows.map(([a, b]) => (
          <div key={a}>
            <span>{a}</span>
            <kbd>{b}</kbd>
          </div>
        ))}
      </div>
      <div className="muted small">Drop files here or open them from the Project tool window.</div>
      <button className="link" onClick={() => setState({ dialog: { kind: "gotoFile" } })}>
        Open a file…
      </button>
    </div>
  );
}
