import { usePluginMenuItems, PluginMenuEntries } from "../plugins/panels";
import { detectLanguage } from "../lang/index";
import type { JSX } from "react";
import { useCallback, useEffect, useState } from "react";
import { api, listen, type DirEntry } from "../ipc/api";
import { useStore, getState, notify } from "../app/store";
import { openFile, renamePath, closeTab } from "../editor/manager";
import { FileIcon, Icon } from "../ui/Icon";
import { basename, dirname, join, normalize } from "../app/paths";
import { newFile, newFolder } from "../app/builtinCommands";
import { askInput, askConfirm } from "../app/modal";
import { runCurrent, debugCurrent, runTests } from "../app/runner";
import { openPath } from "@tauri-apps/plugin-opener";

const cache = new Map<string, DirEntry[]>();

export function ProjectTree() {
  const root = useStore((s) => s.root);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [, force] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: DirEntry } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(async (dir: string) => {
    try {
      cache.set(dir, await api.readDir(dir));
    } catch {
      cache.set(dir, []);
    }
    force((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!root) return;
    cache.clear();
    setExpanded(new Set([root]));
    load(root);
  }, [root, load]);

  useEffect(() => {
    let un: (() => void) | undefined;
    listen<{ paths: string[] }>("fs-changed", (ev) => {
      const dirs = new Set(ev.paths.map((p) => dirname(normalize(p))));
      for (const d of dirs) if (cache.has(d)) load(d);
    }).then((u) => (un = u));
    return () => un?.();
  }, [load]);

  useEffect(() => {
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  const toggle = (dir: string) => {
    const next = new Set(expanded);
    if (next.has(dir)) next.delete(dir);
    else {
      next.add(dir);
      if (!cache.has(dir)) load(dir);
    }
    setExpanded(next);
  };

  if (!root) return null;
  const rootEntry: DirEntry = { name: basename(root), path: root, is_dir: true };

  const onAction = async (action: string, e: DirEntry) => {
    const dir = e.is_dir ? e.path : dirname(e.path);
    try {
      if (action === "newFile") await newFile(dir);
      if (action === "newFolder") await newFolder(dir);
      if (action === "rename") {
        const name = await askInput("Rename", e.name);
        if (name && name !== e.name) {
          const to = join(dirname(e.path), name);
          await api.rename(e.path, to);
          renamePath(e.path, to);
          load(dirname(e.path));
        }
      }
      if (action === "delete") {
        const ok = await askConfirm("Delete", `Delete ${e.is_dir ? "folder" : "file"} "${e.name}"? This cannot be undone.`, [{ label: "Cancel", value: "no" }, { label: "Delete", value: "yes", danger: true }]);
        if (ok === "yes") {
          for (const t of getState().tabs) if (t.path === e.path || t.path.startsWith(e.path + "/")) await closeTab(t.path, true);
          await api.remove(e.path);
          load(dirname(e.path));
        }
      }
      if (action === "copyPath") navigator.clipboard.writeText(e.path);
      if (action === "reveal") openPath(dir);
      if (action === "run") runCurrent(e.path);
      if (action === "debug") debugCurrent(e.path);
      if (action === "tests") runTests(e.is_dir ? [] : [e.path]);
      if (action === "refresh") load(dir);
    } catch (err) {
      notify("error", String(err));
    }
  };

  const render = (entry: DirEntry, depth: number): JSX.Element => {
    const isOpen = expanded.has(entry.path);
    const children = cache.get(entry.path) ?? [];
    return (
      <div key={entry.path}>
        <TreeRow entry={entry} depth={depth} open={isOpen} selected={selected === entry.path}
          onClick={() => {
            setSelected(entry.path);
            if (entry.is_dir) toggle(entry.path);
            else openFile(entry.path);
          }}
          onContext={(ev) => {
            ev.preventDefault();
            setSelected(entry.path);
            setMenu({ x: ev.clientX, y: ev.clientY, entry });
          }}
        />
        {entry.is_dir && isOpen && children.map((c) => render(c, depth + 1))}
      </div>
    );
  };

  const m = menu?.entry;
  const runnable = m && !m.is_dir && /\.(pl|cgi|psgi|plx)$/.test(m.name);
  const pluginItems = usePluginMenuItems("projectTree/context", { isDir: m?.is_dir, language: m && !m.is_dir ? detectLanguage(m.path, "") : undefined });
  return (
    <div className="tree" tabIndex={0}>
      {render(rootEntry, 0)}
      {menu && m && (
        <div className="context-menu" style={{ left: menu.x, top: menu.y }}>
          <div onClick={() => onAction("newFile", m)}>New File…</div>
          <div onClick={() => onAction("newFolder", m)}>New Folder…</div>
          <hr />
          {runnable && <div onClick={() => onAction("run", m)}>Run '{m.name}'</div>}
          {runnable && <div onClick={() => onAction("debug", m)}>Debug '{m.name}'</div>}
          {(m.name.endsWith(".t") || (m.is_dir && m.name === "t")) && <div onClick={() => onAction("tests", m)}>Run Tests</div>}
          {(runnable || m.name.endsWith(".t")) && <hr />}
          <div onClick={() => onAction("rename", m)}>Rename…</div>
          <div onClick={() => onAction("delete", m)}>Delete</div>
          <hr />
          <div onClick={() => onAction("copyPath", m)}>Copy Path</div>
          <div onClick={() => onAction("reveal", m)}>Reveal in File Manager</div>
          <div onClick={() => onAction("refresh", m)}>Reload from Disk</div>
          <PluginMenuEntries items={pluginItems} arg={{ path: m.path, isDir: m.is_dir }} />
        </div>
      )}
    </div>
  );
}

function TreeRow({ entry, depth, open, selected, onClick, onContext }: { entry: DirEntry; depth: number; open: boolean; selected: boolean; onClick: () => void; onContext: (e: React.MouseEvent) => void }) {
  const active = useStore((s) => s.active === entry.path);
  const gitCode = useStore((s) => s.git?.files.find((f) => f.path === entry.path || (entry.is_dir && f.path.startsWith(entry.path + "/")))?.code);
  const errors = useStore((s) => (s.diagnostics[entry.path] ?? []).some((d) => d.severity === "error"));
  const cls = gitCode ? (gitCode.includes("?") ? "git-untracked" : gitCode.includes("A") ? "git-added" : "git-modified") : "";
  return (
    <div className={`tree-row ${selected ? "selected" : ""} ${active ? "active" : ""} ${cls} ${errors ? "has-errors" : ""}`} style={{ paddingLeft: 6 + depth * 14 }} onClick={onClick} onContextMenu={onContext} title={entry.path}>
      <span className="twisty">{entry.is_dir ? <Icon name={open ? "chevronDown" : "chevronRight"} size={12} /> : null}</span>
      <FileIcon name={entry.name} dir={entry.is_dir} open={open} />
      <span className="tree-name">{entry.name}</span>
    </div>
  );
}
