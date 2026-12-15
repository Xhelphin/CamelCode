//! A tiny local web server that executes CGI scripts with the configured Perl.
use crate::run::{cgi_env, split_cgi_output, CgiRequest};
use crate::util::{command, err, include_args, path_str, shebang_switches};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

#[derive(Deserialize, Clone, Debug)]
pub struct ServerConfig {
    pub perl: String,
    pub includes: Vec<String>,
    pub docroot: String,
    pub port: u16,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

#[derive(Default)]
pub struct ServerState(pub Mutex<Option<Arc<tiny_http::Server>>>);

#[derive(Serialize, Clone)]
struct LogLine {
    method: String,
    url: String,
    status: u16,
    ms: u128,
    stderr: String,
}

fn mime(p: &Path) -> &'static str {
    match p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css",
        "js" | "mjs" => "application/javascript",
        "json" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "txt" | "tt" | "pm" | "pl" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn is_cgi(p: &Path) -> bool {
    matches!(p.extension().and_then(|e| e.to_str()), Some("cgi" | "pl"))
}

/// Map a URL path to (script-or-file, path_info). Rejects traversal outside the docroot.
pub fn resolve_path(docroot: &Path, url_path: &str) -> Option<(PathBuf, String)> {
    let mut cur = docroot.to_path_buf();
    let segs: Vec<&str> = url_path.split('/').filter(|s| !s.is_empty()).collect();
    for (i, seg) in segs.iter().enumerate() {
        let decoded = percent_decode(seg);
        if Path::new(&decoded).components().any(|c| !matches!(c, Component::Normal(_))) {
            return None;
        }
        cur.push(&decoded);
        if cur.is_file() {
            let rest = segs[i + 1..].join("/");
            let info = if rest.is_empty() { String::new() } else { format!("/{rest}") };
            return Some((cur, info));
        }
    }
    if cur.is_dir() {
        for idx in ["index.html", "index.htm", "index.cgi", "index.pl"] {
            if cur.join(idx).is_file() {
                return Some((cur.join(idx), String::new()));
            }
        }
    }
    cur.exists().then_some((cur, String::new()))
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = vec![];
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn header(name: &str, value: &str) -> Option<tiny_http::Header> {
    tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes()).ok()
}

fn handle(cfg: &ServerConfig, mut req: tiny_http::Request) -> (u16, String) {
    let url = req.url().to_string();
    let (path, query) = url.split_once('?').map(|(a, b)| (a.to_string(), b.to_string())).unwrap_or((url.clone(), String::new()));
    let docroot = PathBuf::from(&cfg.docroot);
    let Some((file, path_info)) = resolve_path(&docroot, &path) else {
        let _ = req.respond(tiny_http::Response::from_string("Not found").with_status_code(404));
        return (404, String::new());
    };
    if !is_cgi(&file) {
        if file.is_file() {
            let data = std::fs::read(&file).unwrap_or_default();
            let mut resp = tiny_http::Response::from_data(data);
            if let Some(h) = header("Content-Type", mime(&file)) {
                resp.add_header(h);
            }
            let _ = req.respond(resp);
            return (200, String::new());
        }
        let _ = req.respond(tiny_http::Response::from_string("Not found").with_status_code(404));
        return (404, String::new());
    }
    let mut body = String::new();
    let _ = req.as_reader().read_to_string(&mut body);
    let mut headers = HashMap::new();
    let mut content_type = String::new();
    let mut cookie = String::new();
    for h in req.headers() {
        let k = h.field.as_str().as_str().to_string();
        let v = h.value.as_str().to_string();
        if k.eq_ignore_ascii_case("content-type") {
            content_type = v;
        } else if k.eq_ignore_ascii_case("cookie") {
            cookie = v;
        } else if !k.eq_ignore_ascii_case("content-length") {
            headers.insert(k, v);
        }
    }
    let creq = CgiRequest { method: req.method().as_str().to_string(), query, body: body.clone(), content_type, cookie, path_info, headers, remote_user: String::new() };
    let script = path_str(&file);
    let perl = match crate::perl::detect::resolve(&cfg.perl) {
        Some(p) => p,
        None => {
            let _ = req.respond(tiny_http::Response::from_string("No Perl configured").with_status_code(500));
            return (500, String::new());
        }
    };
    let source = std::fs::read_to_string(&file).unwrap_or_default();
    let mut env = cgi_env(&script, &creq, cfg.port);
    let rel = file.strip_prefix(&docroot).map(|p| format!("/{}", path_str(p))).unwrap_or_default();
    env.insert("SCRIPT_NAME".into(), rel);
    env.insert("DOCUMENT_ROOT".into(), cfg.docroot.clone());
    let child = command(&perl)
        .args(include_args(&cfg.includes))
        .args(shebang_switches(&source))
        .arg(&file)
        .current_dir(file.parent().unwrap_or(&docroot))
        .envs(env)
        .envs(&cfg.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match child {
        Ok(c) => c,
        Err(e) => {
            let _ = req.respond(tiny_http::Response::from_string(e.to_string()).with_status_code(500));
            return (500, String::new());
        }
    };
    if let Some(mut stdin) = child.stdin.take() {
        std::thread::spawn(move || {
            let _ = stdin.write_all(body.as_bytes());
        });
    }
    let out = match child.wait_with_output() {
        Ok(o) => o,
        Err(e) => {
            let _ = req.respond(tiny_http::Response::from_string(e.to_string()).with_status_code(500));
            return (500, String::new());
        }
    };
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    let (mut status, headers, body) = split_cgi_output(&out.stdout);
    if !out.status.success() && out.stdout.is_empty() {
        status = 500;
        let html = format!("<h1>500 Internal Server Error</h1><pre>{}</pre>", stderr.replace('&', "&amp;").replace('<', "&lt;"));
        let mut resp = tiny_http::Response::from_string(html).with_status_code(500);
        if let Some(h) = header("Content-Type", "text/html") {
            resp.add_header(h);
        }
        let _ = req.respond(resp);
        return (status, stderr);
    }
    let mut resp = tiny_http::Response::from_data(body).with_status_code(status);
    for (k, v) in headers {
        if let Some(h) = header(&k, &v) {
            resp.add_header(h);
        }
    }
    let _ = req.respond(resp);
    (status, stderr)
}

#[tauri::command]
pub fn cgi_server_start(app: AppHandle, state: State<'_, ServerState>, config: ServerConfig) -> Result<String, String> {
    if let Some(s) = state.0.lock().unwrap().take() {
        s.unblock();
    }
    let server = Arc::new(tiny_http::Server::http(("127.0.0.1", config.port)).map_err(err)?);
    let port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(config.port);
    let mut cfg = config.clone();
    cfg.port = port;
    let srv = server.clone();
    std::thread::spawn(move || {
        for req in srv.incoming_requests() {
            let cfg = cfg.clone();
            let app = app.clone();
            std::thread::spawn(move || {
                let start = std::time::Instant::now();
                let method = req.method().as_str().to_string();
                let url = req.url().to_string();
                let (status, stderr) = handle(&cfg, req);
                let _ = app.emit("cgi-server-log", LogLine { method, url, status, ms: start.elapsed().as_millis(), stderr });
            });
        }
    });
    *state.0.lock().unwrap() = Some(server);
    Ok(format!("http://127.0.0.1:{port}/"))
}

#[tauri::command]
pub fn cgi_server_stop(state: State<'_, ServerState>) {
    if let Some(s) = state.0.lock().unwrap().take() {
        s.unblock();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_scripts_and_blocks_traversal() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir(d.path().join("cgi-bin")).unwrap();
        std::fs::write(d.path().join("cgi-bin/app.cgi"), "").unwrap();
        std::fs::write(d.path().join("index.html"), "").unwrap();
        let (f, info) = resolve_path(d.path(), "/cgi-bin/app.cgi/users/5").unwrap();
        assert!(f.ends_with("app.cgi"));
        assert_eq!(info, "/users/5");
        let (f, _) = resolve_path(d.path(), "/").unwrap();
        assert!(f.ends_with("index.html"));
        assert!(resolve_path(d.path(), "/../etc/passwd").is_none());
        assert!(resolve_path(d.path(), "/%2e%2e/x").is_none());
        assert_eq!(percent_decode("a%20b+c"), "a b c");
    }
}
