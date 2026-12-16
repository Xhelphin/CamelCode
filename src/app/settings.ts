// Settings schema, defaults and metadata used to render the Settings dialog.

export interface Settings {
  "perl.path": string;
  "perl.includePaths": string[];
  "perl.autoIncludeProjectLib": boolean;
  "perl.checkOnSave": boolean;
  "perl.checkWhileTyping": boolean;
  "perl.critic.enabled": boolean;
  "perl.critic.severity": number;
  "perl.tidyOnSave": boolean;
  "perl.lsp.enabled": boolean;
  "perl.lsp.command": string;
  "perl.lsp.args": string[];
  "editor.fontFamily": string;
  "editor.fontSize": number;
  "editor.lineHeight": number;
  "editor.fontLigatures": boolean;
  "editor.tabSize": number;
  "editor.insertSpaces": boolean;
  "editor.wordWrap": boolean;
  "editor.showWhitespace": boolean;
  "editor.autoCloseBrackets": boolean;
  "workbench.theme": string;
  "workbench.keymap": "jetbrains" | "vscode";
  "workbench.uiFontSize": number;
  "files.autoSave": "off" | "onFocusChange" | "afterDelay";
  "files.trimTrailingWhitespace": boolean;
  "files.insertFinalNewline": boolean;
  "tt.startTag": string;
  "tt.endTag": string;
  "terminal.shell": string;
  "cgi.serverPort": number;
  "cgi.docroot": string;
  "plugins.disabled": string[];
  "network.insecureTls": boolean;
  "updates.checkOnStartup": boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  "perl.path": "",
  "perl.includePaths": [],
  "perl.autoIncludeProjectLib": true,
  "perl.checkOnSave": true,
  "perl.checkWhileTyping": true,
  "perl.critic.enabled": false,
  "perl.critic.severity": 4,
  "perl.tidyOnSave": false,
  "perl.lsp.enabled": false,
  "perl.lsp.command": "perlnavigator",
  "perl.lsp.args": ["--stdio"],
  "editor.fontFamily": "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Menlo, Consolas, 'DejaVu Sans Mono', monospace",
  "editor.fontSize": 13,
  "editor.lineHeight": 1.55,
  "editor.fontLigatures": false,
  "editor.tabSize": 4,
  "editor.insertSpaces": true,
  "editor.wordWrap": false,
  "editor.showWhitespace": false,
  "editor.autoCloseBrackets": true,
  "workbench.theme": "camel-dark",
  "workbench.keymap": "jetbrains",
  "workbench.uiFontSize": 13,
  "files.autoSave": "off",
  "files.trimTrailingWhitespace": false,
  "files.insertFinalNewline": true,
  "tt.startTag": "[%",
  "tt.endTag": "%]",
  "terminal.shell": "",
  "cgi.serverPort": 8080,
  "cgi.docroot": "",
  "plugins.disabled": [],
  "network.insecureTls": false,
  "updates.checkOnStartup": true,
};

export type SettingKey = keyof Settings;

export interface SettingMeta {
  key: SettingKey;
  label: string;
  description?: string;
  type: "string" | "number" | "boolean" | "list" | "select" | "perl" | "theme";
  options?: { value: string; label: string }[];
  /** Whether the setting may be overridden per project (stored in .camelcode/settings.json). */
  project?: boolean;
}

export const SETTINGS_SECTIONS: { title: string; items: SettingMeta[] }[] = [
  {
    title: "Perl",
    items: [
      { key: "perl.path", label: "Perl interpreter", description: "Path to the perl executable used to run, check, test and debug. Leave empty to auto-detect.", type: "perl", project: true },
      { key: "perl.includePaths", label: "Include paths (-I)", description: "Extra library directories, one per line. Relative paths are resolved against the project root.", type: "list", project: true },
      { key: "perl.autoIncludeProjectLib", label: "Automatically include lib/, local/lib/perl5 and cgi-bin/", type: "boolean", project: true },
      { key: "perl.checkOnSave", label: "Check syntax on save (perl -c)", type: "boolean", project: true },
      { key: "perl.checkWhileTyping", label: "Check syntax while typing", description: "Note: perl -c executes BEGIN blocks and use statements.", type: "boolean", project: true },
      { key: "perl.critic.enabled", label: "Run Perl::Critic", type: "boolean", project: true },
      { key: "perl.critic.severity", label: "Perl::Critic severity (1-5)", type: "number", project: true },
      { key: "perl.tidyOnSave", label: "Format with perltidy on save", type: "boolean", project: true },
      { key: "perl.lsp.enabled", label: "Use an external language server (PerlNavigator)", type: "boolean" },
      { key: "perl.lsp.command", label: "Language server command", type: "string" },
      { key: "perl.lsp.args", label: "Language server arguments", type: "list" },
    ],
  },
  {
    title: "Editor",
    items: [
      { key: "editor.fontFamily", label: "Font family", type: "string" },
      { key: "editor.fontSize", label: "Font size", type: "number" },
      { key: "editor.lineHeight", label: "Line height", type: "number" },
      { key: "editor.fontLigatures", label: "Font ligatures", type: "boolean" },
      { key: "editor.tabSize", label: "Tab size", type: "number", project: true },
      { key: "editor.insertSpaces", label: "Indent with spaces", type: "boolean", project: true },
      { key: "editor.wordWrap", label: "Soft wrap lines", type: "boolean" },
      { key: "editor.showWhitespace", label: "Show whitespace", type: "boolean" },
      { key: "editor.autoCloseBrackets", label: "Auto-close brackets and quotes", type: "boolean" },
      { key: "files.autoSave", label: "Auto save", type: "select", options: [{ value: "off", label: "Off" }, { value: "onFocusChange", label: "When switching tabs / window loses focus" }, { value: "afterDelay", label: "After a short delay" }] },
      { key: "files.trimTrailingWhitespace", label: "Trim trailing whitespace on save", type: "boolean", project: true },
      { key: "files.insertFinalNewline", label: "Ensure a final newline on save", type: "boolean", project: true },
    ],
  },
  {
    title: "Appearance & Keymap",
    items: [
      { key: "workbench.theme", label: "Colour theme", type: "theme" },
      { key: "workbench.keymap", label: "Keymap", type: "select", options: [{ value: "jetbrains", label: "JetBrains (IntelliJ / PyCharm)" }, { value: "vscode", label: "VS Code" }] },
      { key: "workbench.uiFontSize", label: "UI font size", type: "number" },
    ],
  },
  {
    title: "Templates & CGI",
    items: [
      { key: "tt.startTag", label: "Template Toolkit start tag", type: "string", project: true },
      { key: "tt.endTag", label: "Template Toolkit end tag", type: "string", project: true },
      { key: "cgi.docroot", label: "CGI server document root", description: "Relative to the project root; empty = project root.", type: "string", project: true },
      { key: "cgi.serverPort", label: "CGI server port", type: "number", project: true },
      { key: "terminal.shell", label: "Terminal shell", description: "Empty = system default ($SHELL / COMSPEC).", type: "string" },
    ],
  },
  {
    title: "Network",
    items: [
      {
        key: "network.insecureTls",
        label: "Disable TLS certificate verification",
        description:
          "CamelCode already trusts certificates installed on this computer, which covers most company proxies. Turn this on only for a proxy whose certificate isn't installed. Applies to every web request CamelCode makes, including plugins'. Anyone between you and the server can then read and change the traffic: only turn this on if you need it. Global only; projects can't override it.",
        type: "boolean",
      },
      { key: "updates.checkOnStartup", label: "Check for updates when CamelCode starts", description: "You are asked before anything is downloaded. Help → Check for Updates… checks at any time.", type: "boolean" },
    ],
  },
];

/** Settings a project file must never change (the backend reads them from the global file). */
export const GLOBAL_ONLY: SettingKey[] = ["network.insecureTls"];

export function mergeSettings(global: Partial<Settings>, project: Partial<Settings>): Settings {
  const p: Partial<Settings> = { ...project };
  for (const k of GLOBAL_ONLY) delete p[k];
  return { ...DEFAULT_SETTINGS, ...global, ...p };
}
