// MetaCPAN Lookup: an example of a panel plugin with the "network" permission.
// main.js runs in the plugin sandbox; panel.html runs in its own sandboxed frame. They talk with
// api.panels.postMessage / onMessage (here) and camelcode.postMessage / onMessage (in the panel).

const API = "https://fastapi.metacpan.org/v1";
const MODULE_RE = /^[A-Za-z_]\w*(?:::\w+)*$/;
const cache = new Map();

async function getJSON(api, url) {
  const res = await api.net.fetch(url, { headers: { accept: "application/json" } });
  if (res.status === 404) return null;
  if (res.status !== 200) throw new Error(`MetaCPAN answered ${res.status}`);
  return JSON.parse(res.body);
}

async function lookup(api, name) {
  if (cache.has(name)) return cache.get(name);
  const mod = await getJSON(api, `${API}/module/${encodeURIComponent(name)}`);
  if (!mod) return { name, missing: true };
  const rel = mod.distribution ? await getJSON(api, `${API}/release/${encodeURIComponent(mod.distribution)}`) : null;
  const info = {
    name,
    abstract: mod.abstract || rel?.abstract || "",
    version: mod.version || rel?.version || "",
    distribution: mod.distribution,
    author: mod.author,
    date: (rel?.date || mod.date || "").slice(0, 10),
    deps: (rel?.dependency || [])
      .filter((d) => d.phase === "runtime" && d.relationship === "requires" && d.module !== "perl")
      .map((d) => ({ module: d.module, version: d.version })),
    url: `https://metacpan.org/pod/${name}`,
  };
  cache.set(name, info);
  return info;
}

export async function activate(api) {
  let current = null;
  let panelReady = false;

  const show = async (name) => {
    if (!name || !MODULE_RE.test(name)) return;
    current = name;
    await api.panels.postMessage("info", { type: "loading", name });
    try {
      const info = await lookup(api, name);
      const showDeps = await api.settings.get("showDependencies");
      if (current === name) await api.panels.postMessage("info", { type: "module", info: { ...info, deps: showDeps ? info.deps : [] } });
    } catch (e) {
      console.error(e);
      if (current === name) await api.panels.postMessage("info", { type: "error", name, message: String(e.message || e) });
    }
  };

  await api.commands.register("lookup", async (arg) => {
    const name = (arg && arg.word) || (await api.editor.wordAtCursor());
    if (!name || !MODULE_RE.test(name)) return api.notifications.show("Put the cursor on a module name such as JSON::PP.", "warning");
    await api.panels.reveal("info");
    await show(name);
  });

  await api.commands.register("open", async (url) => {
    if (typeof url === "string" && url.startsWith("https://metacpan.org/")) await api.window.openExternal(url);
  });

  await api.panels.onMessage("info", async (msg) => {
    if (msg.type === "camelcode.ready") {
      panelReady = true;
      if (current) await show(current);
      else await api.panels.postMessage("info", { type: "empty" });
    } else if (msg.type === "lookup") {
      await show(String(msg.name || "").trim());
    }
  });

  const follow = async () => {
    if (!panelReady || !(await api.settings.get("followCursor"))) return;
    const word = await api.editor.wordAtCursor();
    if (word && word.includes("::") && word !== current) await show(word);
  };
  await api.events.on("activeFileChanged", follow);
  await api.editor.onDidSave(follow);
  await api.settings.onDidChange((e) => {
    if (e.key === "showDependencies" && current) {
      cache.delete(current);
      show(current);
    }
  });
}
