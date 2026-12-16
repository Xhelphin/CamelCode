# Plugins

Plugins extend CamelCode with themes, snippets, **languages**, **commands and menu items**,
**panels**, **settings**, linters, completions and status-bar items. Many plugins need no code at
all: everything in `contributes` is declarative. Plugins that do have code run in an
**isolated sandbox** and can only reach your files, programs or the network through permissions
you approve.

This page describes plugin API **v2** (`"engines": { "camelcode": "^2.0.0" }`). API **2.1** adds
`api.terminal` and the `"terminal"` permission; plugins that use them should ask for `"^2.1.0"`.

- [Quick start](#quick-start)
- [Installing, updating and sharing](#installing-updating-and-sharing)
- [manifest.json](#manifestjson)
- [Contributions](#contributions): commands, menus, panels, settings, languages, themes, snippets
- [Code plugins and the sandbox](#code-plugins-and-the-sandbox)
- [API reference](#api-reference)
- [Permissions](#permissions)
- [Language grammars](#language-grammars)
- [Panels](#panels)
- [Upgrading from v1](#upgrading-from-v1)

Examples, ready to install, are in [`examples/plugins`](../examples/plugins):

| Example | Shows |
|---|---|
| [`mason`](../examples/plugins/mason) | A declarative **language** plugin: HTML::Mason highlighting over HTML, snippets. No code, no permissions. |
| [`metacpan`](../examples/plugins/metacpan) | A **side panel**, the **network** permission, an editor context-menu item, a keyboard shortcut and settings. |
| [Claude Code](https://github.com/Xhelphin/CamelCode-ClaudeCode-plugin) (separate repository) | The **terminal** permission: opens a Terminal tab running Claude Code. |
| [`todo-highlighter`](../examples/plugins/todo-highlighter) | A linter, status-bar item, quick pick, project-tree menu item, the **fs** permission, settings, a theme and a snippet. |

## Quick start

**Tools → New Plugin…** asks for a name, creates a working plugin (a command, a Tools menu item
and a side panel) in your plugins folder and opens its `main.js`. Edit it, then **Reload** in
**Settings → Plugins** (or run *Tools: Reload Plugins*).

Your plugins folder:

| OS      | Plugins folder                                              |
|---------|-------------------------------------------------------------|
| Windows | `%APPDATA%\dev.camelcode.ide\plugins\`                      |
| macOS   | `~/Library/Application Support/dev.camelcode.ide/plugins/`  |
| Linux   | `~/.config/dev.camelcode.ide/plugins/`                      |

Each plugin is one folder named after its id:

```
plugins/
  metacpan/
    manifest.json
    main.js        (only for plugins with code)
    panel.html     panel.js  panel.css
    README.md      (shown in the plugin manager)
```

## Installing, updating and sharing

**Settings → Plugins** is the plugin manager. It lists every plugin with its status, permissions
and contributions, and lets you enable or disable it, read its README and log, restart it,
reveal its folder, package it or uninstall it.

- **Install from file…** accepts a `.zip` (files at the top level or in one folder) or a folder
  containing `manifest.json`. Installing a plugin that is already installed updates it in place,
  and the manager tells you the old and new versions.
- **Tools → Package Plugin as .zip…** creates an archive you can share.
- Archives are checked before anything is written: entries that would land outside the plugin
  folder are rejected, and so are archives without a valid `manifest.json`.

## manifest.json

```json
{
  "id": "metacpan",
  "name": "MetaCPAN Lookup",
  "version": "1.0.0",
  "description": "Shows the CPAN module under the cursor in a side panel.",
  "author": "You",
  "homepage": "https://example.com",
  "main": "main.js",
  "engines": { "camelcode": "^2.0.0" },
  "permissions": ["network"],
  "network": { "hosts": ["fastapi.metacpan.org"] },
  "contributes": { "commands": [], "menus": [], "panels": [], "settings": [], "languages": [], "themes": [], "snippets": [] }
}
```

| Field | |
|---|---|
| `id` | Lower-case letters, digits, `.`, `_`, `-`. Must match the folder name. |
| `name`, `version` | Required. |
| `main` | Optional ES module with code (see below). Leave it out for declarative plugins. |
| `engines.camelcode` | Required with `main`: `"^2.0.0"`. |
| `permissions` | Any of `"fs"`, `"network"`, `"exec"`, `"terminal"`. See [Permissions](#permissions). |
| `network.hosts` | Required with `"network"`. Exact host names, or `*.example.com`. |

## Contributions

### commands

```json
"commands": [
  { "id": "lookup", "title": "Look up Module on MetaCPAN", "category": "MetaCPAN",
    "keys": { "jetbrains": "Mod-Alt-m", "vscode": "Mod-Alt-m" } }
]
```

Declared commands appear in the command palette, Search Everywhere and menus straight away, as
`<plugin id>.<command id>`. The plugin implements them with `api.commands.register("lookup", fn)`.
`keys` uses CodeMirror key names per keymap (`Mod` is Ctrl on Windows/Linux and Cmd on macOS).

### menus

```json
"menus": [
  { "location": "editor/context", "command": "lookup", "title": "Look up on MetaCPAN", "when": "perl" },
  { "location": "projectTree/context", "command": "folder", "when": "folder" },
  { "location": "tools", "command": "lookup" }
]
```

| `location` | Where | Argument passed to the command |
|---|---|---|
| `tools` | Tools menu | none |
| `editor/context` | Right-click in the editor | `{ path, word, selection }` |
| `projectTree/context` | Right-click in the project tree | `{ path, isDir }` |

`when` (optional): `"file"`, `"folder"`, or a language id such as `"perl"`, `"tt"` or `"mason"`.
`title` defaults to the command's title.

### panels

```json
"panels": [ { "id": "info", "title": "MetaCPAN", "location": "side", "html": "panel.html", "icon": "CP" } ]
```

`location` is `"side"` (a button on the left tool stripe) or `"bottom"` (a tab next to Run,
Problems, Terminal…). `icon` is one or two letters for the stripe button. See [Panels](#panels).

### settings

```json
"settings": [
  { "key": "followCursor", "title": "Follow the cursor", "type": "boolean", "default": false,
    "description": "Look up the module under the cursor when you switch files." },
  { "key": "severity", "title": "Severity", "type": "select", "default": "info",
    "options": [ { "value": "info", "label": "Information" }, { "value": "warning", "label": "Warning" } ] }
]
```

Types: `boolean`, `number`, `string`, `select` (with `options`) and `list` (one value per line).
Each plugin with settings gets its own page under **Settings → Plugins**. Values are stored in
the global settings as `plugin.<id>.<key>`; read them with `api.settings.get("followCursor")`.

### languages

```json
"languages": [
  { "id": "mason", "name": "Mason", "extensions": ["mas", "mc", "mi"], "filenames": ["autohandler", "dhandler"],
    "firstLine": "^#!.*mason", "base": "html", "grammar": "mason.grammar.json",
    "comment": { "line": "%#", "block": ["<%doc>", "</%doc>"] } }
]
```

Files are matched by name first, then by extension (the longest wins, so `html.ep` beats
`html`), then by `firstLine` (a regex tested against the first line). Plugin languages take
precedence over built-in ones for the files they claim, and open files switch highlighting as soon
as the plugin is enabled or disabled. See [Language grammars](#language-grammars).

### themes and snippets

```json
"themes": ["midnight-camel.json"],
"snippets": [ { "language": "perl", "label": "todo", "detail": "TODO comment", "body": "# TODO(${1:who}): ${2:what}" } ]
```

Themes use the format in [themes.md](themes.md). Snippets use `${1:placeholder}` fields.

## Code plugins and the sandbox

`main` is an ES module that exports `activate(api)`. It may return a cleanup function.

```js
export async function activate(api) {
  await api.commands.register("hello", async () => {
    const file = await api.editor.activeFile();
    await api.notifications.show(`Hello! You are editing ${file ?? "nothing"}`);
  });
}
```

Every plugin runs in its **own sandbox**: a hidden `<iframe sandbox="allow-scripts">` with an
opaque origin and a strict Content Security Policy, and inside it (where the webview allows) a Web
Worker so the plugin runs off the UI thread. From there a plugin:

- cannot touch the IDE's page, DOM, storage or cookies;
- cannot reach Tauri's IPC (CamelCode also removes any IPC objects the webview injects);
- cannot make network requests (`fetch`, XHR, WebSocket, EventSource, remote `import()` and
  `importScripts` are all refused by the CSP), and cannot `eval`;
- can only act through `api`, whose every method is checked by the IDE against the plugin's
  permissions.

Because of this, **every API call is asynchronous**: `await` them. Callbacks you pass (command
handlers, providers, event listeners) are called back across the sandbox boundary, so they may be
`async` too; a callback that has not answered within 30 seconds is treated as failed. Functions
the IDE returns to you (such as `update` on a status-bar item) are also async.

`console.log` / `warn` / `error` and uncaught errors go to the plugin's log, shown under
**Details** in the plugin manager.

When it first starts a plugin, CamelCode checks that the sandbox really is isolated in your
webview. Some webviews (WebView2 on Windows) copy the app's IPC helpers such as
`__TAURI_INTERNALS__` into child frames as properties that cannot be deleted; CamelCode then
replaces every function reachable from them with a stub and freezes them, and the plugin manager
reports them as disabled. Some helpers (wry's frozen `ipc`, for example) can't be stubbed either;
they are left in place only when they have nothing to talk to: the native message channels in the
frame are stubbed as well as removed, so even a reference a helper captured earlier is dead, and
the CSP refuses the IPC endpoint. A sandbox or panel is refused if a native message channel
(`chrome.webview`, `webkit.messageHandlers`) is still callable, if requests to the IPC endpoint
are not blocked, if the parent window is reachable, or if helpers could not be disabled while a
channel they could use survives. If the check fails, code plugins are
not started, and the plugin manager says why. Declarative plugins
are not affected. The manager also shows whether plugins run in a worker or, on webviews that
cannot apply the policy to workers, in the sandboxed frame itself; in that case a plugin stuck in
a busy loop can still slow the UI down.

The IDE pings each plugin every 10 seconds. A plugin that stops answering is marked
**Not responding** and you are offered **Restart** or **Disable**.

## API reference

The full TypeScript definition is in [`src/plugins/api.ts`](../src/plugins/api.ts) (`CamelCodeAPI`).

| Namespace | Methods |
|---|---|
| `api.version`, `api.plugin` | API version (`"2.0.0"`), and `{ id, dir }` of this plugin. |
| `commands` | `register(id, fn)`, `execute(id, arg?)`. `fn` receives the menu argument. |
| `statusBar` | `add({ id, text, tooltip?, command? })` → `{ update(text), remove() }`. |
| `editor` | `activeFile()`, `getText(path?)`, `getSelection()`, `replaceRange(from, to, text)`, `insertText(text)`, `wordAtCursor()`, `open(path, line?)`, `onDidOpen(fn)`, `onDidSave(fn)`. |
| `diagnostics` | `registerProvider(languages, (file, text) => [{ line, column, severity, message }])`. Runs on open and save; `"*"` means every language. |
| `completion` | `register(language, ({ text, pos, lineBefore }) => [{ label, detail?, type?, insert? }])`. |
| `snippets`, `themes` | `register(...)` at runtime, as alternatives to the manifest. |
| `workspace` | `root()`, `findFiles(glob, limit?)` (`**`, `*`, `?`, `{a,b}`, relative to the project). |
| `settings` | `get(key)` (a plugin setting, or an IDE setting such as `"perl.path"`), `onDidChange(fn)`. |
| `notifications` | `show(message, kind?)` with `info`, `warning`, `error` or `success`. |
| `window` | `showQuickPick(items, { title? })` → the picked item's `value` (or `null`), `showInput(prompt, { value?, title? })`, `openExternal(url)` (http/https links in the system browser). |
| `panels` | `postMessage(panelId, msg)`, `onMessage(panelId, fn)`, `reveal(panelId)`. |
| `fs` | `readFile`, `writeFile`, `list`, `exists`. Needs `"fs"`. |
| `net` | `fetch(url, { method?, headers?, body? })` → `{ status, headers, body }`. Needs `"network"`. |
| `exec` | `exec(program, args, { cwd? })` → `{ code, stdout, stderr }`. Needs `"exec"`. |
| `terminal` | `create({ title?, cwd?, shell?, env? })` → `{ id, sendText(text, addNewLine = true), show(), dispose() }`, `onDidClose(fn)`. Needs `"terminal"` (API 2.1). |
| `events` | `on(name, fn)` for `projectOpened`, `activeFileChanged`, `runStarted`, `runExited`, `settingsChanged`, `fsChanged`, `themeChanged`. |

Every `on…` / `onDid…` method resolves to an async unsubscribe function. Everything a plugin
registers is removed when it is disabled, reloaded or uninstalled.

## Permissions

Plugins without permissions (and all declarative plugins) start without asking. A plugin that
declares permissions starts only after you allow them; you are asked again when its version or
permissions change, or when you re-enable it.

| Permission | Allows | Limits |
|---|---|---|
| `fs` | `api.fs.*` | Only inside the open project and the plugin's own folder. Paths are resolved by the backend (`..` and symlinks cannot escape). Files up to 10 MB. |
| `network` | `api.net.fetch` | HTTPS only, only to `network.hosts`. Redirects are not followed; cookies are never sent. Responses up to 5 MB, 20 s timeout. Requests go through the system proxy (`HTTPS_PROXY`) and trust both the bundled root certificates and those installed on the computer; behind a proxy whose certificate isn't installed, the user can turn on **Settings → Network → Disable TLS certificate verification**. |
| `exec` | `api.exec` | Runs any program as you. Only allow it for plugins you trust completely. |
| `terminal` | `api.terminal` | Opens tabs in the Terminal panel and types into their shells, so like `exec` it can run any program as you. Only allow it for plugins you trust completely. |

### Terminals (API 2.1)

`api.terminal.create()` adds a tab to the Terminal panel with an interactive shell (the
**terminal.shell** setting, or the system shell) started in the project root, or in `cwd`.
The shell starts as soon as the tab exists; text sent with `sendText` before then is queued.
The tab is not brought to the front until you call `show()`.

```js
const term = await api.terminal.create({ title: "Claude Code" });
await term.sendText("claude");   // types "claude" and Enter
await term.show();
await api.terminal.onDidClose((id) => { if (id === term.id) console.log("closed"); });
```

`onDidClose` reports the plugin's own terminals, once each, when the user closes the tab or its
shell exits; after that `sendText` throws. A plugin's terminals are closed when it is disabled,
reloaded or uninstalled. Terminals need the desktop app: in the browser build `create` throws.

## Language grammars

A grammar is a JSON file describing a state machine in CodeMirror's
[simple mode](https://codemirror.net/5/demo/simplemode.html) format, with regexes written as
strings:

```json
{
  "states": {
    "start": [
      { "regex": "#.*", "token": "comment" },
      { "regex": "\"", "token": "string", "push": "string" },
      { "regex": "\\b(?:if|else|while)\\b", "token": "keyword" },
      { "regex": "[$@%]\\w+", "token": "variable" }
    ],
    "string": [
      { "regex": "\\\\.", "token": "escape" },
      { "regex": "\"", "token": "string", "pop": true },
      { "regex": "[^\"\\\\]+", "token": "string" }
    ]
  }
}
```

Rule fields: `regex`, `token` (a token name, or a list with one per regex group), `next` (switch
state), `push` / `pop` (state stack), `sol` (only at the start of a line), `indent` / `dedent`.

**Token names** are the theme's syntax keys, so plugin languages follow the active colour scheme:
`keyword`, `controlKeyword`, `definitionKeyword`, `operatorKeyword`, `string`, `specialString`,
`regexp`, `escape`, `number`, `atom`, `comment`, `docComment`, `variable`, `variableSpecial`,
`function`, `functionDefinition`, `builtin`, `constant`, `property`, `method`, `namespace`, `type`,
`tag`, `attribute`, `attributeValue`, `operator`, `punctuation`, `bracket`, `meta`, `label`,
`heading`, `link`, `invalid`, `templateDelimiter`, `templateKeyword`.

### Template languages (`"base": "html"`)

With `"base": "html"` the file is highlighted as HTML (with CSS and JavaScript inside it), and
`regions` mark the template parts that are highlighted with your grammar instead:

```json
"regions": [
  { "start": "<%perl>", "end": "</%perl>", "state": "perl", "delimiter": "templateKeyword" },
  { "start": "<%",      "end": "%>",       "state": "perl" },
  { "start": "^%",      "end": "$",        "state": "perl" }
]
```

`start` and `end` are regexes (`^` and `$` match at line boundaries; an `end` of `""` ends the
region right after its start, for tags such as `</%def>`). The text between them is tokenised
from `state`. Delimiters get the `delimiter` token (default `templateDelimiter`). When several
regions could start at the same place, the first in the list wins. The full Mason grammar is in
[`examples/plugins/mason/mason.grammar.json`](../examples/plugins/mason/mason.grammar.json).

Grammars are validated when the plugin loads: bad regexes, rules that match empty text, unknown
tokens and missing states are reported in the plugin manager.

## Panels

A panel is an HTML page from your plugin, shown in its own sandboxed frame. Local
`<script src>` and `<link rel="stylesheet">` files are inlined; nothing can be loaded from the
network (`img`, fonts and media may use `data:` URLs). The page is styled with the current theme:
every theme colour is a CSS variable (`--c-foreground`, `--c-panel-background`, `--c-accent`,
`--c-border`, `--s-keyword-color`, …; see [themes.md](themes.md)), updated live when the theme
changes.

The page gets one global, `camelcode`:

```js
camelcode.postMessage({ type: "lookup", name: "JSON::PP" }); // to the plugin's main code
camelcode.onMessage((msg) => render(msg));                   // from api.panels.postMessage
camelcode.executeCommand("open", "https://metacpan.org/");   // run one of this plugin's commands
```

In `main.js`:

```js
await api.panels.onMessage("info", async (msg) => {
  if (msg.type === "camelcode.ready") await api.panels.postMessage("info", { type: "hello" });
});
```

Panel pages go through the same check. Their scripts run only once it has passed, after the
page has loaded (like `defer` scripts), so do not wait for `DOMContentLoaded` in a panel script.

`{ type: "camelcode.ready" }` arrives each time the panel (re)loads, for example when it is
reopened; messages posted while the panel is closed are queued (the last 50).

## Upgrading from v1

v1 plugins (`"engines": { "camelcode": "^1.0.0" }`) ran with the IDE's privileges and had a
synchronous API. They are not started, and the manager shows *built for plugin API ^1.0.0*. To
upgrade:

1. Set `"engines": { "camelcode": "^2.0.0" }`.
2. `await` every API call (`api.editor.activeFile()`, `status.update(…)`, …) and make
   `activate` `async`.
3. `api.commands.register(id, title, fn)` is now `register(id, fn)`; declare the title (and keys,
   menus) in `contributes.commands`.
4. Declare `fs` or `network` instead of using `exec` for file and HTTP access where you can.

## Roadmap

- A plugin registry with signed packages and update checks.
- Language-server contributions (start an LSP for a contributed language).
- Debug adapters, test-framework adapters and run-configuration types from plugins.
