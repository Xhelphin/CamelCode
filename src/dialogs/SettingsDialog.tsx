import type { JSX } from "react";
import { useEffect, useState } from "react";
import { useStore, setState, notify } from "../app/store";
import { SETTINGS_SECTIONS, type SettingMeta, type SettingKey } from "../app/settings";
import { updateSetting, loadThemes, effectiveIncludes } from "../app/project";
import { api, type PerlInfo, isTauri } from "../ipc/api";
import { reloadPlugins, restartPlugin, setPluginEnabled, pluginLog } from "../plugins/host";
import { installPlugin, newPlugin, packagePlugin, removePlugin } from "../plugins/manage";
import { settingKey, pluginSettingValue } from "../plugins/bridge";
import type { PluginManifest, ContributedSetting } from "../plugins/api";
import type { PluginInfo, PluginStatus } from "../app/store";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { basename, join } from "../app/paths";
import { runCommand } from "../app/commands";

export function SettingsDialog() {
  const dialog = useStore((s) => s.dialog);
  const [section, setSection] = useState<string>(dialog?.data?.section ?? "Perl");
  const plugins = useStore((s) => s.plugins);
  const pluginSections = plugins.filter((p) => p.manifest.contributes?.settings?.length && p.status !== "disabled");
  const sections = [...SETTINGS_SECTIONS.map((s) => s.title), "Plugins"];
  return (
    <div className="overlay" onMouseDown={() => setState({ dialog: null })}>
      <div className="settings-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="settings-nav">
          <div className="dialog-title">Settings</div>
          {sections.map((s) => (
            <div key={s} className={"nav-item" + (s === section ? " active" : "")} onClick={() => setSection(s)}>{s}</div>
          ))}
          {pluginSections.map((p) => (
            <div key={p.manifest.id} className={"nav-item sub" + ("plugin:" + p.manifest.id === section ? " active" : "")} onClick={() => setSection("plugin:" + p.manifest.id)}>{p.manifest.name}</div>
          ))}
        </div>
        <div className="settings-body">
          {section === "Plugins" ? <PluginsSection /> : section.startsWith("plugin:") ? <PluginSettingsSection id={section.slice(7)} /> : (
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

const STATUS_TEXT: Record<PluginStatus, string> = {
  starting: "Starting",
  active: "Running",
  declarative: "Active",
  disabled: "Disabled",
  error: "Error",
  untrusted: "Needs permission",
  blocked: "Blocked",
  unresponsive: "Not responding",
};

const PERMISSION_LABEL: Record<string, string> = { exec: "Run programs", fs: "Project files", network: "Network", terminal: "Terminal" };

function contributionSummary(m: PluginManifest): string[] {
  const c = m.contributes ?? {};
  const out: string[] = [];
  const n = (k: string, arr?: unknown[]) => arr?.length && out.push(`${arr.length} ${k}${arr.length === 1 ? "" : "s"}`);
  n("theme", c.themes);
  n("snippet", c.snippets);
  n("command", c.commands);
  n("panel", c.panels);
  n("setting", c.settings);
  if (c.languages?.length) out.push(c.languages.map((l) => l.name).join(", ") + " language");
  if (m.main) out.push("code");
  return out;
}

function PluginsSection() {
  const plugins = useStore((s) => s.plugins);
  const sandbox = useStore((s) => s.sandboxCheck);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = async () => {
    setBusy(true);
    try {
      await reloadPlugins();
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h2>Plugins</h2>
      <p className="muted">
        Plugins add themes, snippets, languages, commands, menus and panels. Plugin code runs in an isolated sandbox and can only reach your files, programs or the network
        when you allow it. See docs/plugins.md to write your own.
      </p>
      <div className="row wrap">
        <button className="primary" onClick={() => installPlugin()}>Install from file…</button>
        <button onClick={() => newPlugin()}>New plugin…</button>
        <button onClick={reload} disabled={busy}>{busy ? "Reloading…" : "Reload"}</button>
        <button onClick={async () => openPath((await api.appPaths()).plugins)}>Open plugins folder</button>
      </div>
      {sandbox && (
        <div className={"sandbox-status " + (sandbox.ok ? "ok" : "bad")}>
          <span className="toast-dot" /> {sandbox.ok ? "Sandbox check passed. " : "Sandbox check failed: "}
          <span className="muted">{sandbox.detail}</span>
        </div>
      )}
      {!plugins.length && <div className="panel-empty">No plugins installed. Install one from a .zip or folder, or create a new one.</div>}
      {plugins.map((p) => (
        <PluginCard key={p.manifest.id} info={p} expanded={open === p.manifest.id} onToggle={() => setOpen(open === p.manifest.id ? null : p.manifest.id)} />
      ))}
    </>
  );
}

function PluginCard({ info, expanded, onToggle }: { info: PluginInfo; expanded: boolean; onToggle: () => void }) {
  const m = info.manifest;
  const enabled = info.status !== "disabled";
  const [log, setLog] = useState<string[]>([]);
  useEffect(() => {
    if (!expanded) return;
    setLog([...pluginLog(m.id)]);
    const t = setInterval(() => setLog([...pluginLog(m.id)]), 1500);
    return () => clearInterval(t);
  }, [expanded, m.id]);
  const perms = m.permissions ?? [];
  return (
    <div className={"plugin-card status-" + info.status}>
      <div className="plugin-head">
        <div className="plugin-title">
          <b>{m.name}</b> <span className="muted">{m.version}{m.author ? ` · ${m.author}` : ""}</span>
          <span className={"plugin-status " + info.status} title={info.mode ? `Runs in a ${info.mode === "worker" ? "worker" : "sandboxed frame"}` : undefined}>{STATUS_TEXT[info.status]}</span>
        </div>
        <label className="switch" title={enabled ? "Disable" : "Enable"}>
          <input type="checkbox" checked={enabled} onChange={(e) => setPluginEnabled(m.id, e.target.checked)} />
          <span />
        </label>
      </div>
      {m.description && <div className="small">{m.description}</div>}
      <div className="plugin-meta small">
        {perms.map((p) => (
          <span key={p} className="chip warn" title={p === "network" ? (m.network?.hosts ?? []).join(", ") : undefined}>{PERMISSION_LABEL[p] ?? p}</span>
        ))}
        {!perms.length && m.main && <span className="chip">No permissions</span>}
        {contributionSummary(m).map((c) => <span key={c} className="chip">{c}</span>)}
      </div>
      {info.error && <div className="warning-text small">{info.error}</div>}
      <div className="row small">
        <button className="link" onClick={onToggle}>{expanded ? "Hide details" : "Details"}</button>
        {(info.status === "error" || info.status === "unresponsive" || info.status === "untrusted") && <button className="link" onClick={() => restartPlugin(m.id)}>Restart</button>}
        {m.dir && isTauri && <button className="link" onClick={() => openPath(m.dir!)}>Reveal folder</button>}
        {isTauri && <button className="link" onClick={() => packagePlugin(m.id)}>Package…</button>}
        <div className="spacer" />
        <button className="link danger" onClick={() => removePlugin(m.id)}>Uninstall</button>
      </div>
      {expanded && (
        <div className="plugin-details">
          <div className="muted small">
            id <code>{m.id}</code>{m.homepage ? <> · <a href={m.homepage} target="_blank" rel="noreferrer">{m.homepage}</a></> : null}
            {m.network?.hosts?.length ? <> · network: {m.network.hosts.join(", ")}</> : null}
          </div>
          {m.readme && <pre className="plugin-readme">{m.readme}</pre>}
          <div className="small"><b>Log</b></div>
          <pre className="plugin-log">{log.length ? log.join("\n") : "Nothing logged yet."}</pre>
        </div>
      )}
    </div>
  );
}

function PluginSettingsSection({ id }: { id: string }) {
  const info = useStore((s) => s.plugins.find((p) => p.manifest.id === id));
  useStore((s) => s.settings);
  if (!info) return null;
  const m = info.manifest;
  return (
    <>
      <h2>{m.name}</h2>
      {m.description && <p className="muted">{m.description}</p>}
      {(m.contributes?.settings ?? []).map((decl) => (
        <PluginSettingRow key={decl.key} manifest={m} decl={decl} />
      ))}
    </>
  );
}

function PluginSettingRow({ manifest, decl }: { manifest: PluginManifest; decl: ContributedSetting }) {
  const key = settingKey(manifest.id, decl.key);
  const value = pluginSettingValue(manifest, decl.key) as any;
  const asText = (v: any) => (Array.isArray(v) ? v.join("\n") : v == null ? "" : String(v));
  const [text, setText] = useState(asText(value));
  useEffect(() => setText(asText(value)), [value]);
  const set = (v: unknown) => updateSetting(key as SettingKey, v as never).catch((e) => notify("error", String(e)));
  let control: JSX.Element;
  switch (decl.type) {
    case "boolean":
      control = <input type="checkbox" checked={!!value} onChange={(e) => set(e.target.checked)} />;
      break;
    case "number":
      control = <input type="number" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => set(Number(text))} />;
      break;
    case "select":
      control = <select value={String(value)} onChange={(e) => set(e.target.value)}>{(decl.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
      break;
    case "list":
      control = <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => set(text.split("\n").map((x) => x.trim()).filter(Boolean))} />;
      break;
    default:
      control = <input type="text" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== value && set(text)} />;
  }
  return (
    <div className={"setting-row" + (decl.type === "boolean" ? " inline" : "")}>
      <div className="setting-label">
        <label>{decl.title}</label>
        {decl.description && <div className="muted small">{decl.description}</div>}
      </div>
      <div className="setting-control">{control}</div>
    </div>
  );
}
