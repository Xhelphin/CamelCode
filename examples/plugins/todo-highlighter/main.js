// Example CamelCode plugin. Plugins are plain ES modules that export `activate(api)`.
// The API is described in docs/plugins.md and typed in src/plugins/api.ts.

const PATTERN = /(?:#|\/\/|\/\*|<!--|\[%#)\s*(TODO|FIXME|XXX)\b:?\s*(.*)$/;

function findTodos(text) {
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const m = PATTERN.exec(line);
    if (m) out.push({ line: i + 1, column: m.index + 1, tag: m[1], text: m[2].replace(/(\*\/|-->|%\])\s*$/, "").trim() });
  });
  return out;
}

export function activate(api) {
  const status = api.statusBar.add({ id: "count", text: "", tooltip: "TODOs in this file", command: "todo-highlighter.list" });
  const refresh = (text) => {
    const n = text == null ? 0 : findTodos(text).length;
    status.update(n ? `☑ ${n} TODO${n === 1 ? "" : "s"}` : "");
  };

  // Linter: runs on open and save for these languages ("*" = all).
  api.diagnostics.registerProvider(["perl", "tt", "html", "javascript", "css"], (file, text) => {
    refresh(text);
    return findTodos(text).map((t) => ({
      line: t.line,
      column: t.column,
      severity: t.tag === "FIXME" ? "warning" : "info",
      message: `${t.tag}: ${t.text || "(no description)"}`,
    }));
  });

  // Commands appear in the command palette and Search Everywhere under the plugin's name.
  api.commands.register("list", "List TODOs in Current File", async () => {
    const file = api.editor.activeFile();
    if (!file) return api.notifications.show("No file open", "warning");
    const todos = findTodos(api.editor.getText(file) ?? "");
    if (!todos.length) return api.notifications.show("No TODOs here", "success");
    // Jump to the first one and summarise the rest.
    await api.editor.open(file, todos[0].line);
    api.notifications.show(todos.map((t) => `${t.line}: ${t.tag} ${t.text}`).join("\n"));
  });

  // "exec" permission: run an external program and use its output.
  api.commands.register("gitTodos", "Count TODOs in Project (git grep)", async () => {
    const res = await api.exec("git", ["grep", "-c", "-E", "TODO|FIXME|XXX"], { cwd: api.workspace.root() ?? undefined });
    const total = res.stdout.split("\n").filter(Boolean).reduce((n, l) => n + Number(l.split(":").pop() || 0), 0);
    api.notifications.show(`${total} TODO/FIXME/XXX markers in tracked files`);
  });

  // Return a function to clean up anything that isn't registered through the API.
  return () => status.remove();
}
