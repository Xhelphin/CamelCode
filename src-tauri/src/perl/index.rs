//! Module discovery and a lightweight Perl symbol indexer.
//!
//! * Every directory in the interpreter's @INC (plus the project include paths) is walked for
//!   `*.pm` files so `use My::Module` resolves exactly as perl would resolve it.
//! * Project sources are scanned eagerly; installed modules are scanned lazily on first use.
use crate::perl::detect::{query, resolve};
use crate::util::{err, path_str};
use once_cell::sync::Lazy;
use rayon::prelude::*;
use regex::Regex;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::SystemTime;
use tauri::State;

#[derive(Serialize, Clone, Debug)]
pub struct ModuleEntry {
    pub name: String,
    pub file: String,
    pub project: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Symbol {
    pub name: String,
    /// package | sub | method | constant | variable | attribute
    pub kind: String,
    pub line: u32,
    pub package: String,
    pub detail: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct FileSymbols {
    pub symbols: Vec<Symbol>,
    pub exports: Vec<String>,
    pub export_ok: Vec<String>,
    pub parents: Vec<String>,
    pub uses: Vec<String>,
    pub summary: Option<String>,
    /// POD documentation for subs keyed by name (=head2 / =item).
    pub docs: HashMap<String, String>,
}

#[derive(Default)]
pub struct Index {
    pub root: Option<PathBuf>,
    pub inc: Vec<String>,
    pub modules: HashMap<String, ModuleEntry>,
    pub project_files: HashMap<String, FileSymbols>,
    cache: HashMap<String, (SystemTime, Arc<FileSymbols>)>,
}

#[derive(Default, Clone)]
pub struct IndexState(pub Arc<RwLock<Index>>);

static RE_PACKAGE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*package\s+([A-Za-z_][\w:]*)").unwrap());
static RE_SUB: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*(?:(?:my|our|state)\s+)?sub\s+([A-Za-z_][\w:]*)\s*(\([^)]*\))?").unwrap());
static RE_METHOD: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*(?:method|func)\s+([A-Za-z_]\w*)").unwrap());
static RE_CONST: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*use\s+constant\s+([A-Za-z_]\w*)").unwrap());
static RE_CONST_BLOCK_KEY: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*([A-Z_][A-Z0-9_]*)\s*=>").unwrap());
static RE_OUR: Lazy<Regex> = Lazy::new(|| Regex::new(r"\bour\s+([\$@%][A-Za-z_]\w*)").unwrap());
static RE_HAS: Lazy<Regex> = Lazy::new(|| Regex::new(r#"^\s*has\s+['"+]?([A-Za-z_]\w*)"#).unwrap());
static RE_USE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*(?:use|require)\s+([A-Za-z_][\w:]*)").unwrap());
static RE_PARENT: Lazy<Regex> = Lazy::new(|| Regex::new(r#"^\s*use\s+(?:parent|base)\s+(?:-norequire\s*,\s*)?(.*?);"#).unwrap());
static RE_ISA: Lazy<Regex> = Lazy::new(|| Regex::new(r#"^\s*(?:our\s+)?@ISA\s*=\s*(.*?);"#).unwrap());
static RE_EXTENDS: Lazy<Regex> = Lazy::new(|| Regex::new(r#"^\s*extends\s+(.*?);"#).unwrap());
static RE_WORD_MOD: Lazy<Regex> = Lazy::new(|| Regex::new(r"[A-Za-z_][\w:]*").unwrap());
static RE_ARGS: Lazy<Regex> = Lazy::new(|| Regex::new(r"my\s*\(([^)]*)\)\s*=\s*@_").unwrap());
static RE_SHIFT: Lazy<Regex> = Lazy::new(|| Regex::new(r"my\s+(\$\w+)\s*=\s*shift").unwrap());
static RE_EXPORT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)@(EXPORT|EXPORT_OK)\s*=\s*(?:qw\s*(.)|\()").unwrap());

fn closing(open: char) -> char {
    match open {
        '(' => ')',
        '[' => ']',
        '{' => '}',
        '<' => '>',
        c => c,
    }
}

fn parse_word_list(s: &str) -> Vec<String> {
    let mut out = vec![];
    let s = s.trim();
    if let Some(rest) = s.strip_prefix("qw") {
        let rest = rest.trim_start();
        if let Some(open) = rest.chars().next() {
            let close = closing(open);
            let body = &rest[open.len_utf8()..];
            let body = body.split(close).next().unwrap_or("");
            out.extend(body.split_whitespace().map(String::from));
        }
    } else {
        for part in s.split(',') {
            let p = part.trim().trim_matches(|c| c == '\'' || c == '"' || c == '(' || c == ')').trim();
            if RE_WORD_MOD.is_match(p) && !p.contains(' ') && !p.is_empty() {
                out.push(p.to_string());
            }
        }
    }
    out.retain(|w| w != "-norequire");
    out
}

fn first_paragraph(lines: &[&str], start: usize) -> Option<String> {
    let mut para = vec![];
    for l in lines.iter().skip(start) {
        if l.starts_with('=') {
            if para.is_empty() {
                continue;
            }
            break;
        }
        if l.trim().is_empty() {
            if para.is_empty() {
                continue;
            }
            break;
        }
        para.push(l.trim());
        if para.len() > 8 {
            break;
        }
    }
    if para.is_empty() { None } else { Some(para.join(" ")) }
}

/// Scan Perl source for packages, subs, exports, parents, `use` statements and POD docs.
pub fn scan_source(text: &str) -> FileSymbols {
    let lines: Vec<&str> = text.lines().collect();
    let mut fs = FileSymbols::default();
    let mut package = "main".to_string();
    let mut in_pod = false;
    let mut after_end = false;
    let mut in_const_block = false;
    let mut pod_head: Option<String> = None;

    for (i, line) in lines.iter().enumerate() {
        let lineno = i as u32 + 1;
        if line.starts_with('=') && line.len() > 1 && line.as_bytes()[1].is_ascii_alphabetic() {
            if line.starts_with("=cut") {
                in_pod = false;
                continue;
            }
            in_pod = true;
            let mut parts = line.splitn(2, char::is_whitespace);
            let cmd = parts.next().unwrap_or("");
            let arg = parts.next().unwrap_or("").trim();
            if cmd == "=head1" && arg.eq_ignore_ascii_case("NAME") {
                if let Some(p) = first_paragraph(&lines, i + 1) {
                    fs.summary = Some(p);
                }
            } else if matches!(cmd, "=head2" | "=head3" | "=item") {
                // "=head2 foo($x, $y)" / "=item $obj->foo" / "=item * foo"
                let name = arg.trim_start_matches("* ").trim_start_matches(['$', '@', '%']);
                let name = name.rsplit("->").next().unwrap_or(name);
                let name: String = name.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
                if !name.is_empty() {
                    let sig = arg.to_string();
                    let doc = first_paragraph(&lines, i + 1).unwrap_or_default();
                    fs.docs.entry(name.clone()).or_insert_with(|| format!("{sig}\n\n{doc}").trim().to_string());
                    pod_head = Some(name);
                }
            }
            continue;
        }
        let _ = &pod_head;
        if in_pod || after_end {
            continue;
        }
        if *line == "__END__" || *line == "__DATA__" {
            after_end = true;
            continue;
        }
        let code = line.split(" #").next().unwrap_or(line);
        if code.trim_start().starts_with('#') {
            continue;
        }
        if in_const_block {
            if let Some(c) = RE_CONST_BLOCK_KEY.captures(code) {
                fs.symbols.push(Symbol { name: c[1].into(), kind: "constant".into(), line: lineno, package: package.clone(), detail: None });
            }
            if code.contains('}') {
                in_const_block = false;
            }
            continue;
        }
        if let Some(c) = RE_PACKAGE.captures(code) {
            package = c[1].to_string();
            fs.symbols.push(Symbol { name: package.clone(), kind: "package".into(), line: lineno, package: package.clone(), detail: None });
            continue;
        }
        if let Some(c) = RE_SUB.captures(code) {
            let name = c[1].to_string();
            let mut detail = c.get(2).map(|m| m.as_str().to_string());
            if detail.is_none() {
                for next in lines.iter().skip(i).take(4) {
                    if let Some(a) = RE_ARGS.captures(next) {
                        detail = Some(format!("({})", a[1].trim()));
                        break;
                    }
                    if let Some(a) = RE_SHIFT.captures(next) {
                        let mut args = vec![a[1].to_string()];
                        for n2 in lines.iter().skip(i + 1).take(4) {
                            if let Some(b) = RE_SHIFT.captures(n2) {
                                if b[1] != a[1] {
                                    args.push(b[1].to_string());
                                }
                            }
                        }
                        args.dedup();
                        detail = Some(format!("({})", args.join(", ")));
                        break;
                    }
                }
            }
            let is_method = detail.as_deref().map(|d| d.contains("$self") || d.contains("$class")).unwrap_or(false);
            fs.symbols.push(Symbol {
                name,
                kind: if is_method { "method" } else { "sub" }.into(),
                line: lineno,
                package: package.clone(),
                detail,
            });
            continue;
        }
        if let Some(c) = RE_METHOD.captures(code) {
            fs.symbols.push(Symbol { name: c[1].into(), kind: "method".into(), line: lineno, package: package.clone(), detail: None });
            continue;
        }
        if code.trim_start().starts_with("use constant") && code.contains('{') && !code.contains('}') {
            in_const_block = true;
            continue;
        }
        if let Some(c) = RE_CONST.captures(code) {
            fs.symbols.push(Symbol { name: c[1].into(), kind: "constant".into(), line: lineno, package: package.clone(), detail: None });
            continue;
        }
        if let Some(c) = RE_HAS.captures(code) {
            fs.symbols.push(Symbol { name: c[1].into(), kind: "attribute".into(), line: lineno, package: package.clone(), detail: None });
            continue;
        }
        if let Some(c) = RE_PARENT.captures(code).or_else(|| RE_ISA.captures(code)).or_else(|| RE_EXTENDS.captures(code)) {
            fs.parents.extend(parse_word_list(&c[1]));
        }
        if let Some(c) = RE_USE.captures(code) {
            let m = c[1].to_string();
            if !fs.uses.contains(&m) {
                fs.uses.push(m);
            }
        }
        if !code.contains("local ") {
            for c in RE_OUR.captures_iter(code) {
                let name = c[1].to_string();
                if name != "@ISA" && name != "@EXPORT" && name != "@EXPORT_OK" && name != "%EXPORT_TAGS" && name != "$VERSION" {
                    fs.symbols.push(Symbol { name, kind: "variable".into(), line: lineno, package: package.clone(), detail: None });
                }
            }
        }
    }

    // Exports may span multiple lines: scan the whole text.
    for c in RE_EXPORT.captures_iter(text) {
        let whole = c.get(0).unwrap();
        let rest = &text[whole.end()..];
        let (close, body_start) = match c.get(2) {
            Some(open) => (closing(open.as_str().chars().next().unwrap()), 0),
            None => (')', 0),
        };
        let body: String = rest[body_start..].chars().take_while(|&ch| ch != close).collect();
        let words: Vec<String> = if c.get(2).is_some() {
            body.split_whitespace().map(String::from).collect()
        } else {
            parse_word_list(&body)
        };
        let words: Vec<String> = words.into_iter().map(|w| w.trim_start_matches('&').to_string()).collect();
        if &c[1] == "EXPORT" {
            fs.exports.extend(words);
        } else {
            fs.export_ok.extend(words);
        }
    }
    fs
}

fn walk_pm(dir: &Path, prefix: &str, depth: usize, out: &mut Vec<(String, PathBuf)>) {
    if depth > 10 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let p = e.path();
        let ft = match e.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if ft.is_dir() || (ft.is_symlink() && p.is_dir()) {
            if name == "auto" || name.starts_with('.') || name.contains('-') || name.contains(' ') {
                continue;
            }
            let next = if prefix.is_empty() { name.clone() } else { format!("{prefix}::{name}") };
            walk_pm(&p, &next, depth + 1, out);
        } else if let Some(stem) = name.strip_suffix(".pm") {
            let m = if prefix.is_empty() { stem.to_string() } else { format!("{prefix}::{stem}") };
            out.push((m, p));
        }
    }
}

/// Discover all modules reachable from the given include directories (first one wins, like perl).
pub fn discover_modules(inc: &[String], project_root: Option<&Path>) -> HashMap<String, ModuleEntry> {
    let found: Vec<Vec<(String, PathBuf)>> = inc
        .par_iter()
        .map(|dir| {
            let mut out = vec![];
            walk_pm(Path::new(dir), "", 0, &mut out);
            out
        })
        .collect();
    let mut map = HashMap::new();
    for list in found {
        for (name, path) in list {
            map.entry(name.clone()).or_insert_with(|| ModuleEntry {
                project: project_root.map(|r| path.starts_with(r)).unwrap_or(false),
                file: path_str(&path),
                name,
            });
        }
    }
    map
}

pub fn is_perl_file(p: &Path) -> bool {
    matches!(
        p.extension().and_then(|e| e.to_str()),
        Some("pl" | "pm" | "cgi" | "t" | "psgi" | "fcgi")
    )
}

fn scan_project(root: &Path) -> HashMap<String, FileSymbols> {
    let files: Vec<PathBuf> = ignore::WalkBuilder::new(root)
        .build()
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|e| e.into_path())
        .filter(|p| is_perl_file(p))
        .take(10_000)
        .collect();
    files
        .par_iter()
        .filter_map(|p| {
            let bytes = std::fs::read(p).ok()?;
            if bytes.len() > 2_000_000 {
                return None;
            }
            Some((path_str(p), scan_source(&String::from_utf8_lossy(&bytes))))
        })
        .collect()
}

impl Index {
    pub fn build(root: Option<&Path>, inc: Vec<String>) -> Index {
        let modules = discover_modules(&inc, root);
        let project_files = root.map(scan_project).unwrap_or_default();
        Index { root: root.map(|r| r.to_path_buf()), inc, modules, project_files, cache: HashMap::new() }
    }

    pub fn symbols_for_file(&mut self, file: &str) -> Option<Arc<FileSymbols>> {
        if let Some(fs) = self.project_files.get(file) {
            return Some(Arc::new(fs.clone()));
        }
        let mtime = std::fs::metadata(file).and_then(|m| m.modified()).ok()?;
        if let Some((t, fs)) = self.cache.get(file) {
            if *t == mtime {
                return Some(fs.clone());
            }
        }
        let text = String::from_utf8_lossy(&std::fs::read(file).ok()?).to_string();
        let fs = Arc::new(scan_source(&text));
        self.cache.insert(file.to_string(), (mtime, fs.clone()));
        Some(fs)
    }
}

#[derive(Serialize)]
pub struct IndexSummary {
    pub modules: usize,
    pub project_files: usize,
    pub inc: Vec<String>,
    pub perl_version: String,
}

#[tauri::command]
pub async fn index_build(
    state: State<'_, IndexState>,
    root: Option<String>,
    perl: String,
    includes: Vec<String>,
) -> Result<IndexSummary, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (inc, version) = match resolve(&perl).map(|p| query(&p, &includes)) {
            Some(Ok(info)) => (info.inc, info.version),
            _ => (includes.clone(), String::new()),
        };
        let root_path = root.as_ref().map(PathBuf::from);
        let idx = Index::build(root_path.as_deref(), inc.clone());
        let summary = IndexSummary { modules: idx.modules.len(), project_files: idx.project_files.len(), inc, perl_version: version };
        *st.0.write().unwrap() = idx;
        Ok(summary)
    })
    .await
    .map_err(err)?
}

/// Re-scan a single project file after it was saved.
#[tauri::command]
pub fn index_update_file(state: State<'_, IndexState>, path: String, text: String) {
    let mut idx = state.0.write().unwrap();
    if is_perl_file(Path::new(&path)) {
        let fs = scan_source(&text);
        idx.project_files.insert(path.clone(), fs);
        // A new module in an include dir becomes resolvable immediately.
        if path.ends_with(".pm") {
            let found = idx.inc.iter().find_map(|dir| {
                let d = dir.replace('\\', "/");
                path.strip_prefix(&format!("{d}/")).map(|rel| rel.trim_end_matches(".pm").replace('/', "::"))
            });
            if let Some(name) = found {
                idx.modules.entry(name.clone()).or_insert(ModuleEntry { name, file: path.clone(), project: true });
            }
        }
    }
}

#[tauri::command]
pub fn index_modules(state: State<'_, IndexState>, prefix: String, limit: Option<usize>) -> Vec<ModuleEntry> {
    let idx = state.0.read().unwrap();
    let lower = prefix.to_lowercase();
    let mut v: Vec<ModuleEntry> = idx
        .modules
        .values()
        .filter(|m| m.name.to_lowercase().starts_with(&lower))
        .cloned()
        .collect();
    v.sort_by(|a, b| b.project.cmp(&a.project).then(a.name.len().cmp(&b.name.len())).then(a.name.cmp(&b.name)));
    v.truncate(limit.unwrap_or(200));
    v
}

#[derive(Serialize)]
pub struct ModuleInfo {
    pub name: String,
    pub file: String,
    pub symbols: Arc<FileSymbols>,
}

pub fn module_info(idx: &mut Index, name: &str) -> Option<ModuleInfo> {
    let entry = idx.modules.get(name)?.clone();
    let symbols = idx.symbols_for_file(&entry.file)?;
    Some(ModuleInfo { name: entry.name, file: entry.file, symbols })
}

#[tauri::command]
pub fn index_module_info(state: State<'_, IndexState>, name: String) -> Option<ModuleInfo> {
    module_info(&mut state.0.write().unwrap(), &name)
}

/// Which of the given module names cannot be resolved through @INC + include paths.
#[tauri::command]
pub fn index_missing_modules(state: State<'_, IndexState>, names: Vec<String>) -> Vec<String> {
    let idx = state.0.read().unwrap();
    if idx.modules.is_empty() {
        return vec![];
    }
    names.into_iter().filter(|n| !idx.modules.contains_key(n)).collect()
}

#[derive(Serialize, Clone, Debug)]
pub struct Location {
    pub file: String,
    pub line: u32,
    pub name: String,
    pub kind: String,
    pub package: String,
    pub detail: Option<String>,
    pub doc: Option<String>,
}

fn loc(file: &str, s: &Symbol, fs: &FileSymbols) -> Location {
    Location {
        file: file.to_string(),
        line: s.line,
        name: s.name.clone(),
        kind: s.kind.clone(),
        package: s.package.clone(),
        detail: s.detail.clone(),
        doc: fs.docs.get(&s.name).cloned(),
    }
}

/// Find where a sub (or package) is defined. `package` narrows the search (and walks parents).
pub fn find_definition(idx: &mut Index, name: &str, package: Option<&str>) -> Vec<Location> {
    let (pkg, sub) = match name.rfind("::") {
        Some(i) => (Some(name[..i].to_string()), name[i + 2..].to_string()),
        None => (package.map(String::from), name.to_string()),
    };
    // A package name itself
    if let Some(m) = idx.modules.get(name).cloned() {
        let summary = idx.symbols_for_file(&m.file).and_then(|f| f.summary.clone());
        return vec![Location { file: m.file, line: 1, name: name.into(), kind: "package".into(), package: name.into(), detail: None, doc: summary }];
    }
    let mut out = vec![];
    if let Some(p) = pkg {
        let mut queue = vec![p];
        let mut seen = std::collections::HashSet::new();
        while let Some(p) = queue.pop() {
            if !seen.insert(p.clone()) || seen.len() > 20 {
                continue;
            }
            // project files declaring the package (handles several packages per file)
            let mut parents = vec![];
            for (file, fs) in &idx.project_files {
                if fs.symbols.iter().any(|s| s.kind == "package" && s.name == p) {
                    for s in fs.symbols.iter().filter(|s| s.package == p && s.name == sub && s.kind != "package") {
                        out.push(loc(file, s, fs));
                    }
                    parents.extend(fs.parents.clone());
                }
            }
            if out.is_empty() {
                if let Some(info) = module_info(idx, &p) {
                    for s in info.symbols.symbols.iter().filter(|s| s.name == sub && s.kind != "package") {
                        out.push(loc(&info.file, s, &info.symbols));
                    }
                    if out.is_empty() {
                        if let Some(doc) = info.symbols.docs.get(&sub) {
                            out.push(Location { file: info.file.clone(), line: 1, name: sub.clone(), kind: "sub".into(), package: p.clone(), detail: None, doc: Some(doc.clone()) });
                        }
                    }
                    parents.extend(info.symbols.parents.clone());
                }
            }
            if !out.is_empty() {
                return out;
            }
            queue.extend(parents);
        }
    }
    // Fall back to any project sub with that name
    for (file, fs) in &idx.project_files {
        for s in fs.symbols.iter().filter(|s| s.name == sub && s.kind != "package") {
            out.push(loc(file, s, fs));
        }
    }
    out
}

#[tauri::command]
pub fn index_find_definition(state: State<'_, IndexState>, name: String, package: Option<String>) -> Vec<Location> {
    find_definition(&mut state.0.write().unwrap(), &name, package.as_deref())
}

/// Workspace symbol search (Go to Symbol) over project files.
#[tauri::command]
pub fn index_workspace_symbols(state: State<'_, IndexState>, query: String, limit: Option<usize>) -> Vec<Location> {
    let idx = state.0.read().unwrap();
    let q = query.to_lowercase();
    let mut out: Vec<Location> = idx
        .project_files
        .iter()
        .flat_map(|(file, fs)| {
            fs.symbols
                .iter()
                .filter(|s| s.kind != "variable" && s.name.to_lowercase().contains(&q))
                .map(move |s| loc(file, s, fs))
        })
        .collect();
    out.sort_by(|a, b| {
        let sa = !a.name.to_lowercase().starts_with(&q);
        let sb = !b.name.to_lowercase().starts_with(&q);
        sa.cmp(&sb).then(a.name.len().cmp(&b.name.len()))
    });
    out.truncate(limit.unwrap_or(200));
    out
}

/// Structure of an (unsaved) buffer for the Structure panel and completion.
#[tauri::command]
pub fn perl_outline(text: String) -> FileSymbols {
    scan_source(&text)
}

/// Symbols importable from a module: @EXPORT (default) and @EXPORT_OK.
#[tauri::command]
pub fn index_module_exports(state: State<'_, IndexState>, names: Vec<String>) -> HashMap<String, (Vec<String>, Vec<String>)> {
    let mut idx = state.0.write().unwrap();
    names
        .into_iter()
        .filter_map(|n| module_info(&mut idx, &n).map(|i| (n, (i.symbols.exports.clone(), i.symbols.export_ok.clone()))))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SRC: &str = r#"package My::Util;
use strict;
use warnings;
use parent -norequire, 'My::Base';
use Exporter 'import';
our @EXPORT_OK = qw(
    trim
    slugify
);
our @EXPORT = qw(hello);
our $DEBUG = 0;
use constant PI => 3.14;
use constant {
    ONE => 1,
    TWO => 2,
};

sub new {
    my ($class, %args) = @_;
    return bless {%args}, $class;
}

sub trim {
    my $s = shift;
    return $s;
}

=head1 NAME

My::Util - handy helpers

=head2 trim($string)

Removes whitespace.

=cut

sub hello { 1 }
1;
__END__
sub not_real {}
"#;

    #[test]
    fn scans_symbols() {
        let fs = scan_source(SRC);
        let names: Vec<_> = fs.symbols.iter().map(|s| (s.kind.as_str(), s.name.as_str())).collect();
        assert!(names.contains(&("package", "My::Util")));
        assert!(names.contains(&("method", "new")));
        assert!(names.contains(&("sub", "trim")));
        assert!(names.contains(&("sub", "hello")));
        assert!(names.contains(&("constant", "PI")));
        assert!(names.contains(&("constant", "TWO")));
        assert!(names.contains(&("variable", "$DEBUG")));
        assert!(!names.iter().any(|(_, n)| *n == "not_real"));
        assert_eq!(fs.export_ok, vec!["trim", "slugify"]);
        assert_eq!(fs.exports, vec!["hello"]);
        assert_eq!(fs.parents, vec!["My::Base"]);
        assert_eq!(fs.summary.as_deref(), Some("My::Util - handy helpers"));
        assert!(fs.docs["trim"].contains("Removes whitespace"));
        let new = fs.symbols.iter().find(|s| s.name == "new").unwrap();
        assert_eq!(new.detail.as_deref(), Some("($class, %args)"));
        assert_eq!(new.line, 18);
        let trim = fs.symbols.iter().find(|s| s.name == "trim").unwrap();
        assert_eq!(trim.detail.as_deref(), Some("($s)"));
    }

    #[test]
    fn discovers_project_and_system_modules() {
        let dir = tempfile::tempdir().unwrap();
        let lib = dir.path().join("lib");
        std::fs::create_dir_all(lib.join("My")).unwrap();
        std::fs::write(lib.join("My/Util.pm"), SRC).unwrap();
        std::fs::write(lib.join("My/Base.pm"), "package My::Base;\nsub greet { my ($self) = @_; }\n1;\n").unwrap();
        std::fs::write(dir.path().join("app.cgi"), "use My::Util;\nsub handler {}\n").unwrap();
        let perl = resolve("").unwrap();
        let info = query(&perl, &[path_str(&lib)]).unwrap();
        let mut idx = Index::build(Some(dir.path()), info.inc);
        assert!(idx.modules["My::Util"].project);
        assert!(idx.modules.contains_key("strict"), "system modules discovered");
        assert!(idx.modules.contains_key("File::Spec"));
        assert_eq!(idx.project_files.len(), 3);
        let d = find_definition(&mut idx, "My::Util::trim", None);
        assert_eq!(d[0].line, 23);
        // inherited lookup through `use parent`
        let d = find_definition(&mut idx, "greet", Some("My::Util"));
        assert_eq!(d.len(), 1, "{d:?}");
        assert!(d[0].file.ends_with("Base.pm"));
        // installed module lookup
        let d = find_definition(&mut idx, "File::Spec", None);
        assert_eq!(d[0].kind, "package");
    }
}
