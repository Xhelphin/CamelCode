# Colour themes

CamelCode ships with **Camel Dark** and **Camel Light**. You can add your own themes by dropping
JSON files into your themes folder:

| OS      | Themes folder                                                   |
|---------|-----------------------------------------------------------------|
| Windows | `%APPDATA%\dev.camelcode.ide\themes\`                           |
| macOS   | `~/Library/Application Support/dev.camelcode.ide/themes/`       |
| Linux   | `~/.config/dev.camelcode.ide/themes/`                           |

The quickest way there is **Settings → Appearance & Keymap → Open themes folder** (or the
*Tools: Open Themes Folder* command). After adding or editing a file, press **Reload** (or run
*Tools: Reload Themes*); the theme appears in the theme picker.

Two formats are accepted:

1. **CamelCode themes** (described below).
2. **VS Code colour themes** — the `.json` file inside a VS Code theme extension
   (`themes/*.json`, with `colors` and `tokenColors`). CamelCode maps the common `colors` keys and
   TextMate scopes to its own keys. The result is usually close, but you may want to convert it to
   a CamelCode theme and tweak it. (`.tmTheme` / plist themes are not supported.)

## CamelCode theme format

```jsonc
{
  "id": "solarized-night",        // unique, lowercase; used to remember your choice
  "name": "Solarized Night",      // shown in the picker
  "type": "dark",                 // "dark" | "light" — missing ui keys come from the built-in theme of this type
  "ui": {
    "editor.background": "#002b36",
    "accent": "#b58900"
    // ... any of the keys below
  },
  "syntax": {
    "keyword": { "color": "#859900" },
    "comment": { "color": "#586e75", "fontStyle": "italic" },
    "string":  "#2aa198"          // a plain string is shorthand for { "color": ... }
  }
}
```

A complete example lives in [`examples/themes/solarized-night.json`](../examples/themes/solarized-night.json);
the built-in themes are in `src/themes/camel-dark.json` and `camel-light.json`.

### `ui` keys

Every key is optional. Colours may be any CSS colour (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` …).

| Key | Used for |
|-----|----------|
| `background`, `foreground`, `foregroundMuted`, `border` | General window colours |
| `accent`, `accentForeground` | Highlights, focused inputs, active stripe buttons |
| `toolbar.background`, `sidebar.background`, `panel.background` | Title bar, tool windows, bottom panel |
| `tab.activeBackground`, `tab.inactiveBackground`, `tab.activeBorder` | Editor tabs |
| `statusBar.background`, `statusBar.foreground` | Status bar |
| `list.hover`, `list.active` | Trees and lists |
| `input.background`, `input.border` | Text fields |
| `button.background`, `button.foreground` | Primary buttons |
| `editor.background`, `editor.foreground`, `editor.lineHighlight`, `editor.selection`, `editor.cursor` | Editor |
| `editor.gutterBackground`, `editor.gutterForeground`, `editor.gutterActiveForeground` | Line numbers |
| `editor.matchingBracket`, `editor.searchMatch`, `editor.whitespace` | Editor decorations |
| `error`, `warning`, `info`, `success` | Diagnostics, notifications, test results |
| `debug.currentLine`, `breakpoint` | Debugger |
| `git.added`, `git.modified`, `git.deleted` | Gutter change markers and file status colours |
| `scrollbar` | Scrollbar thumbs |

Each UI key becomes a CSS custom property (`editor.background` → `--c-editor-background`).

### `syntax` keys

Each value is either a colour string or an object with `color`, `fontStyle` (`normal` | `italic`),
`fontWeight` (`normal` | `bold`) and `textDecoration` (`none` | `underline` | `line-through`).
Highlighting is shared by every language (Perl, Template Toolkit, HTML, JS, CSS, JSON, YAML,
Markdown, SQL…), so one theme covers them all.

| Key | Examples | Falls back to |
|-----|----------|---------------|
| `keyword` | `my`, `use`, `return`, `function` | — |
| `controlKeyword` | `if`, `foreach`, `while` | `keyword` |
| `definitionKeyword` | `sub`, `package`, `class` | `keyword` |
| `operatorKeyword` | `eq`, `and`, `not` | `keyword` |
| `string` | `'text'`, `"text"` | — |
| `specialString` | heredocs, `qw(...)` | `string` |
| `regexp` | `m/.../`, `s/.../.../` | `string` |
| `escape` | `\n`, `\t` | `keyword` |
| `number` | `42`, `0x1f` | — |
| `atom` | `true`, `undef`-like literals | — |
| `comment` | `# ...` | — |
| `docComment` | POD (`=head1 ... =cut`) | `comment` |
| `variable` | `$name`, `@list` | — |
| `variableSpecial` | `$_`, `@_`, `$0`, `%ENV` | `variable` |
| `function` | function / sub calls | — |
| `functionDefinition` | name after `sub` | `function` |
| `builtin` | `print`, `bless`, `map` | `function` |
| `constant` | `__PACKAGE__`, constants | `variable` |
| `property` | hash keys, CSS properties | — |
| `method` | `->method` | `function` |
| `namespace` | `My::Module` | — |
| `type` | class names, types | `namespace` |
| `tag` | HTML tag names | — |
| `attribute`, `attributeValue` | HTML attributes | `attributeValue` → `string` |
| `operator`, `punctuation`, `bracket` | `=>`, `;`, `{}` | `bracket` → `punctuation` |
| `meta` | shebang, `__END__`, `<!DOCTYPE>` | — |
| `label` | loop labels | — |
| `heading`, `link` | Markdown | — |
| `invalid` | unparseable text | — |
| `templateDelimiter` | TT `[%` `%]` `[%-` `-%]` | `meta` |
| `templateKeyword` | TT `IF`, `FOREACH`, `INCLUDE`, `END` | `keyword` |

## Themes from plugins

A plugin can ship themes declaratively (`"contributes": { "themes": ["my-theme.json"] }` in its
`manifest.json`) or register them at runtime with `api.themes.register(json)`. See
[plugins.md](plugins.md).
