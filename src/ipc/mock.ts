// In-memory backend used when the UI runs in a plain browser (vite dev server / UI tests).
// It is NOT used inside the Tauri app.
import { installMock } from "./api";

const files: Record<string, string> = {
  "/demo/cgi-bin/index.cgi": `#!/usr/bin/perl -T
use strict;
use warnings;
use FindBin;
use lib "$FindBin::Bin/../lib";
use CGI;
use Template;
use My::App qw(greeting);

my $q   = CGI->new;
my $app = My::App->new(name => scalar $q->param('name') // 'World');
my $tt  = Template->new({ INCLUDE_PATH => "$FindBin::Bin/../templates" });

print $q->header(-type => 'text/html', -charset => 'utf-8');
$tt->process('page.tt', {
    title => 'Hello',
    user  => { name => $app->name, logged_in => 1 },
    items => [ map { { id => $_, label => "Item $_" } } 1 .. 3 ],
}) or die $tt->error;
`,
  "/demo/lib/My/App.pm": `package My::App;
use strict;
use warnings;
use parent 'My::Base';
use Exporter 'import';
our @EXPORT_OK = qw(greeting);

=head1 NAME

My::App - demo application object

=cut

sub new {
    my ($class, %args) = @_;
    return bless { %args }, $class;
}

sub name {
    my ($self) = @_;
    return $self->{name};
}

sub greeting {
    my ($who) = @_;
    my $text = <<"EOT";
Hello, $who!
EOT
    return $text =~ s/\\s+$//r;
}

1;
`,
  "/demo/lib/My/Base.pm": `package My::Base;
use strict;
use warnings;

sub log_message {
    my ($self, $msg) = @_;
    warn "[" . ref($self) . "] $msg\\n";
}

1;
`,
  "/demo/comps/hello.mas": `<%args>
$name  => 'World'
@items => ()
</%args>
<%doc>
  Greets the user and lists their items.
</%doc>
<div class="greeting">
  <h1>Hello, <% $name | h %>!</h1>
% if (@items) {
  <ul>
%   for my $item (@items) {
    <li><& /item.mi, item => $item, selected => 0 &></li>
%   }
  </ul>
% } else {
  <p class="empty">Nothing here yet.</p>
% }
</div>
<%init>
# TODO: load items from the session
my $count = scalar @items;
$m->comp('/log.mi', msg => "rendered $count items");
</%init>
`,
  "/demo/templates/page.tt": `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>[% title | html %]</title>
  <style>
    body { font-family: sans-serif; margin: 2rem; }
    .item { color: #336; }
  </style>
</head>
<body>
[%# Greeting block %]
[% IF user.logged_in -%]
  <h1>Hello [% user.name | html %]!</h1>
[% ELSE %]
  [% INCLUDE login.tt %]
[% END %]
<ul>
[% FOREACH item IN items %]
  <li class="item" data-id="[% item.id %]">[% loop.count %]. [% item.label %]</li>
[% END %]
</ul>
<script>
  document.querySelectorAll('.item').forEach(el => el.addEventListener('click', () => alert(el.dataset.id)));
</script>
</body>
</html>
`,
  "/demo/t/app.t": `use strict;
use warnings;
use Test::More;
use My::App qw(greeting);

my $app = My::App->new(name => 'Ada');
is($app->name, 'Ada', 'name accessor');
like(greeting('Bob'), qr/Hello, Bob/, 'greeting');

done_testing;
`,
  "/demo/public/style.css": `:root { --accent: #e0a04a; }\nbody { color: #222; }\n`,
  "/demo/README.md": "# Demo CGI project\n",
};

type Cb = (p: any) => void;
const listeners = new Map<string, Set<Cb>>();
const emit = (ev: string, p: any) => listeners.get(ev)?.forEach((cb) => cb(p));
let runId = 0;

function dirEntries(path: string) {
  const prefix = path.replace(/\/$/, "") + "/";
  const names = new Map<string, boolean>();
  for (const f of Object.keys(files)) {
    if (!f.startsWith(prefix)) continue;
    const rest = f.slice(prefix.length);
    const [head, ...more] = rest.split("/");
    names.set(head, more.length > 0 || names.get(head) === true);
  }
  return [...names].map(([name, is_dir]) => ({ name, path: prefix + name, is_dir })).sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name));
}

function outline(text: string) {
  const symbols: any[] = [];
  let pkg = "main";
  text.split("\n").forEach((l, i) => {
    const p = /^\s*package\s+([\w:]+)/.exec(l);
    if (p) { pkg = p[1]; symbols.push({ name: pkg, kind: "package", line: i + 1, package: pkg }); }
    const s = /^\s*sub\s+(\w+)/.exec(l);
    if (s) symbols.push({ name: s[1], kind: "sub", line: i + 1, package: pkg, detail: null });
  });
  return { symbols, exports: [], export_ok: [], parents: [], uses: [], summary: null, docs: {} };
}

// Example plugins from examples/plugins, "installed" in /config/plugins.
const rawPluginFiles = import.meta.glob("../../examples/plugins/*/**", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const pluginFiles: Record<string, string> = {};
for (const [k, v] of Object.entries(rawPluginFiles)) pluginFiles[k.replace("../../examples/plugins/", "")] = v;

function mockPluginList() {
  const ids = new Set(Object.keys(pluginFiles).map((k) => k.split("/")[0]));
  return [...ids]
    .filter((id) => pluginFiles[`${id}/manifest.json`])
    .map((id) => ({ ...JSON.parse(pluginFiles[`${id}/manifest.json`]), dir: `/config/plugins/${id}`, folder: id, readme: pluginFiles[`${id}/README.md`] }));
}

function mockHttp(req: { url: string; allowed_hosts: string[] }) {
  const u = new URL(req.url);
  if (u.protocol !== "https:") throw new Error("only https:// URLs are allowed");
  if (!req.allowed_hosts.includes(u.hostname)) throw new Error(`host ${u.hostname} is not in the plugin's network.hosts`);
  const mod = /\/v1\/module\/(.+)$/.exec(u.pathname);
  if (mod) {
    const name = decodeURIComponent(mod[1]);
    if (name.startsWith("My::")) return { status: 404, headers: {}, body: "{}" };
    return { status: 200, headers: {}, body: JSON.stringify({ name, abstract: name === "JSON::PP" ? "JSON::XS compatible pure-Perl module." : `${name} - a CPAN module`, version: "4.16", distribution: name.replace(/::/g, "-"), author: "ISHIGAKI", date: "2024-05-02T10:00:00" }) };
  }
  const rel = /\/v1\/release\/(.+)$/.exec(u.pathname);
  if (rel) return { status: 200, headers: {}, body: JSON.stringify({ date: "2024-05-02T10:00:00", dependency: [
    { module: "Scalar::Util", version: "1.08", phase: "runtime", relationship: "requires" },
    { module: "Carp", version: "0", phase: "runtime", relationship: "requires" },
    { module: "Test::More", version: "0.88", phase: "test", relationship: "requires" },
    { module: "Encode", version: "1.98", phase: "runtime", relationship: "requires" },
  ] }) };
  return { status: 404, headers: {}, body: "{}" };
}

const handlers: Record<string, (a: any) => any> = {
  app_info: () => ({ version: "1.0.0", os: "browser", arch: "wasm", pathSeparator: "/" }),
  launch_paths: () => [],
  fs_read_dir: ({ path }) => dirEntries(path),
  fs_read_file: ({ path }) => {
    if (!(path in files)) throw new Error("not found");
    return { text: files[path], eol: "LF", encoding: "UTF-8" };
  },
  fs_write_file: ({ path, content }) => { files[path] = content.text; },
  fs_exists: ({ path }) => path in files || Object.keys(files).some((f) => f.startsWith(path + "/")),
  fs_create_dir: () => {},
  fs_rename: ({ from, to }) => { files[to] = files[from]; delete files[from]; },
  fs_delete: ({ path }) => { delete files[path]; },
  fs_list_files: ({ root }) => Object.keys(files).filter((f) => f.startsWith(root)),
  fs_watch: () => {},
  app_paths: () => ({ config: "/config", themes: "/config/themes", plugins: "/config/plugins", resources: "/res" }),
  settings_load_global: () => JSON.parse(localStorage.getItem("mock.settings") ?? "{}"),
  settings_save_global: ({ value }) => localStorage.setItem("mock.settings", JSON.stringify(value)),
  project_read_json: ({ name }) => JSON.parse(localStorage.getItem("mock.project." + name) ?? "{}"),
  project_write_json: ({ name, value }) => localStorage.setItem("mock.project." + name, JSON.stringify(value)),
  state_read: () => JSON.parse(localStorage.getItem("mock.state") ?? "{}"),
  state_write: ({ value }) => localStorage.setItem("mock.state", JSON.stringify(value)),
  themes_list: () => [],
  plugins_list: () => mockPluginList(),
  plugin_read_file: ({ id, file }) => {
    const text = pluginFiles[`${id}/${file}`];
    if (text == null) throw new Error(`${file}: not found`);
    return text;
  },
  plugin_install: () => { throw new Error("Installing needs the desktop app"); },
  plugin_uninstall: ({ id }) => { for (const k of Object.keys(pluginFiles)) if (k.startsWith(id + "/")) delete pluginFiles[k]; },
  plugin_scaffold: () => { throw new Error("Creating plugins needs the desktop app"); },
  plugin_package: () => {},
  plugin_fs: ({ req }) => {
    if (!req.roots.some((r: string) => req.path === r || req.path.startsWith(r + "/"))) throw new Error("path is outside the project and the plugin folder");
    if (req.op === "read") { if (!(req.path in files)) throw new Error("not found"); return files[req.path]; }
    if (req.op === "write") { files[req.path] = req.content; return null; }
    if (req.op === "exists") return req.path in files;
    return dirEntries(req.path).map((e: any) => ({ name: e.name, path: e.path, dir: e.is_dir }));
  },
  plugin_http: ({ req }) => mockHttp(req),
  perl_detect: () => [{ path: "/usr/bin/perl", version: "5.38.2", inc: [], perltidy: "/usr/bin/perltidy" }],
  perl_info: () => ({ path: "/usr/bin/perl", version: "5.38.2", inc: ["/demo/lib", "/usr/share/perl5"], perltidy: null, perlcritic: null }),
  perl_check: ({ req }) => {
    const out: any[] = [];
    req.text.split("\n").forEach((l: string, i: number) => {
      if (/\bmy \$\w+ = ;/.test(l)) out.push({ file: req.file, line: i + 1, column: 0, severity: "error", message: 'syntax error near "= ;"', source: "perl" });
    });
    return out;
  },
  perl_tidy: ({ text }) => text,
  index_build: () => ({ modules: 1873, project_files: 4, inc: ["/demo/lib"], perl_version: "5.38.2" }),
  index_update_file: () => {},
  index_modules: ({ prefix }) => ["My::App", "My::Base", "CGI", "CGI::Cookie", "Template", "Template::Plugin", "strict", "warnings", "File::Spec", "Data::Dumper"].filter((m) => m.toLowerCase().startsWith(prefix.toLowerCase())).map((name) => ({ name, file: `/x/${name}.pm`, project: name.startsWith("My") })),
  index_module_info: ({ name }) => (name.startsWith("My::") ? { name, file: `/demo/lib/${name.replace(/::/g, "/")}.pm`, symbols: outline(files[`/demo/lib/${name.replace(/::/g, "/")}.pm`] ?? "") } : null),
  index_missing_modules: () => [],
  index_find_definition: ({ name }) => {
    for (const [f, t] of Object.entries(files)) {
      const lines = t.split("\n");
      const i = lines.findIndex((l) => new RegExp(`^\\s*(sub|package)\\s+${name.split("::").pop()}\\b`).test(l) || new RegExp(`^\\s*package\\s+${name}\\b`).test(l));
      if (i >= 0) return [{ file: f, line: i + 1, name, kind: "sub", package: "main" }];
    }
    return [];
  },
  index_workspace_symbols: ({ query }) => Object.entries(files).flatMap(([f, t]) => outline(t).symbols.filter((s: any) => s.name.toLowerCase().includes(query.toLowerCase())).map((s: any) => ({ ...s, file: f }))),
  index_module_exports: () => ({ "My::App": [[], ["greeting"]] }),
  perl_outline: ({ text }) => outline(text),
  run_start: ({ config }) => {
    const id = ++runId;
    setTimeout(() => {
      if (config.mode === "cgi") emit("run-output", { id, stream: "stdout", data: "Content-Type: text/html; charset=utf-8\r\n\r\n<h1>Hello World!</h1><ul><li>Item 1</li><li>Item 2</li></ul>" });
      else emit("run-output", { id, stream: "stdout", data: "Hello, World!\n" });
      emit("run-output", { id, stream: "stderr", data: `Use of uninitialized value $x in concatenation at ${config.script} line 12.\n` });
      emit("run-exit", { id, code: 0 });
    }, 150);
    return id;
  },
  run_stop: () => {},
  run_write_stdin: () => {},
  tests_discover: () => ["/demo/t/app.t"],
  tests_run: () => {
    emit("test-started", ["/demo/t/app.t"]);
    const r = { file: "/demo/t/app.t", passed: false, planned: 2, exit_code: 1, stderr: "", duration_ms: 42, tests: [{ number: 1, ok: true, name: "name accessor", diag: [], subtests: [] }, { number: 2, ok: false, name: "greeting", diag: ["  Failed test 'greeting'", "  at t/app.t line 8."], subtests: [] }] };
    emit("test-file-done", r);
    return [r];
  },
  debug_start: () => { throw new Error("The debugger needs the desktop app"); },
  term_open: () => { throw new Error("The terminal needs the desktop app"); },
  search_project: ({ query }) => {
    const out: any[] = [];
    const re = new RegExp(query.regex ? query.pattern : query.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), query.case_sensitive ? "g" : "gi");
    for (const [f, t] of Object.entries(files)) t.split("\n").forEach((l, i) => { for (const m of l.matchAll(re)) out.push({ file: f, line: i + 1, column: m.index, length: m[0].length, text: l }); });
    return out;
  },
  replace_in_files: () => 0,
  git_status: () => ({ branch: "main", ahead: 1, behind: 0, files: [{ path: "/demo/lib/My/App.pm", code: " M", staged: false }, { path: "/demo/t/app.t", code: "??", staged: false }] }),
  git_line_changes: ({ file }) => (file.endsWith("App.pm") ? [{ line: 18, count: 3, kind: "modified" }, { line: 23, count: 2, kind: "added" }] : []),
  git_head_content: ({ file }) => files[file]?.replace("return $self->{name};", "return $self->{name} || 'anon';") ?? "",
  git_stage: () => {},
  git_commit: () => "ok",
  git_log: () => [{ hash: "a1b2c3d", author: "Dev", date: "2 hours ago", subject: "Add greeting template" }],
  cgi_server_start: () => "http://127.0.0.1:8080/",
  cgi_server_stop: () => {},
  lsp_start: () => {},
  lsp_send: () => {},
  lsp_stop: () => {},
};

export function installDemoBackend() {
  installMock({
    invoke: async (cmd, args) => {
      const h = handlers[cmd];
      if (!h) throw new Error(`mock: unhandled command ${cmd}`);
      return h(args);
    },
    listen: (ev, cb) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(cb);
      return () => listeners.get(ev)!.delete(cb);
    },
  });
}
