// A plugin panel: the plugin's HTML in a sandboxed, CSP-locked iframe, connected to the plugin's
// main code through the host (see host.ts attachPanel and sandbox/bootstrap.ts panelBridge).
import { useEffect, useRef, useState } from "react";
import { attachPanel, buildPanelDoc, detachPanel } from "./host";
import { useStore, type PluginMenuItem } from "../app/store";
import { runCommand } from "../app/commands";

export function PluginPanelFrame({ panelKey }: { panelKey: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [doc, setDoc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setDoc(null);
    setError(null);
    buildPanelDoc(panelKey).then(
      (d) => live && setDoc(d),
      (e) => live && setError(String(e?.message ?? e)),
    );
    return () => {
      live = false;
      detachPanel(panelKey);
    };
  }, [panelKey]);
  if (error) return <div className="panel-empty">This panel could not be loaded: {error}</div>;
  if (doc === null) return <div className="panel-empty">Loading…</div>;
  return (
    <iframe
      ref={ref}
      className="plugin-panel-frame"
      title={panelKey}
      sandbox="allow-scripts"
      srcDoc={doc}
      onLoad={() => ref.current && attachPanel(panelKey, ref.current)}
    />
  );
}

/** Plugin items for a context menu, filtered by their `when` clause. */
export function usePluginMenuItems(location: "editor/context" | "projectTree/context", ctx: { language?: string; isDir?: boolean } = {}) {
  const items = useStore((s) => s.pluginMenus);
  return items.filter((m) => {
    if (m.location !== location) return false;
    if (!m.when) return true;
    if (m.when === "file") return !ctx.isDir;
    if (m.when === "folder") return !!ctx.isDir;
    return m.when === ctx.language;
  });
}

export function PluginMenuEntries({ items, arg }: { items: PluginMenuItem[]; arg?: unknown }) {
  if (!items.length) return null;
  return (
    <>
      <hr />
      {items.map((m) => (
        <div key={m.plugin + m.command} onClick={() => runCommand(m.command, arg)}>{m.title}</div>
      ))}
    </>
  );
}
