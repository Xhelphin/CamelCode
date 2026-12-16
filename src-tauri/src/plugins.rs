//! Plugin management: listing, install/uninstall/scaffold/package, and the host-side
//! services that sandboxed plugins reach through the frontend (file access jailed to
//! allowed roots, and HTTPS requests limited to the hosts a plugin declared).
//!
//! The logic lives in plain functions taking the plugins directory so it can be tested
//! without a running app; the `#[tauri::command]` wrappers at the bottom resolve paths.
use crate::settings::{config_dir, read_json};
use crate::util::{err, path_str};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use tauri::AppHandle;

const MAX_PLUGIN_BYTES: u64 = 50 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_HTTP_BYTES: u64 = 5 * 1024 * 1024;

pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 100
        && id.chars().next().map(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).unwrap_or(false)
        && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '_' || c == '-')
        && !id.contains("..")
}

/// Check the parts of a manifest the backend relies on; returns (id, name, version).
pub fn check_manifest(v: &Value) -> Result<(String, String, String), String> {
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).map(|x| x.to_string());
    let id = s("id").ok_or("manifest.json has no \"id\"")?;
    if !valid_id(&id) {
        return Err(format!("invalid plugin id \"{id}\" (use lowercase letters, digits, '.', '_' or '-')"));
    }
    let name = s("name").ok_or("manifest.json has no \"name\"")?;
    let version = s("version").ok_or("manifest.json has no \"version\"")?;
    Ok((id, name, version))
}

fn plugin_dir(plugins: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err(format!("invalid plugin id \"{id}\""));
    }
    Ok(plugins.join(id))
}

pub fn list(plugins: &Path) -> Vec<Value> {
    let mut out = vec![];
    let Ok(rd) = std::fs::read_dir(plugins) else { return out };
    let mut dirs: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    dirs.sort();
    for dir in dirs {
        let name = dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if name.starts_with('.') {
            continue; // in-progress installs
        }
        let manifest = dir.join("manifest.json");
        if !manifest.exists() {
            continue;
        }
        let mut v = read_json(&manifest);
        if let Value::Object(ref mut m) = v {
            m.insert("dir".into(), Value::String(path_str(&dir)));
            // The folder name is what the backend addresses; report it so mismatches show.
            m.insert("folder".into(), Value::String(name));
            let readme = ["README.md", "readme.md", "README.txt", "README"].iter().find(|f| dir.join(f).exists());
            if let Some(r) = readme {
                m.insert("readme".into(), Value::String(r.to_string()));
            }
            out.push(v);
        }
    }
    out
}

/// Read a file inside a plugin directory (refuses paths escaping it).
pub fn read_file(plugins: &Path, id: &str, file: &str) -> Result<String, String> {
    let base = std::fs::canonicalize(plugin_dir(plugins, id)?).map_err(err)?;
    let target = std::fs::canonicalize(base.join(file)).map_err(err)?;
    if !target.starts_with(&base) {
        return Err("path escapes plugin directory".into());
    }
    if std::fs::metadata(&target).map_err(err)?.len() > MAX_FILE_BYTES {
        return Err("file is too large".into());
    }
    std::fs::read_to_string(target).map_err(err)
}

#[derive(Serialize, Debug)]
pub struct InstallResult {
    pub id: String,
    pub name: String,
    pub version: String,
    pub replaced_version: Option<String>,
    pub dir: String,
}

/// Where the manifest lives inside an unpacked plugin: the root, or a single top-level folder
/// (zips made by "compress folder" usually wrap everything in one directory).
fn manifest_root(dir: &Path) -> Option<PathBuf> {
    if dir.join("manifest.json").is_file() {
        return Some(dir.to_path_buf());
    }
    let entries: Vec<PathBuf> = std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).filter(|p| !p.file_name().map(|n| n.to_string_lossy().starts_with("__MACOSX")).unwrap_or(false)).collect();
    if entries.len() == 1 && entries[0].is_dir() && entries[0].join("manifest.json").is_file() {
        return Some(entries[0].clone());
    }
    None
}

fn extract_zip(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let file = std::fs::File::open(zip_path).map_err(err)?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("not a valid zip file: {e}"))?;
    let mut total: u64 = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(err)?;
        // enclosed_name() rejects absolute paths and `..` components (zip-slip).
        let rel = entry.enclosed_name().ok_or_else(|| format!("unsafe path in zip: {}", entry.name()))?;
        if entry.is_symlink() {
            return Err(format!("symlinks are not allowed in plugins: {}", entry.name()));
        }
        let out = dest.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(err)?;
            continue;
        }
        total += entry.size();
        if total > MAX_PLUGIN_BYTES {
            return Err("plugin is larger than 50 MB".into());
        }
        if let Some(p) = out.parent() {
            std::fs::create_dir_all(p).map_err(err)?;
        }
        let mut f = std::fs::File::create(&out).map_err(err)?;
        let mut limited = (&mut entry).take(MAX_PLUGIN_BYTES + 1);
        std::io::copy(&mut limited, &mut f).map_err(err)?;
    }
    Ok(())
}

fn copy_dir(src: &Path, dest: &Path, total: &mut u64) -> Result<(), String> {
    std::fs::create_dir_all(dest).map_err(err)?;
    for e in std::fs::read_dir(src).map_err(err)?.flatten() {
        let ft = e.file_type().map_err(err)?;
        let name = e.file_name();
        if ft.is_symlink() || name == ".git" || name == "node_modules" {
            continue;
        }
        let to = dest.join(&name);
        if ft.is_dir() {
            copy_dir(&e.path(), &to, total)?;
        } else {
            *total += e.metadata().map_err(err)?.len();
            if *total > MAX_PLUGIN_BYTES {
                return Err("plugin is larger than 50 MB".into());
            }
            std::fs::copy(e.path(), to).map_err(err)?;
        }
    }
    Ok(())
}

/// Install a plugin from a `.zip` file or a folder. An existing plugin with the same id is
/// replaced; its version is reported so the UI can say "updated from x to y".
pub fn install(plugins: &Path, source: &Path) -> Result<InstallResult, String> {
    std::fs::create_dir_all(plugins).map_err(err)?;
    let staging = plugins.join(format!(".install-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(err)?;
    let result = (|| {
        if source.is_dir() {
            let mut total = 0;
            copy_dir(source, &staging, &mut total)?;
        } else {
            extract_zip(source, &staging)?;
        }
        let root = manifest_root(&staging).ok_or("no manifest.json found (expected at the top of the zip or folder)")?;
        let manifest = read_json(&root.join("manifest.json"));
        let (id, name, version) = check_manifest(&manifest)?;
        let dest = plugins.join(&id);
        if let (Ok(a), Ok(b)) = (std::fs::canonicalize(source), std::fs::canonicalize(&dest)) {
            if a == b {
                return Err("that plugin is already installed from this folder".into());
            }
        }
        let replaced_version = if dest.exists() {
            let old = read_json(&dest.join("manifest.json"));
            let v = old.get("version").and_then(|v| v.as_str()).map(|s| s.to_string());
            std::fs::remove_dir_all(&dest).map_err(err)?;
            v.or(Some(String::new()))
        } else {
            None
        };
        std::fs::rename(&root, &dest).map_err(err)?;
        Ok(InstallResult { id, name, version, replaced_version, dir: path_str(&dest) })
    })();
    let _ = std::fs::remove_dir_all(&staging);
    result
}

pub fn uninstall(plugins: &Path, id: &str) -> Result<(), String> {
    let dir = plugin_dir(plugins, id)?;
    if !dir.join("manifest.json").exists() {
        return Err(format!("plugin \"{id}\" is not installed"));
    }
    std::fs::remove_dir_all(dir).map_err(err)
}

const SCAFFOLD_MAIN: &str = r#"// CamelCode plugin. See docs/plugins.md for the API (all calls return promises).
// This file runs in a sandbox: no DOM access to the IDE and no network or file access
// except through `api` and the permissions declared in manifest.json.

export async function activate(api) {
  await api.commands.register("hello", async () => {
    const file = await api.editor.activeFile();
    await api.notifications.show(file ? `Hello from __NAME__! You are editing ${file}` : "Hello from __NAME__!");
  });

  // Messages from the panel declared in manifest.json (panel.html).
  await api.panels.onMessage("main", async (msg) => {
    if (msg.type === "camelcode.ready" || msg.type === "refresh") {
      await api.panels.postMessage("main", { type: "file", file: await api.editor.activeFile() });
    }
  });
  await api.events.on("activeFileChanged", async (e) => {
    await api.panels.postMessage("main", { type: "file", file: e.path });
  });
}
"#;

const SCAFFOLD_PANEL: &str = r#"<!doctype html>
<html>
<head>
<style>
  body { font: 13px var(--ui-font); color: var(--c-foreground); background: var(--c-panel-background); margin: 12px; }
  button { font: inherit; }
  .muted { color: var(--c-foregroundMuted); }
</style>
</head>
<body>
  <h3>__NAME__</h3>
  <p>Active file: <span id="file" class="muted">none</span></p>
  <button id="refresh">Refresh</button>
  <script>
    camelcode.onMessage((msg) => {
      if (msg.type === "file") document.getElementById("file").textContent = msg.file || "none";
    });
    document.getElementById("refresh").onclick = () => camelcode.postMessage({ type: "refresh" });
  </script>
</body>
</html>
"#;

/// Create a new plugin skeleton and return its directory.
pub fn scaffold(plugins: &Path, id: &str, name: &str) -> Result<String, String> {
    let dir = plugin_dir(plugins, id)?;
    if dir.exists() {
        return Err(format!("a plugin called \"{id}\" already exists"));
    }
    std::fs::create_dir_all(&dir).map_err(err)?;
    let manifest = json!({
        "id": id,
        "name": name,
        "version": "0.1.0",
        "description": "",
        "author": "",
        "main": "main.js",
        "engines": { "camelcode": "^2.0.0" },
        "permissions": [],
        "contributes": {
            "commands": [{ "id": "hello", "title": format!("{name}: Say Hello") }],
            "menus": [{ "location": "tools", "command": "hello" }],
            "panels": [{ "id": "main", "title": name, "location": "side", "html": "panel.html" }]
        }
    });
    std::fs::write(dir.join("manifest.json"), serde_json::to_string_pretty(&manifest).map_err(err)?).map_err(err)?;
    // The name is pasted into a JS string and HTML: keep it inert in both.
    let js_name: String = name.chars().filter(|c| !matches!(c, '`' | '"' | '\\' | '$' | '\n' | '\r')).collect();
    let html_name = name.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    std::fs::write(dir.join("main.js"), SCAFFOLD_MAIN.replace("__NAME__", &js_name)).map_err(err)?;
    std::fs::write(dir.join("panel.html"), SCAFFOLD_PANEL.replace("__NAME__", &html_name)).map_err(err)?;
    std::fs::write(dir.join("README.md"), format!("# {name}\n\nA CamelCode plugin.\n")).map_err(err)?;
    Ok(path_str(&dir))
}

/// Zip a plugin folder (with the files at the top level) so it can be shared.
pub fn package(plugins: &Path, id: &str, dest: &Path) -> Result<(), String> {
    let dir = plugin_dir(plugins, id)?;
    if !dir.join("manifest.json").exists() {
        return Err(format!("plugin \"{id}\" is not installed"));
    }
    let file = std::fs::File::create(dest).map_err(err)?;
    let mut zw = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    fn add(zw: &mut zip::ZipWriter<std::fs::File>, base: &Path, dir: &Path, opts: zip::write::SimpleFileOptions) -> Result<(), String> {
        let mut entries: Vec<_> = std::fs::read_dir(dir).map_err(err)?.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let ft = e.file_type().map_err(err)?;
            if ft.is_symlink() || e.file_name() == ".git" {
                continue;
            }
            let rel = e.path().strip_prefix(base).map_err(err)?.to_string_lossy().replace('\\', "/");
            if ft.is_dir() {
                zw.add_directory(format!("{rel}/"), opts).map_err(err)?;
                add(zw, base, &e.path(), opts)?;
            } else {
                zw.start_file(rel, opts).map_err(err)?;
                zw.write_all(&std::fs::read(e.path()).map_err(err)?).map_err(err)?;
            }
        }
        Ok(())
    }
    add(&mut zw, &dir, &dir, opts)?;
    zw.finish().map_err(err)?;
    Ok(())
}

// ---------------------------------------------------------------------------- file access

/// Resolve `path` and make sure it lies inside one of `roots`. For paths that don't exist
/// yet (writes), the nearest existing ancestor is resolved instead, so `..` and symlinks
/// cannot be used to step outside.
pub fn jail(path: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("paths containing '..' are not allowed".into());
    }
    let roots: Vec<PathBuf> = roots.iter().filter_map(|r| std::fs::canonicalize(r).ok()).collect();
    let mut existing = path.to_path_buf();
    let mut rest = vec![];
    while !existing.exists() {
        let name = existing.file_name().ok_or("invalid path")?.to_os_string();
        rest.push(name);
        existing = existing.parent().ok_or("invalid path")?.to_path_buf();
    }
    let mut resolved = std::fs::canonicalize(&existing).map_err(err)?;
    for n in rest.into_iter().rev() {
        resolved.push(n);
    }
    if roots.iter().any(|r| resolved.starts_with(r)) {
        Ok(resolved)
    } else {
        Err(format!("{} is outside the folders this plugin may access", path.display()))
    }
}

#[derive(Deserialize)]
pub struct FsRequest {
    pub op: String,
    pub path: String,
    #[serde(default)]
    pub content: Option<String>,
    pub roots: Vec<String>,
}

pub fn fs_op(req: &FsRequest) -> Result<Value, String> {
    let roots: Vec<PathBuf> = req.roots.iter().filter(|r| !r.is_empty()).map(PathBuf::from).collect();
    let p = jail(Path::new(&req.path), &roots)?;
    match req.op.as_str() {
        "exists" => Ok(json!(p.exists())),
        "read" => {
            if std::fs::metadata(&p).map_err(err)?.len() > MAX_FILE_BYTES {
                return Err("file is larger than 10 MB".into());
            }
            Ok(json!(std::fs::read_to_string(&p).map_err(err)?))
        }
        "write" => {
            if let Some(parent) = p.parent() {
                std::fs::create_dir_all(parent).map_err(err)?;
            }
            std::fs::write(&p, req.content.as_deref().unwrap_or("")).map_err(err)?;
            Ok(Value::Null)
        }
        "list" => {
            let mut out = vec![];
            for e in std::fs::read_dir(&p).map_err(err)?.flatten() {
                let dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
                out.push(json!({ "name": e.file_name().to_string_lossy(), "path": path_str(&e.path()), "dir": dir }));
            }
            Ok(Value::Array(out))
        }
        other => Err(format!("unknown file operation \"{other}\"")),
    }
}

// ---------------------------------------------------------------------------- HTTP

/// Only https:// URLs whose host is listed (exactly, or as "*.example.com") are allowed.
pub fn check_url(url: &str, allowed: &[String]) -> Result<url::Url, String> {
    let u = url::Url::parse(url).map_err(|e| format!("invalid URL: {e}"))?;
    if u.scheme() != "https" {
        return Err("only https:// URLs are allowed".into());
    }
    let host = u.host_str().ok_or("URL has no host")?.to_ascii_lowercase();
    let ok = allowed.iter().any(|a| {
        let a = a.trim().to_ascii_lowercase();
        if let Some(suffix) = a.strip_prefix("*.") {
            host.ends_with(&format!(".{suffix}"))
        } else {
            host == a
        }
    });
    if !ok {
        return Err(format!("{host} is not in this plugin's \"network.hosts\" list"));
    }
    Ok(u)
}

#[derive(Deserialize)]
pub struct HttpRequest {
    pub url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    pub allowed_hosts: Vec<String>,
}

#[derive(Serialize)]
pub struct HttpResponse {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body: String,
}

pub fn http(req: &HttpRequest, insecure_tls: bool) -> Result<HttpResponse, String> {
    let url = check_url(&req.url, &req.allowed_hosts)?;
    let agent = crate::net::agent_builder(insecure_tls)
        .timeout(std::time::Duration::from_secs(20))
        // Redirects could lead to hosts the plugin did not declare: hand them back instead.
        .redirects(0)
        .user_agent("CamelCode-plugin")
        .build();
    let method = req.method.clone().unwrap_or_else(|| "GET".into()).to_ascii_uppercase();
    let mut r = agent.request_url(&method, &url);
    for (k, v) in &req.headers {
        if k.eq_ignore_ascii_case("host") || k.eq_ignore_ascii_case("cookie") {
            continue;
        }
        r = r.set(k, v);
    }
    let resp = match if let Some(b) = &req.body { r.send_string(b) } else { r.call() } {
        Ok(resp) => resp,
        Err(ureq::Error::Status(_, resp)) => resp,
        Err(e) => return Err(e.to_string()),
    };
    let status = resp.status();
    let mut headers = BTreeMap::new();
    for name in resp.headers_names() {
        if let Some(v) = resp.header(&name) {
            headers.insert(name.to_ascii_lowercase(), v.to_string());
        }
    }
    let mut body = String::new();
    resp.into_reader().take(MAX_HTTP_BYTES).read_to_string(&mut body).map_err(err)?;
    Ok(HttpResponse { status, headers, body })
}

// ---------------------------------------------------------------------------- commands

fn plugins_dir(app: &AppHandle) -> PathBuf {
    config_dir(app).join("plugins")
}

#[tauri::command]
pub fn plugins_list(app: AppHandle) -> Vec<Value> {
    list(&plugins_dir(&app))
}

#[tauri::command]
pub fn plugin_read_file(app: AppHandle, id: String, file: String) -> Result<String, String> {
    read_file(&plugins_dir(&app), &id, &file)
}

#[tauri::command]
pub fn plugin_install(app: AppHandle, source: String) -> Result<InstallResult, String> {
    install(&plugins_dir(&app), Path::new(&source))
}

#[tauri::command]
pub fn plugin_uninstall(app: AppHandle, id: String) -> Result<(), String> {
    uninstall(&plugins_dir(&app), &id)
}

#[tauri::command]
pub fn plugin_scaffold(app: AppHandle, id: String, name: String) -> Result<String, String> {
    scaffold(&plugins_dir(&app), &id, &name)
}

#[tauri::command]
pub fn plugin_package(app: AppHandle, id: String, dest: String) -> Result<(), String> {
    package(&plugins_dir(&app), &id, Path::new(&dest))
}

#[tauri::command]
pub fn plugin_fs(req: FsRequest) -> Result<Value, String> {
    fs_op(&req)
}

#[tauri::command]
pub async fn plugin_http(app: AppHandle, req: HttpRequest) -> Result<HttpResponse, String> {
    let insecure = crate::net::insecure_tls(&app);
    tauri::async_runtime::spawn_blocking(move || http(&req, insecure)).await.map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_manifest(dir: &Path, id: &str, version: &str) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join("manifest.json"), json!({"id": id, "name": "Test", "version": version}).to_string()).unwrap();
    }

    fn make_zip(path: &Path, files: &[(&str, &str)]) {
        let mut zw = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        let opts = zip::write::SimpleFileOptions::default();
        for (name, content) in files {
            zw.start_file(*name, opts).unwrap();
            zw.write_all(content.as_bytes()).unwrap();
        }
        zw.finish().unwrap();
    }

    #[test]
    fn ids() {
        assert!(valid_id("todo-highlighter"));
        assert!(valid_id("a.b_c"));
        assert!(!valid_id("../x"));
        assert!(!valid_id("Upper"));
        assert!(!valid_id(".hidden"));
        assert!(!valid_id("a..b"));
        assert!(!valid_id(""));
    }

    #[test]
    fn install_from_folder_and_upgrade() {
        let t = tempfile::tempdir().unwrap();
        let plugins = t.path().join("plugins");
        let src = t.path().join("src");
        write_manifest(&src, "demo", "1.0.0");
        std::fs::write(src.join("main.js"), "export function activate(){}").unwrap();
        let r = install(&plugins, &src).unwrap();
        assert_eq!((r.id.as_str(), r.version.as_str(), r.replaced_version), ("demo", "1.0.0", None));
        assert!(plugins.join("demo/main.js").exists());
        write_manifest(&src, "demo", "1.1.0");
        let r = install(&plugins, &src).unwrap();
        assert_eq!(r.replaced_version.as_deref(), Some("1.0.0"));
        assert_eq!(list(&plugins).len(), 1);
        uninstall(&plugins, "demo").unwrap();
        assert!(list(&plugins).is_empty());
    }

    #[test]
    fn install_from_zip_with_wrapper_folder() {
        let t = tempfile::tempdir().unwrap();
        let plugins = t.path().join("plugins");
        let z = t.path().join("p.zip");
        make_zip(&z, &[("my-plugin/manifest.json", r#"{"id":"zipped","name":"Z","version":"2.0.0"}"#), ("my-plugin/main.js", "x")]);
        let r = install(&plugins, &z).unwrap();
        assert_eq!(r.id, "zipped");
        assert!(plugins.join("zipped/main.js").exists());
        // No staging folders left behind.
        assert_eq!(std::fs::read_dir(&plugins).unwrap().count(), 1);
    }

    #[test]
    fn rejects_zip_slip_and_bad_manifests() {
        let t = tempfile::tempdir().unwrap();
        let plugins = t.path().join("plugins");
        let z = t.path().join("evil.zip");
        make_zip(&z, &[("manifest.json", r#"{"id":"evil","name":"E","version":"1"}"#), ("../../outside.txt", "pwned")]);
        assert!(install(&plugins, &z).unwrap_err().contains("unsafe path"));
        assert!(!t.path().join("outside.txt").exists());

        let z2 = t.path().join("badid.zip");
        make_zip(&z2, &[("manifest.json", r#"{"id":"../evil","name":"E","version":"1"}"#)]);
        assert!(install(&plugins, &z2).unwrap_err().contains("invalid plugin id"));

        let z3 = t.path().join("none.zip");
        make_zip(&z3, &[("readme.txt", "hi")]);
        assert!(install(&plugins, &z3).unwrap_err().contains("no manifest.json"));
        assert!(list(&plugins).is_empty());
    }

    #[test]
    fn scaffold_and_package_roundtrip() {
        let t = tempfile::tempdir().unwrap();
        let plugins = t.path().join("plugins");
        let dir = scaffold(&plugins, "hello", "Hello").unwrap();
        let m = read_json(&Path::new(&dir).join("manifest.json"));
        assert_eq!(check_manifest(&m).unwrap().0, "hello");
        assert!(read_file(&plugins, "hello", "main.js").unwrap().contains("activate"));
        assert!(scaffold(&plugins, "hello", "Hello").is_err());
        let z = t.path().join("hello.zip");
        package(&plugins, "hello", &z).unwrap();
        uninstall(&plugins, "hello").unwrap();
        let r = install(&plugins, &z).unwrap();
        assert_eq!(r.id, "hello");
        assert!(plugins.join("hello/panel.html").exists());
    }

    #[test]
    fn read_file_stays_inside_plugin() {
        let t = tempfile::tempdir().unwrap();
        let plugins = t.path().join("plugins");
        write_manifest(&plugins.join("p"), "p", "1");
        std::fs::write(t.path().join("secret.txt"), "s").unwrap();
        assert!(read_file(&plugins, "p", "../../secret.txt").is_err());
        assert!(read_file(&plugins, "../p", "manifest.json").is_err());
        assert!(read_file(&plugins, "p", "manifest.json").is_ok());
    }

    #[test]
    fn fs_jail() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("project");
        std::fs::create_dir_all(root.join("lib")).unwrap();
        std::fs::write(t.path().join("outside.txt"), "x").unwrap();
        let roots = vec![path_str(&root)];
        let req = |op: &str, p: &Path, content: Option<&str>| FsRequest { op: op.into(), path: path_str(p), content: content.map(|s| s.into()), roots: roots.clone() };
        fs_op(&req("write", &root.join("lib/new/file.txt"), Some("hi"))).unwrap();
        assert_eq!(fs_op(&req("read", &root.join("lib/new/file.txt"), None)).unwrap(), json!("hi"));
        assert!(fs_op(&req("read", &t.path().join("outside.txt"), None)).is_err());
        assert!(fs_op(&req("read", &root.join("../outside.txt"), None)).is_err());
        assert!(fs_op(&req("write", &t.path().join("new.txt"), Some("x"))).is_err());
        assert_eq!(fs_op(&req("list", &root, None)).unwrap().as_array().unwrap().len(), 1);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(t.path(), root.join("escape")).unwrap();
            assert!(fs_op(&req("read", &root.join("escape/outside.txt"), None)).is_err());
        }
        // No roots at all: nothing is accessible.
        let none = FsRequest { op: "exists".into(), path: path_str(&root), content: None, roots: vec![] };
        assert!(fs_op(&none).is_err());
    }

    #[test]
    fn url_allowlist() {
        let allowed = vec!["fastapi.metacpan.org".to_string(), "*.example.com".to_string()];
        assert!(check_url("https://fastapi.metacpan.org/v1/module/CGI", &allowed).is_ok());
        assert!(check_url("https://api.example.com/x", &allowed).is_ok());
        assert!(check_url("https://example.com/x", &allowed).is_err());
        assert!(check_url("http://fastapi.metacpan.org/", &allowed).is_err());
        assert!(check_url("https://fastapi.metacpan.org.evil.com/", &allowed).is_err());
        assert!(check_url("https://evil.com/?fastapi.metacpan.org", &allowed).is_err());
        assert!(check_url("file:///etc/passwd", &allowed).is_err());
        assert!(check_url("https://fastapi.metacpan.org/", &[]).is_err());
    }
}
