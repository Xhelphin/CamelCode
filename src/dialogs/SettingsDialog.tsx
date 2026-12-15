import type { JSX } from "react";
import { useEffect, useState } from "react";
import { useStore, setState, notify } from "../app/store";
import { SETTINGS_SECTIONS, type SettingMeta, type SettingKey } from "../app/settings";
import { updateSetting, loadThemes, effectiveIncludes } from "../app/project";
import { api, type PerlInfo, isTauri } from "../ipc/api";
import { loadedPlugins } from "../plugins/host";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { basename, join } from "../app/paths";
import { runCommand } from "../app/commands";

export function SettingsDialog() {
  const dialog = useStore((s) => s.dialog);
  const [section, setSection] = useState<string>(dialog?.data?.section ?? "Perl");
  const sections = [...SETTINGS_SECTIONS.map((s) => s.title), "Plugins"];
  return (
    <div className="overlay" onMouseDown={() => setState({ dialog: null })}>
      <div className="settings-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="settings-nav">
          <div className="dialog-title">Settings</div>
          {sections.map((s) => (
            <div key={s} className={"nav-item" + (s === section ? " active" : "")} onClick={() => setSection(s)}>{s}</div>
          ))}
        </div>
        <div className="settings-body">
          {section === "Plugins" ? <PluginsSection /> : (
            <>
              <h2>{section}</h2>
              {section === "Perl" && <PerlStatus />}
              {SETTINGS_SECTIONS.find((s) => s.title === section)!.items.map((m) => <SettingRow key={m.key} meta={m} />)}
              {section === "Appearance & Keymap" && <ThemeTools />}
            </>
          )}
        </div>
        <button className="dialog-close" onClick={() => setState({ dialog: null })}>×</button>
      </div>
    </div>
  );
}

function SettingRow({ meta }: { meta: SettingMeta }) {
  const settings = useStore((s) => s.settings);
  const projectSettings = useStore((s) => s.projectSettings);
  const root = useStore((s) => s.root);
  const themes = useStore((s) => s.themes);
  const isProject = !!root && meta.project && meta.key in projectSettings;
  const scope = isProject ? "project" : "global";
  const value = settings[meta.key] as any;
  const set = (v: any) => updateSetting(meta.key as SettingKey, v, scope).catch((e) => notify("error", String(e)));
  const [text, setText] = useState(Array.isArray(value) ? value.join("\n") : String(value));
  useEffect(() => setText(Array.isArray(value) ? value.join("\n") : String(value)), [value]);

  let control: JSX.Element;
  switch (meta.type) {
    case "boolean":
      control = <input type="checkbox" checked={!!value} onChange={(e) => set(e.target.checked)} />;
      break;
    case "number":
      control = <input type="number" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => set(Number(text))} />;
      break;
    case "list":
      control = <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => set(text.split("\n").map((s) => s.trim()).filter(Boolean))} />;
      break;
    case "select":
      control = <select value={value} onChange={(e) => set(e.target.value)}>{meta.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
      break;
    case "theme":
      control = <select value={value} onChange={(e) => set(e.target.value)}>{themes.map((t) => <option key={t.id} value={t.id}>{t.name}{t.file ? " (user)" : (t as any).plugin ? " (plugin)" : ""}</option>)}</select>;
      break;
    case "perl":
      control = <PerlPicker value={value} onChange={set} />;
      break;
    default:
      control = <input type="text" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== value && set(text)} />;
  }
  return (
    <div className={"setting-row" + (meta.type === "boolean" ? " inline" : "")}>
      <div className="setting-label">
        <label>{meta.label}</label>
        {meta.description && <div className="muted small">{meta.description}</div>}
      </div>
      <div className="setting-control">{control}</div>
      {root && meta.project && (
        <label className="scope muted small" title="Store this value in .camelcode/settings.json for this project only">
          <input type="checkbox" checked={isProject} onChange={async (e) => {
            const ps = { ...useStore.getState().projectSettings } as any;
            if (e.target.checked) ps[meta.key] = value;
            else delete ps[meta.key];
            setState({ projectSettings: ps });
            await api.projectWrite(root, "settings", ps);
            await updateSetting(meta.key, (e.target.checked ? value : (useStore.getState().globalSettings as any)[meta.key] ?? value) as any, e.target.checked ? "project" : "global");
          }} /> project
        </label>
      )}
    </div>
  );
}

function PerlPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [found, setFound] = useState<PerlInfo[] | null>(null);
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <div className="perl-picker">
      <div className="row">
        <input type="text" value={text} placeholder="Auto-detect" onChange={(e) => setText(e.target.value)} onBlur={() => text !== value && onChange(text)} />
        <button onClick={async () => {
          if (!isTauri) return;
          const f = await openDialog({ title: "Select perl executable", multiple: false });
          if (typeof f === "string") onChange(f);
        }}>Browse…</button>
        <button onClick={async () => setFound(await api.perlDetect())}>Detect</button>
      </div>
      {found && (
        <div className="perl-list">
          {!found.length && <div className="warning-text">No Perl found. Install Strawberry Perl (Windows), or perl via your package manager / Homebrew / perlbrew.</div>}
          {found.map((p) => (
            <div key={p.path} className={"perl-item" + (p.path === value ? " active" : "")} onClick={() => onChange(p.path)}>
              <b>perl {p.version}</b> <span className="muted">{p.path}</span>
              <span className="tools muted small">{[p.perltidy && "perltidy", p.perlcritic && "perlcritic", p.prove && "prove"].filter(Boolean).join(" · ")}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PerlStatus() {
  const perl = useStore((s) => s.perl);
  const err = useStore((s) => s.perlError);
  const index = useStore((s) => s.index);
  const [showInc, setShowInc] = useState(false);
  return (
    <div className={"perl-status " + (perl ? "ok" : "bad")}>
      {perl ? (
        <>
          <div><b>perl {perl.version}</b> — {perl.path}</div>
          <div className="muted small">perltidy: {perl.perltidy ?? "not found"} · perlcritic: {perl.perlcritic ?? "not found"} · {index ? `${index.modules} modules indexed, ${index.project_files} project files` : "indexing…"}</div>
          <button className="link" onClick={() => setShowInc(!showInc)}>{showInc ? "Hide" : "Show"} @INC</button>
          {showInc && <pre className="inc-list">{[...effectiveIncludes().map((i) => i + "   (project)"), ...perl.inc.filter((i) => !effectiveIncludes().includes(i))].join("\n")}</pre>}
        </>
      ) : (
        <div>{err ?? "No Perl interpreter found."}</div>
      )}
    </div>
  );
}

function ThemeTools() {
  return (
    <div className="setting-row">
      <div className="setting-label">
        <label>Custom themes</label>
        <div className="muted small">Drop CamelCode theme JSON files (see docs/themes.md) or VS Code colour theme JSON files into your themes folder.</div>
      </div>
      <div className="setting-control row">
        <button onClick={() => runCommand("tools.themesFolder")}>Open themes folder</button>
        <button onClick={async () => {
          if (!isTauri) return;
          const f = await openDialog({ title: "Import theme", filters: [{ name: "Theme", extensions: ["json"] }] });
          if (typeof f !== "string") return;
          const content = await api.readFile(f);
          const paths = await api.appPaths();
          await api.writeFile(join(paths.themes, basename(f)), content);
          await loadThemes();
          notify("success", `Imported ${basename(f)}`);
        }}>Import…</button>
        <button onClick={() => loadThemes()}>Reload</button>
      </div>
    </div>
  );
}

function PluginsSection() {
  const disabled = useStore((s) => s.settings["plugins.disabled"]);
  const [, force] = useState(0);
  return (
    <>
      <h2>Plugins</h2>
      <p className="muted">Plugins live in your plugins folder, one directory per plugin with a <code>manifest.json</code>. See docs/plugins.md for the API.</p>
      <div className="row">
        <button onClick={async () => openPath((await api.appPaths()).plugins)}>Open plugins folder</button>
        <button onClick={async () => { await runCommand("tools.reloadPlugins"); force((n) => n + 1); }}>Reload plugins</button>
      </div>
      {!loadedPlugins.length && <div className="panel-empty">No plugins installed.</div>}
      {loadedPlugins.map((p) => (
        <div key={p.manifest.id} className="plugin-card">
          <div><b>{p.manifest.name}</b> <span className="muted">{p.manifest.version} · {p.manifest.id}</span> <span className={"badge " + p.status}>{p.status}</span></div>
          {p.manifest.description && <div className="muted small">{p.manifest.description}</div>}
          {p.error && <div className="warning-text">{p.error}</div>}
          <label className="small">
            <input type="checkbox" checked={!disabled.includes(p.manifest.id)} onChange={(e) => updateSetting("plugins.disabled", e.target.checked ? disabled.filter((d) => d !== p.manifest.id) : [...disabled, p.manifest.id]).then(() => runCommand("tools.reloadPlugins")).then(() => force((n) => n + 1))} /> Enabled
          </label>
        </div>
      ))}
    </>
  );
}
