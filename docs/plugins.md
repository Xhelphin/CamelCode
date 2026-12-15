# Plugins

CamelCode has a small plugin system. Version 1 is deliberately modest: it is enough to add
commands, linters, completions, snippets, status-bar items and themes, and it is designed so that
it can grow (sandboxing, panels, new languages) without breaking v1 plugins.

> **Status:** the v1 loader and API described here are implemented. Everything under
> [Roadmap](#roadmap) is design only.

## Where plugins live

One directory per plugin inside your plugins folder:

| OS      | Plugins folder                                              |
|---------|-------------------------------------------------------------|
| Windows | `%APPDATA%\dev.camelcode.ide\plugins\`                      |
| macOS   | `~/Library/Application Support/dev.camelcode.ide/plugins/`  |
| Linux   | `~/.config/dev.camelcode.ide/plugins/`                      |

```
plugins/
  todo-highlighter/
    manifest.json
    main.js            (optional — only for plugins with code)
    midnight-camel.json
```

Open it from **Settings → Plugins → Open plugins folder**. After changes, use
**Reload plugins** (or the *Tools: Reload Plugins* command). Plugins can be disabled from the same
page; disabled ids are stored in the `plugins.disabled` setting.

A complete working example is in [`examples/plugins/todo-highlighter`](../examples/plugins/todo-highlighter):
copy that folder into your plugins folder to try it.

## manifest.json

```jsonc
{
  "id": "todo-highlighter",           // required: lowercase letters, digits, '.', '_' or '-'
  "name": "TODO Highlighter",          // required
  "version": "1.0.0",                  // required; changing it re-asks for trust
  "description": "…",
  "main": "main.js",                   // optional ES module exporting activate(api)
  "engines": { "camelcode": "^1.0.0" },// API version the plugin was written for
  "permissions": ["exec"],             // "exec" | "fs" | "network" (see below)
  "contributes": {                     // declarative: works without any code
    "themes": ["midnight-camel.json"], // theme files, see themes.md
    "snippets": [
      { "language": "perl", "label": "todo", "detail": "TODO comment", "body": "# TODO(${1:who}): ${2:what}" }
    ]
  }
}
```

Plugins that only use `contributes` are **declarative**: no code runs, so they are loaded without
asking. Snippet bodies use CodeMirror snippet syntax (`${1:placeholder}`, `${}` for the final cursor).
Snippet `language` is one of `perl`, `tt`, `html`, `javascript`, `typescript`, `css`, `json`, `yaml`, `markdown`, `shell`, `sql`, `text`.

## Code plugins

If `main` is set, CamelCode asks the user **once per plugin version** whether to trust it, then
imports the module and calls `activate(api)`:

```js
export function activate(api) {
  api.commands.register("hello", "Say Hello", () => api.notifications.show("Hello from a plugin"));
  return () => { /* optional cleanup when the plugin is disabled or reloaded */ };
}
export function deactivate() { /* also optional */ }
```

`main` must be a single, self-contained ES module (bundle dependencies with esbuild/rollup if you
need them; bare `import "x"` specifiers do not resolve).

### API reference (v1)

The full TypeScript definition is [`src/plugins/api.ts`](../src/plugins/api.ts).

| Area | Members |
|------|---------|
| `api.version`, `api.plugin` | API version (`"1.0.0"`), the plugin's `{ id, dir }` |
| `commands` | `register(id, title, run, keys?)` — id is prefixed with the plugin id (`todo-highlighter.list`) and shows up in the command palette / Search Everywhere. `keys` is `{ jetbrains?, vscode? }` e.g. `"Ctrl+Alt+T"`. `execute(id, arg?)` runs any command, including built-ins such as `file.save`, `run.run`, `code.reformat`. |
| `editor` | `activeFile()`, `getText(path?)`, `selection()`, `insertText(text)`, `open(path, line?)`, `onDidOpen(fn)`, `onDidSave(fn)` (events get `{ path, language, text }`) |
| `diagnostics` | `registerProvider(languages, (file, text) => Diagnostic[])` — called on open and save; results appear inline and in the Problems panel. Diagnostic = `{ line, column, severity: "error"\|"warning"\|"info", message }` (1-based line/column; column 0 = whole line). |
| `completion` | `register(language, ({ text, pos, lineBefore }) => items)` — items `{ label, detail?, type?, insert? }`; merged with built-in completion. |
| `snippets` | `register(language, label, body, detail?)` |
| `themes` | `register(themeJson)` — same format as theme files |
| `statusBar` | `add({ id, text, tooltip?, command? })` → `{ update(text), remove() }` |
| `workspace` | `root()`, `settings()` (read-only snapshot of effective settings) |
| `notifications` | `show(message, kind?)` with kind `info` \| `warning` \| `error` \| `success` |
| `exec` | `exec(program, args, { cwd? })` → `{ code, stdout, stderr }`. **Requires the `exec` permission.** |
| `events` | `on("projectOpened" \| "runStarted" \| "runExited" \| "settingsChanged" \| "fsChanged", fn)` |

Every `register*`/`on*` call is cleaned up automatically when the plugin is reloaded or disabled.

### Permissions and trust

Plugins in v1 run **in the IDE's own web view**, with the same privileges as CamelCode itself. That
keeps the API simple and fast, but it means a malicious plugin could misbehave. Mitigations:

* Code never runs without the user explicitly trusting the plugin (re-asked when `version` changes).
* `permissions` are shown in the trust prompt, and `api.exec` refuses to run without `"exec"`.
* `fs` and `network` are reserved for the v2 sandbox (below) where they will actually be enforced;
  declare them now if your plugin needs them, so it keeps working later.

Only install plugins you trust — the same rule as for editor extensions in any IDE.

## Roadmap

The v1 API is shaped so that every call is asynchronous-friendly and serialisable, which is what
the next steps need.

1. **Sandboxed plugins (v2).** Run each code plugin in a dedicated Web Worker (or a sandboxed
   `<iframe>` for plugins that need DOM for UI), talking to the host over `postMessage`. The `api`
   object becomes a thin RPC proxy with the same shape, so v1 plugins keep working. Permissions
   become real capabilities: `fs` grants file access scoped to the project, `network` grants
   `fetch` to hosts listed in the manifest, `exec` keeps the trust prompt.
2. **Language contributions.** `contributes.languages` with file extensions, a CodeMirror
   `StreamLanguage` definition or a Lezer grammar (as a pre-built JS module), comment tokens and
   brackets — allowing e.g. Mason, HTML::Template or Mojolicious EP templates as plugins.
3. **UI contributions.** Tool-window panels and settings pages rendered from plugin-provided HTML
   in a sandboxed iframe; menu contributions; context-menu actions on the project tree.
4. **Language-server contributions.** `contributes.languageServers` so a plugin can wire any LSP
   (the built-in PerlNavigator support already uses the generic `lsp.rs` bridge).
5. **Distribution.** A `camelcode-plugin` CLI to scaffold/package (`.ccplugin` zip with manifest
   + checksum), an "Install from file…" button, and later an optional registry index (a JSON file
   in a Git repo) browsable from Settings, with signatures for verified publishers.
6. **Keymaps and run-configuration types** as declarative contributions.

Feedback on the API shape is welcome before it is frozen as 1.x.
