<p align="center"><img src="assets/logo.svg" width="96" alt=""></p>

# CamelCode

A lightweight, Perl-only IDE for CGI development — in the spirit of the single-language JetBrains
IDEs (PyCharm, WebStorm), built with [Tauri](https://tauri.app) so it stays small and fast on
**Windows, macOS and Linux**.

## Features

**Projects & files**
- Open a folder as a project, or open individual files (**File → Open File…**) without one. With no folder open the workbench runs in single-file mode: running, debugging, syntax checks, completion and formatting work on the file, while project features (tree, git, tests, CGI server, Find in Files) wait until a folder is opened
- Pass paths on the command line: `camelcode script.pl` opens the file, `camelcode ~/my-project` opens the folder
- Recent projects and recent files on the Welcome screen

**Perl**
- Configurable interpreter (auto-detects system Perl, Strawberry/ActivePerl, Homebrew, perlbrew, plenv), per-project override
- Module discovery across `@INC` plus your project's `lib/`, `local/lib/perl5/`, `cgi-bin/` and any extra include paths — custom modules resolve, so they don't show false errors
- Syntax highlighting that understands heredocs, POD, `qw/q/qq/m/s/tr/y` with any delimiter, regex flags, `__END__`/`__DATA__`
- Completion for modules (`use …`), subs, methods (`$obj->`, `Pkg->`, `Pkg::`), imported functions, variables in scope, built-ins and snippets
- Go to declaration (Ctrl/Cmd+click), hover docs from POD, Structure view, Go to Symbol
- Syntax check (`perl -c`, honours `-T`) on save or while typing, optional Perl::Critic, perltidy formatting
- Optional [PerlNavigator](https://github.com/bscan/PerlNavigator) language server integration

**Running & debugging**
- Run configurations: script or **CGI mode** (method, query string, body, cookies, PATH_INFO, headers) with output / response-headers / **rendered HTML preview**
- Clickable `at FILE line N.` links in output
- Built-in **CGI dev server** (serves a docroot, executes `.cgi`/`.pl`, opens in your browser)
- **Step debugger**: breakpoints, step over/into/out, call stack, variables (lexicals, package, globals), watches and an evaluate console — no extra CPAN modules needed (PadWalker is used if present)
- Test runner for `.t` files with a TAP result tree
- Integrated terminal

**Templates & web**
- **Template Toolkit** (`.tt`, `.tt2`, `.tmpl`, and `.html` containing `[%`) with HTML, embedded `<script>` JS and `<style>` CSS highlighted together; TT directive completion and folding
- JavaScript, TypeScript, CSS, HTML, JSON, YAML, Markdown, SQL, shell

**IDE**
- Project tree with file operations and git status, tabs, breadcrumbs
- Search Everywhere (double Shift), Go to File, command palette, find/replace in file and project (regex)
- Git: gutter change markers, diff view, stage and commit, history
- **JetBrains** or **VS Code** keymap
- Dark and light themes, **custom themes** (including imported VS Code themes), and **sandboxed plugins** (languages, panels, commands, menus, settings)
- Preserves line endings and encodings (UTF-8 / Latin-1), session restore, recent projects

## Install / build

Pre-built bundles are produced by the GitHub Actions workflow (`.github/workflows/build.yml`)
for Windows (`.msi`/`.exe`), macOS (`.dmg`) and Linux (`.deb`/`.AppImage`/`.rpm`) whenever
changes are merged into `main` (or a `v*` tag is pushed). Pushes to development branches
(`claude/**`) build the Windows bundle only. Download the bundles from the run's **Artifacts**.
Releases are made from `v*` tags, and installed copies update themselves from them: see
[docs/releasing.md](docs/releasing.md).

To build yourself you need [Node.js](https://nodejs.org) 20+, [Rust](https://rustup.rs) (stable),
and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS
(on Linux: `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev`).

```bash
npm install
```

```bash
npm run tauri dev
```

```bash
npm run tauri build
```

You also need a Perl 5.14+ interpreter for running/checking code (on Windows,
[Strawberry Perl](https://strawberryperl.com) is recommended). `perltidy`, `perlcritic` and
`prove` are used when found next to it or on PATH.

### Developing the UI in a browser

`npm run dev` and open <http://localhost:1420>: outside Tauri the UI runs against an in-memory
mock backend (`src/ipc/mock.ts`) with a demo project, which is handy for UI work.

### Tests

```bash
npm test
```

```bash
cd src-tauri && cargo test
```

The Rust tests include integration tests against the system Perl (syntax checking, module
discovery, CGI runs, TAP parsing and a full debugger session).

## Keyboard shortcuts (defaults)

| Action | JetBrains keymap | VS Code keymap |
|---|---|---|
| Open Folder / Open File | Ctrl+Shift+O / Ctrl+Alt+O | Ctrl+O / Ctrl+Alt+O |
| Search Everywhere | Shift Shift | Shift Shift |
| Find Action / Command Palette | Ctrl+Shift+A | Ctrl+Shift+P, F1 |
| Go to File | Ctrl+Shift+N | Ctrl+P |
| Go to Symbol | Ctrl+Alt+Shift+N | Ctrl+T |
| Go to Declaration | Ctrl+B, F12, Ctrl+click | F12, Ctrl+click |
| Recent Files | Ctrl+E | Ctrl+E |
| Find in Files | Ctrl+Shift+F | Ctrl+Shift+F |
| Reformat (perltidy) | Ctrl+Alt+L | Shift+Alt+F |
| Run / Debug | Shift+F10 / Shift+F9 | Ctrl+F5 / F5 |
| Toggle breakpoint | Ctrl+F8 | F9 |
| Step over / into / out | F8 / F7 / Shift+F8 | F10 / F11 / Shift+F11 |
| Resume | F9 | F5 |
| Terminal | Alt+F12 | Ctrl+` |

(Cmd instead of Ctrl on macOS.)

## Configuration

Global settings are edited in **File → Settings**. Any setting with a *project* checkbox can be
overridden per project, stored in `.camelcode/settings.json`; run configurations live in
`.camelcode/run.json`. Commit those if you want to share them with your team.

## Customising

- **Themes:** drop a JSON theme into your themes folder — see [docs/themes.md](docs/themes.md) and
  [examples/themes](examples/themes).
- **Plugins:** manage them in **Settings → Plugins** (install from a .zip or folder, enable,
  disable, update, uninstall) or create one with **Tools → New Plugin…**. Plugins can add
  languages, commands, menu items, panels, settings, linters, themes and snippets; plugin code runs
  in an isolated sandbox with explicit permissions. See [docs/plugins.md](docs/plugins.md) and the
  examples in [examples/plugins](examples/plugins): HTML::Mason highlighting, a MetaCPAN lookup
  panel and a TODO highlighter.
- **How it works:** [docs/architecture.md](docs/architecture.md).

## Known limitations

- Perl analysis is heuristic (Perl can't be parsed statically); `perl -c` executes `BEGIN`
  blocks and `use` statements of the file being checked.
- The debugger does not yet support conditional breakpoints, watchpoints or attaching to
  already-running processes; forked children are not followed.
- On webviews that cannot run plugin code in a worker, a plugin stuck in a busy loop can slow the
  UI until it is disabled (the plugin manager shows which mode is in use).
- No split editor yet.
