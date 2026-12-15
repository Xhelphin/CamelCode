// TODO Highlighter: an example of a v2 code plugin.
// Plugins are ES modules exporting `activate(api)`. Every API call is async because the plugin runs
// in a sandbox and talks to the IDE by messages. Types: src/plugins/api.ts. Guide: docs/plugins.md.

let pattern = /x^/;

async function loadTags(api) {
  const tags = (await api.settings.get("tags")) || ["TODO", "FIXME", "XXX"];
  const words = tags.map((t) => String(t).replace(/[^\w-]/g, "")).filter(Boolean);
  pattern = new RegExp(`(?:#|//|/\\*|<!--|\\[%#)\\s*(${words.join("|") || "TODO"})\\b:?\\s*(.*)$`);
}

function findTodos(text) {
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const m = pattern.exec(line);
    if (m) out.push({ line: i + 1, column: m.index + 1, tag: m[1], text: m[2].replace(/(\*\/|-->|%\])\s*$/, "").trim() });
  });
  return out;
}

export async function activate(api) {
  await loadTags(api);
  const status = await api.statusBar.add({ id: "count", text: "", tooltip: "TODOs in this file", command: "todo-highlighter.list" });
  const refresh = async (text) => {
    const n = text == null ? 0 : findTodos(text).length;
    await status.update(n ? `☑ ${n} TODO${n === 1 ? "" : "s"}` : "");
  };

  // Linter: runs on open and save for these languages ("*" = all).
  await api.diagnostics.registerProvider(["perl", "tt", "html", "javascript", "css", "mason"], async (file, text) => {
    if (file === (await api.editor.activeFile())) refresh(text);
    const severity = await api.settings.get("severity");
    return findTodos(text).map((t) => ({
      line: t.line,
      column: t.column,
      severity: t.tag === "FIXME" ? "warning" : severity,
      message: `${t.tag}: ${t.text || "(no description)"}`,
    }));
  });

  await api.events.on("activeFileChanged", async () => refresh(await api.editor.getText()));
  await api.settings.onDidChange((e) => e.key === "tags" && loadTags(api));

  // Declared in manifest.json, so it already has a title, a palette entry and menu items.
  await api.commands.register("list", async () => {
    const file = await api.editor.activeFile();
    if (!file) return api.notifications.show("No file open", "warning");
    const todos = findTodos((await api.editor.getText(file)) ?? "");
    if (!todos.length) return api.notifications.show("No TODOs here", "success");
    const pick = await api.window.showQuickPick(
      todos.map((t) => ({ label: `${t.tag}: ${t.text || "(no description)"}`, detail: `line ${t.line}`, value: t.line })),
      { title: "TODOs in this file" },
    );
    if (pick != null) await api.editor.open(file, pick);
  });

  // Project-tree context menu on a folder: the argument is { path, isDir }.
  // Uses workspace.findFiles plus the "fs" permission to read files that are not open.
  await api.commands.register("folder", async (arg) => {
    const root = await api.workspace.root();
    if (!root) return;
    const folder = (arg && arg.path) || root;
    const rel = folder === root ? "" : folder.slice(root.length + 1).replace(/\\/g, "/") + "/";
    const files = await api.workspace.findFiles(`${rel}**/*.{pl,pm,cgi,t,tt,tt2,html,js,css,mas,mc,mi}`, 2000);
    const found = [];
    for (const f of files) {
      for (const t of findTodos(await api.fs.readFile(f))) found.push({ file: f, ...t });
      if (found.length > 500) break;
    }
    if (!found.length) return api.notifications.show(`No TODOs in ${rel || "the project"}`, "success");
    const pick = await api.window.showQuickPick(
      found.map((t) => ({ label: `${t.tag}: ${t.text || "(no description)"}`, detail: `${t.file.slice(root.length + 1)}:${t.line}`, value: t })),
      { title: `${found.length} TODOs in ${rel || "project"}` },
    );
    if (pick) await api.editor.open(pick.file, pick.line);
  });

  // Return a function to clean up anything that isn't registered through the API.
  return () => status.remove();
}
