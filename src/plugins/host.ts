// Plugin host (API v2). Loads plugins from <config>/plugins/<id>/:
//  - declarative contributions (themes, snippets, commands, menus, panels, settings,
//    languages) are applied directly and need no code;
//  - `main` runs in a sandbox (see sandbox/bootstrap.ts) and talks to the IDE only through
//    the message-based API implemented in bridge.ts.
import { api } from "../ipc/api";
import { registerCommand } from "../app/commands";
import { getState, setState, notify, type PluginInfo, type PluginStatus } from "../app/store";
import { askConfirm } from "../app/modal";
import { join } from "../app/paths";
import { SNIPPETS } from "../editor/snippets";
import { loadThemeFile, themeVariables } from "../themes/themes";
import { applyCurrentTheme, updateSetting } from "../app/project";
import { pluginEvents } from "./events";
import { API_VERSION, validateManifest, type PluginManifest } from "./api";
import { HostEndpoint } from "./rpc";
import { makeHandler, type Running } from "./bridge";
import { sandboxSrcdoc, panelSrcdoc, inlinePanelAssets, liveIsInert, type IpcReport } from "./sandbox/bootstrap";
import { registerContributedLanguage } from "../lang/contributed";
import { refreshEditorLanguages } from "../editor/manager";

interface Instance extends Running {
  status: PluginStatus;
  error?: string;
  mode?: "worker" | "frame";
  endpoint: HostEndpoint | null;
  frame: HTMLIFrameElement | null;
  watchdog: number | null;
  awaitingPong: boolean;
  logLines: string[];
  frameInfo?: Partial<IpcReport>;
}

const instances = new Map<string, Instance>();
const TRUST_KEY = "camelcode.trustedPlugins.v2";
const LOG_LIMIT = 500;

// ---------------------------------------------------------------------------- trust

function trustRecord(m: PluginManifest) {
  return `${m.version}|${[...(m.permissions ?? [])].sort().join(",")}|${(m.network?.hosts ?? []).join(",")}`;
}
function trusted(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(TRUST_KEY) ?? "{}");
  } catch {
    return {};
  }
}
function setTrusted(id: string, record: string | null) {
  const t = trusted();
  if (record === null) delete t[id];
  else t[id] = record;
  localStorage.setItem(TRUST_KEY, JSON.stringify(t));
}

const PERMISSION_TEXT: Record<string, string> = {
  exec: "run programs on your computer",
  fs: "read and write files in the open project",
  network: "connect to",
  terminal: "open terminals and run commands in them",
};

/** One permission prompt at a time. */
let promptQueue: Promise<unknown> = Promise.resolve();
function ensureTrusted(m: PluginManifest): Promise<boolean> {
  const next = promptQueue.then(() => askTrust(m));
  promptQueue = next.catch(() => {});
  return next;
}

/** Plugins without permissions are fully sandboxed and need no prompt. */
async function askTrust(m: PluginManifest): Promise<boolean> {
  const perms = m.permissions ?? [];
  if (!perms.length) return true;
  if (trusted()[m.id] === trustRecord(m)) return true;
  const list = perms.map((p) => (p === "network" ? `${PERMISSION_TEXT.network} ${(m.network?.hosts ?? []).join(", ")}` : PERMISSION_TEXT[p])).join("; ");
  const answer = await askConfirm("Allow plugin permissions?", `"${m.name}" ${m.version} asks to ${list}. Only allow plugins you trust.`, [
    { label: "Not now", value: "no" },
    { label: "Allow", value: "yes", primary: true },
  ]);
  if (answer !== "yes") return false;
  setTrusted(m.id, trustRecord(m));
  return true;
}

// ---------------------------------------------------------------------------- state

function publish() {
  const plugins: PluginInfo[] = [...instances.values()].map((i) => ({ manifest: i.manifest, status: i.status, error: i.error, mode: i.mode }));
  setState({ plugins });
}

function setStatus(inst: Instance, status: PluginStatus, error?: string) {
  inst.status = status;
  inst.error = error;
  publish();
}

export function pluginLog(id: string): string[] {
  return instances.get(id)?.logLines ?? [];
}

function newInstance(m: PluginManifest): Instance {
  const inst: Instance = {
    manifest: m,
    status: "starting",
    dispose: [],
    commands: new Map(),
    panelHandlers: new Map(),
    postToPanel: (panelId, msg) => postToPanel(`${m.id}.${panelId}`, msg),
    revealPanel: (panelId) => revealPanel(`${m.id}.${panelId}`),
    log: (level, text) => {
      inst.logLines.push(`${new Date().toLocaleTimeString()} ${level.toUpperCase()} ${text}`);
      if (inst.logLines.length > LOG_LIMIT) inst.logLines.splice(0, inst.logLines.length - LOG_LIMIT);
      if (level === "error") console.warn(`[plugin ${m.id}] ${text}`);
    },
    endpoint: null,
    frame: null,
    watchdog: null,
    awaitingPong: false,
    logLines: [],
  };
  return inst;
}

// ---------------------------------------------------------------------------- declarative contributions

async function applyDeclarative(inst: Instance) {
  const m = inst.manifest;
  const c = m.contributes ?? {};
  const own = (d: () => void) => inst.dispose.push(d);

  for (const file of c.themes ?? []) {
    try {
      const th = loadThemeFile({ ...JSON.parse(await api.pluginReadFile(m.id, file)), file: join(m.dir ?? "", file) });
      if (!th) throw new Error("not a valid theme");
      (th as any).plugin = m.id;
      setState((s) => ({ themes: [...s.themes.filter((t) => t.id !== th.id), th] }));
      own(() => setState((s) => ({ themes: s.themes.filter((t) => t.id !== th.id) })));
    } catch (e) {
      inst.log("error", `theme ${file}: ${e}`);
    }
  }
  if (c.themes?.length) applyCurrentTheme();

  for (const s of c.snippets ?? []) {
    const snip = { language: s.language, label: s.label, body: s.body, detail: s.detail ?? m.name };
    SNIPPETS.push(snip);
    own(() => {
      const i = SNIPPETS.indexOf(snip);
      if (i >= 0) SNIPPETS.splice(i, 1);
    });
  }

  for (const cmd of c.commands ?? []) {
    own(
      registerCommand({
        id: `${m.id}.${cmd.id}`,
        title: cmd.title,
        category: cmd.category ?? m.name,
        keys: cmd.keys,
        plugin: m.id,
        run: async (arg) => {
          const fn = inst.commands.get(cmd.id);
          if (!fn) {
            notify("warning", inst.status === "active" ? `${m.name} has not implemented "${cmd.title}"` : `${m.name} is not running (${inst.status})`);
            return;
          }
          try {
            return await fn(arg);
          } catch (e: any) {
            notify("error", `${cmd.title}: ${e.message ?? e}`);
          }
        },
      }),
    );
  }

  if (c.menus?.length) {
    const items = c.menus.map((mn) => {
      const command = mn.command.includes(".") && !c.commands?.some((x) => x.id === mn.command) ? mn.command : `${m.id}.${mn.command}`;
      const title = mn.title ?? c.commands?.find((x) => `${m.id}.${x.id}` === command)?.title ?? mn.command;
      return { plugin: m.id, location: mn.location, command, title, when: mn.when };
    });
    setState((s) => ({ pluginMenus: [...s.pluginMenus.filter((x) => x.plugin !== m.id), ...items] }));
    own(() => setState((s) => ({ pluginMenus: s.pluginMenus.filter((x) => x.plugin !== m.id) })));
  }

  if (c.panels?.length) {
    const panels = c.panels.map((p) => ({ key: `${m.id}.${p.id}`, plugin: m.id, id: p.id, title: p.title, location: p.location, html: p.html, icon: p.icon }));
    setState((s) => ({ pluginPanels: [...s.pluginPanels.filter((x) => x.plugin !== m.id), ...panels] }));
    own(() =>
      setState((s) => {
        const gone = (k: string | null) => !!k && k.startsWith(`plugin:${m.id}.`);
        return {
          pluginPanels: s.pluginPanels.filter((x) => x.plugin !== m.id),
          leftPanel: gone(s.leftPanel) ? "project" : s.leftPanel,
          bottomPanel: gone(s.bottomPanel) ? null : s.bottomPanel,
        };
      }),
    );
  }

  let langs = false;
  for (const l of c.languages ?? []) {
    try {
      const grammar = JSON.parse(await api.pluginReadFile(m.id, l.grammar));
      own(registerContributedLanguage(m.id, l, grammar));
      langs = true;
    } catch (e) {
      inst.log("error", `language ${l.id}: ${e}`);
      notify("error", `${m.name}: language "${l.name}" could not be loaded: ${e}`);
    }
  }
  if (langs) {
    refreshEditorLanguages();
    own(() => setTimeout(refreshEditorLanguages, 0));
  }
}

// ---------------------------------------------------------------------------- sandbox

let sandboxHost: HTMLElement | null = null;
function sandboxContainer() {
  if (!sandboxHost) {
    sandboxHost = document.createElement("div");
    sandboxHost.id = "plugin-sandboxes";
    sandboxHost.style.cssText = "position:fixed;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none";
    document.body.appendChild(sandboxHost);
  }
  return sandboxHost;
}

function block(inst: Instance, reason: string) {
  setState({ sandboxCheck: { ok: false, detail: reason } });
  stopSandbox(inst);
  setStatus(inst, "blocked", `Not started: ${reason}`);
  notify("error", `Plugin sandbox check failed, so ${inst.manifest.name} was not started: ${reason}`);
}

async function startCode(inst: Instance) {
  const m = inst.manifest;
  const source = await api.pluginReadFile(m.id, m.main!);
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("aria-hidden", "true");
  frame.title = `plugin ${m.id}`;
  frame.srcdoc = sandboxSrcdoc();
  inst.frame = frame;
  const { handle, methods } = makeHandler(inst);
  const ready = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("the plugin sandbox did not start (timed out)")), 10_000);
    frame.addEventListener("load", () => {
      const ch = new MessageChannel();
      inst.endpoint = new HostEndpoint(ch.port1, handle, (msg) => {
        switch (msg.t) {
          case "frame": {
            const info = (msg.info ?? {}) as Partial<IpcReport> & { ipcFetchBlocked?: boolean; parentBlocked?: boolean };
            inst.frameInfo = info;
            if (info.transports?.length) return block(inst, `the native IPC channel is reachable in the sandbox: ${info.transports.join(", ")}`);
            if (!info.ipcFetchBlocked) return block(inst, "requests to the IPC endpoint are not blocked inside the sandbox");
            if (!info.parentBlocked) return block(inst, "the sandbox can access the IDE window");
            if (info.removed?.length) inst.log("info", `removed objects the webview injected into the sandbox: ${info.removed.join(", ")}`);
            if (info.neutralised?.length) inst.log("info", `disabled objects the webview injected into the sandbox: ${info.neutralised.join(", ")}`);
            if (info.live?.length) {
              const inert = liveIsInert(info);
              inst.log(
                inert ? "info" : "warn",
                inert
                  ? `injected objects could not be stubbed but have no IPC channel left to use: ${info.live.join(", ")}`
                  : `could not disable injected objects: ${info.live.join(", ")} (plugin code must run in a worker)`,
              );
            }
            break;
          }
          case "ready": {
            const checks = msg.checks ?? {};
            if (checks.liveInFrame?.length) return block(inst, `workers are unavailable and these IPC objects could not be disabled: ${checks.liveInFrame.join(", ")}`);
            if (!checks.fetchBlocked) return block(inst, "network requests are not blocked inside the sandbox");
            if (checks.ipcInScope?.length) return block(inst, `IPC objects are present in the plugin worker: ${checks.ipcInScope.join(", ")}`);
            inst.mode = msg.mode === "worker" ? "worker" : "frame";
            const disabled = (inst.frameInfo?.neutralised?.length ?? 0) + (inst.frameInfo?.removed?.length ?? 0);
            const where = inst.mode === "worker" ? "Plugins run in isolated workers." : "Plugins run in isolated frames (workers unavailable in this webview).";
            const extra = disabled ? ` ${disabled} IPC object${disabled === 1 ? "" : "s"} injected by the webview ${disabled === 1 ? "was" : "were"} disabled.` : "";
            setState({ sandboxCheck: { ok: true, detail: where + extra } });
            inst.endpoint!.post({ t: "load", id: m.id, dir: m.dir ?? "", version: API_VERSION, source, methods });
            break;
          }
          case "activated":
            clearTimeout(timeout);
            resolve();
            break;
          case "activateError":
            clearTimeout(timeout);
            reject(new Error(String(msg.message ?? "activation failed")));
            break;
          case "log":
            inst.log(String(msg.level), String(msg.text));
            break;
          case "pong":
            inst.awaitingPong = false;
            if (inst.status === "unresponsive") setStatus(inst, "active");
            break;
        }
      });
      frame.contentWindow!.postMessage({ t: "init" }, "*", [ch.port2]);
    }, { once: true });
  });
  sandboxContainer().appendChild(frame);
  await ready;
  inst.watchdog = window.setInterval(() => {
    if (!inst.endpoint || inst.endpoint.closed) return;
    if (inst.awaitingPong && inst.status === "active") {
      setStatus(inst, "unresponsive", "The plugin has stopped responding.");
      notify("warning", `${m.name} is not responding.`, [
        { label: "Restart", run: () => restartPlugin(m.id) },
        { label: "Disable", run: () => setPluginEnabled(m.id, false) },
      ]);
    }
    inst.awaitingPong = true;
    inst.endpoint.post({ t: "ping", n: Date.now() });
  }, 10_000);
}

function stopSandbox(inst: Instance) {
  if (inst.watchdog) clearInterval(inst.watchdog);
  inst.watchdog = null;
  try {
    inst.endpoint?.post({ t: "unload" });
  } catch {
    /* ignore */
  }
  inst.endpoint?.close();
  inst.endpoint = null;
  inst.frame?.remove();
  inst.frame = null;
}

// ---------------------------------------------------------------------------- lifecycle

async function activate(m: PluginManifest): Promise<Instance> {
  const inst = newInstance(m);
  instances.set(m.id, inst);
  publish();
  if (getState().settings["plugins.disabled"].includes(m.id)) {
    setStatus(inst, "disabled");
    return inst;
  }
  const err = validateManifest(m);
  if (err) {
    setStatus(inst, "error", err);
    return inst;
  }
  await applyDeclarative(inst);
  if (!m.main) {
    setStatus(inst, "declarative");
    return inst;
  }
  if (!(await ensureTrusted(m))) {
    setStatus(inst, "untrusted", "Permissions not allowed yet. Enable the plugin again to be asked.");
    return inst;
  }
  try {
    await startCode(inst);
    if (inst.status === "starting") setStatus(inst, "active");
  } catch (e: any) {
    if (inst.status !== "blocked") {
      stopSandbox(inst);
      setStatus(inst, "error", String(e.message ?? e));
      inst.log("error", String(e.message ?? e));
      notify("error", `Plugin ${m.name} failed to start: ${e.message ?? e}`);
    }
  }
  return inst;
}

function deactivate(id: string) {
  const inst = instances.get(id);
  if (!inst) return;
  stopSandbox(inst);
  for (const d of inst.dispose.splice(0).reverse()) {
    try {
      d();
    } catch {
      /* ignore */
    }
  }
  inst.commands.clear();
  inst.panelHandlers.clear();
  instances.delete(id);
  for (const key of [...panelPorts.keys()]) if (key.startsWith(id + ".")) detachPanel(key);
}

let loading: Promise<void> | null = null;

export function loadPlugins(): Promise<void> {
  loading = (async () => {
    const manifests = (await api.pluginsList().catch(() => [])) as PluginManifest[];
    await Promise.all(manifests.map((m) => activate(m)));
    publish();
    const ok = [...instances.values()].filter((i) => i.status === "active" || i.status === "declarative").length;
    if (ok) setState({ statusMessage: `${ok} plugin(s) loaded` });
  })();
  return loading;
}

export async function reloadPlugins() {
  await loading;
  for (const id of [...instances.keys()]) deactivate(id);
  publish();
  await loadPlugins();
}

export async function restartPlugin(id: string) {
  const m = instances.get(id)?.manifest;
  deactivate(id);
  const fresh = ((await api.pluginsList().catch(() => [])) as PluginManifest[]).find((x) => x.id === id) ?? m;
  if (fresh) await activate(fresh);
  publish();
}

export async function setPluginEnabled(id: string, enabled: boolean) {
  const disabled = getState().settings["plugins.disabled"].filter((x) => x !== id);
  if (!enabled) disabled.push(id);
  else setTrusted(id, null); // re-enabling asks for permissions again
  await updateSetting("plugins.disabled", disabled);
  await restartPlugin(id);
}

export async function uninstallPlugin(id: string) {
  deactivate(id);
  setTrusted(id, null);
  await api.pluginUninstall(id);
  publish();
}

// ---------------------------------------------------------------------------- panels

const panelPorts = new Map<string, MessagePort>();
const panelQueues = new Map<string, unknown[]>();

function postToPanel(key: string, msg: unknown) {
  const port = panelPorts.get(key);
  if (port) port.postMessage({ t: "msg", data: msg });
  else {
    const q = panelQueues.get(key) ?? [];
    q.push(msg);
    if (q.length > 50) q.shift();
    panelQueues.set(key, q);
  }
}

function revealPanel(key: string) {
  const p = getState().pluginPanels.find((x) => x.key === key);
  if (!p) return;
  if (p.location === "side") setState({ leftPanel: `plugin:${key}` });
  else setState({ bottomPanel: `plugin:${key}` });
}

function currentThemeVars(): { vars: Record<string, string>; type: string } {
  const { themes, settings } = getState();
  const theme = themes.find((t) => t.id === settings["workbench.theme"]) ?? themes[0];
  const cs = getComputedStyle(document.documentElement);
  const vars = { ...themeVariables(theme) };
  for (const k of ["--ui-font", "--ui-font-size", "--editor-font"]) vars[k] = cs.getPropertyValue(k).trim();
  return { vars, type: theme.type };
}

/** The srcdoc for a panel: the plugin's HTML with local scripts/styles inlined. */
export async function buildPanelDoc(key: string): Promise<string> {
  const p = getState().pluginPanels.find((x) => x.key === key);
  if (!p) throw new Error("unknown panel");
  const html = await api.pluginReadFile(p.plugin, p.html);
  const inlined = await inlinePanelAssets(html, (f) => api.pluginReadFile(p.plugin, f));
  return panelSrcdoc(inlined, currentThemeVars().vars);
}

/** Called by the panel component once its iframe has loaded. */
export function attachPanel(key: string, frame: HTMLIFrameElement) {
  const p = getState().pluginPanels.find((x) => x.key === key);
  if (!p || !frame.contentWindow) return;
  detachPanel(key);
  const ch = new MessageChannel();
  const port = ch.port1;
  port.onmessage = (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    const inst = instances.get(p.plugin);
    if (msg.t === "ready") {
      if (msg.problems?.length) {
        inst?.log("error", `panel "${p.title}" was blocked: ${msg.problems.join("; ")}`);
        setState({ sandboxCheck: { ok: false, detail: `A plugin panel was blocked: ${msg.problems.join("; ")}` } });
        port.onmessage = null;
        port.close();
        return;
      }
      panelPorts.set(key, port);
      for (const q of panelQueues.get(key)?.splice(0) ?? []) port.postMessage({ t: "msg", data: q });
      dispatchToPlugin(p.plugin, p.id, { type: "camelcode.ready" });
    } else if (msg.t === "msg") {
      dispatchToPlugin(p.plugin, p.id, msg.data);
    } else if (msg.t === "command" && typeof msg.id === "string") {
      // Panels may only run their own plugin's commands.
      const fn = inst?.commands.get(msg.id.replace(`${p.plugin}.`, ""));
      if (fn) fn(msg.arg).catch((e) => inst?.log("error", `command ${msg.id}: ${e.message}`));
    }
  };
  const theme = currentThemeVars();
  frame.contentWindow.postMessage({ t: "init", vars: theme.vars, themeType: theme.type }, "*", [ch.port2]);
}

export function detachPanel(key: string) {
  const port = panelPorts.get(key);
  if (port) {
    port.onmessage = null;
    port.close();
  }
  panelPorts.delete(key);
}

function dispatchToPlugin(pluginId: string, panelId: string, msg: unknown) {
  const inst = instances.get(pluginId);
  for (const h of inst?.panelHandlers.get(panelId) ?? []) h(msg).catch((e) => inst?.log("error", `panel message handler: ${e.message}`));
}

pluginEvents.on("themeChanged", () => {
  if (!panelPorts.size) return;
  const theme = currentThemeVars();
  for (const port of panelPorts.values()) port.postMessage({ t: "theme", vars: theme.vars, themeType: theme.type });
});
