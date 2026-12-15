# Architecture

CamelCode is a [Tauri v2](https://tauri.app) application: a Rust backend that does everything
touching the OS (files, processes, Perl, git, sockets) and a React + CodeMirror 6 frontend running
in the platform web view (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux).

```
┌──────────────────────── Web view (src/) ─────────────────────────┐
│ App shell (app/)  ── zustand store ── command registry/keymaps   │
│ Editor (editor/): one EditorView, an EditorState per open file   │
│ Languages (lang/): Perl StreamLanguage, TT Lezer grammar + HTML  │
│ Panels (panels/), dialogs (dialogs/), themes/, plugins/          │
│ ipc/api.ts  ── typed invoke() / listen() wrappers ─┐             │
└────────────────────────────────────────────────────┼─────────────┘
                     Tauri commands & events        │
┌────────────────────── Rust (src-tauri/src) ────────┴─────────────┐
│ fs.rs        read/write (keeps EOL & encoding), tree, watcher    │
│ settings.rs  global + per-project JSON, themes/plugins folders   │
│ perl/        detect.rs · check.rs (perl -c, perlcritic) ·        │
│              tidy.rs · index.rs (module discovery, symbols)      │
│ run.rs       scripts & CGI emulation, streamed output            │
│ tests.rs     .t runner + TAP parser                              │
│ debug.rs     TCP bridge to resources/perl/Devel/CamelDB.pm       │
│ terminal.rs  PTY shell (portable-pty)                            │
│ search.rs    project find/replace (ignore + regex)               │
│ git.rs       git CLI wrapper                                     │
│ cgi_server.rs  local HTTP server running CGI scripts             │
│ lsp.rs       optional language server bridge (PerlNavigator)     │
└──────────────────────────────────────────────────────────────────┘
```

## Perl intelligence

* **Interpreter** — `perl/detect.rs` finds candidates (PATH, Strawberry/ActivePerl on Windows,
  Homebrew, `/usr/bin`, perlbrew, plenv) and queries version + `@INC`. The configured interpreter
  is used for run, check, tests, debugger, indexing and the CGI server.
* **Include paths** — `perl.includePaths` plus, when `perl.autoIncludeProjectLib` is on, the project's
  `lib/`, `local/lib/perl5/` and `cgi-bin/`. These become `-I` everywhere, so project modules
  resolve exactly as they do at runtime.
* **Index** — `perl/index.rs` walks every `@INC` directory (in parallel with rayon) for `.pm`
  files, and scans project and module sources with a lightweight scanner (packages, subs,
  `our` vars, constants, `use parent/base`, `@EXPORT/@EXPORT_OK`, POD summaries). It powers
  completion, hover, go-to-definition (walking `@ISA`), Structure, Go to Symbol and the
  "module not found" check. Project files are re-indexed as they change.
* **Diagnostics** — `perl -c` is run with the source on stdin (prefixed with `#line 1 "file"`),
  so unsaved buffers can be checked; taint mode from the shebang is honoured. Optional
  Perl::Critic. Note that `perl -c` executes `BEGIN` blocks and `use` statements — this is
  the same trade-off every Perl IDE makes; "check while typing" can be turned off.
* **LSP** — if enabled, `lsp.rs` spawns PerlNavigator (or any stdio LSP), and
  `editor/lsp.ts` adds its completion, hover, definition and diagnostics.

## Template Toolkit

`src/lang/tt/tt.grammar` is a Lezer grammar for TT directives. Text outside `[% … %]` is parsed as
HTML with `parseMixed`, and the HTML parser in turn nests JavaScript and CSS, so a `.tt` file gets
full highlighting for all four languages. Custom tag delimiters are configurable
(`tt.startTag`/`tt.endTag`). `.html` files are treated as TT when they contain `[%`.

## Running and CGI

`run.rs` builds `perl -I… [flags] script args`. In CGI mode it sets the CGI/1.1 environment
(`REQUEST_METHOD`, `QUERY_STRING`, `CONTENT_*`, `HTTP_COOKIE`, `PATH_INFO`, …) and pipes the
request body to STDIN; the frontend splits headers from body (`panels/cgi.ts`) and shows output,
a header table and a sandboxed HTML preview. `cgi_server.rs` serves a document root over HTTP,
executing `.cgi`/`.pl` files and serving the rest statically.

## Debugger

`resources/perl/Devel/CamelDB.pm` is a small debugger using Perl's `DB::DB`/`DB::sub` hooks and
only core modules (`IO::Socket::INET`, `JSON::PP`). The IDE listens on a random localhost port
and launches `perl -I<resources>/perl -d:CamelDB script`; the module connects back and speaks JSON
lines: `setBreakpoints`, `continue`, `next`, `stepIn`, `stepOut`, `pause`, `stack`, `variables`,
`evaluate`, `terminate`, with `stopped`/`exited` events. Lexicals are read with PadWalker when
installed, otherwise by evaluating names found in the enclosing source.

## Frontend structure

* `app/store.ts` — global state (zustand). `app/commands.ts` — command registry with JetBrains
  and VS Code keymap presets; menus, palette and shortcuts all go through it.
* `editor/manager.ts` — owns the single `EditorView`, swaps `EditorState`s per tab (keeping
  undo history and folding), and hosts compartments for language, theme, keymap and settings.
* `themes/themes.ts` — themes become CSS variables; one static `HighlightStyle` references the
  variables, so switching theme never rebuilds editor state.
* `plugins/` — the plugin system (see [plugins.md](plugins.md)): `host.ts` (lifecycle, trust,
  sandboxes, panels), `sandbox/` (the isolated frame/worker bootstrap and runtime, serialised into
  the sandbox), `rpc.ts` (the message protocol), `bridge.ts` (the API methods, with permission
  checks), `manage.ts` (install/new/package), `panels.tsx`. `lang/contributed.ts` turns plugin
  grammars into highlighting. The Rust side (`src-tauri/src/plugins.rs`) installs archives and
  serves the `fs` and `network` permissions with a path jail and a host allowlist.
* `ipc/mock.ts` — an in-browser fake backend used when the UI runs outside Tauri
  (`npm run dev` in a normal browser); handy for UI work and screenshot tests.

## Settings

Global settings live in `<config>/settings.json`; a project can override any key in
`<project>/.camelcode/settings.json` (the "project" checkbox in the Settings dialog). Run
configurations are in `.camelcode/run.json`, breakpoints and session state in
`.camelcode/workspace.json` — commit `settings.json`/`run.json` if you want to share them.
