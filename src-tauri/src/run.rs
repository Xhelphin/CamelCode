//! Running Perl scripts (plain or with an emulated CGI request), streaming output to the UI.
use crate::perl::detect::resolve;
use crate::util::{command, err, include_args, path_str};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

#[derive(Deserialize, Serialize, Clone, Debug, Default)]
#[serde(default)]
pub struct CgiRequest {
    pub method: String,
    pub query: String,
    pub body: String,
    pub content_type: String,
    pub cookie: String,
    pub path_info: String,
    pub headers: HashMap<String, String>,
    pub remote_user: String,
}

#[derive(Deserialize, Serialize, Clone, Debug, Default)]
#[serde(default)]
pub struct RunConfig {
    pub perl: String,
    pub script: String,
    pub args: Vec<String>,
    pub perl_flags: Vec<String>,
    pub includes: Vec<String>,
    pub cwd: String,
    pub env: HashMap<String, String>,
    /// "script" or "cgi"
    pub mode: String,
    pub cgi: Option<CgiRequest>,
    pub stdin: String,
}

/// Environment for a CGI/1.1 request (RFC 3875).
pub fn cgi_env(script: &str, req: &CgiRequest, server_port: u16) -> HashMap<String, String> {
    let method = if req.method.is_empty() { "GET".to_string() } else { req.method.to_uppercase() };
    let script_name = format!("/{}", Path::new(script).file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default());
    let mut env = HashMap::new();
    let mut set = |k: &str, v: String| {
        env.insert(k.to_string(), v);
    };
    set("GATEWAY_INTERFACE", "CGI/1.1".into());
    set("SERVER_PROTOCOL", "HTTP/1.1".into());
    set("SERVER_SOFTWARE", "CamelCode".into());
    set("SERVER_NAME", "localhost".into());
    set("SERVER_PORT", server_port.to_string());
    set("REMOTE_ADDR", "127.0.0.1".into());
    set("REMOTE_HOST", "localhost".into());
    set("REQUEST_METHOD", method.clone());
    set("QUERY_STRING", req.query.trim_start_matches('?').to_string());
    set("SCRIPT_NAME", script_name.clone());
    set("SCRIPT_FILENAME", script.to_string());
    let uri = if req.query.is_empty() {
        format!("{script_name}{}", req.path_info)
    } else {
        format!("{script_name}{}?{}", req.path_info, req.query.trim_start_matches('?'))
    };
    set("REQUEST_URI", uri);
    set("HTTP_HOST", format!("localhost:{server_port}"));
    if !req.path_info.is_empty() {
        set("PATH_INFO", req.path_info.clone());
    }
    if !req.cookie.is_empty() {
        set("HTTP_COOKIE", req.cookie.clone());
    }
    if !req.remote_user.is_empty() {
        set("REMOTE_USER", req.remote_user.clone());
        set("AUTH_TYPE", "Basic".into());
    }
    if method != "GET" && method != "HEAD" {
        let ct = if req.content_type.is_empty() { "application/x-www-form-urlencoded".to_string() } else { req.content_type.clone() };
        set("CONTENT_TYPE", ct);
        set("CONTENT_LENGTH", req.body.len().to_string());
    }
    for (k, v) in &req.headers {
        let key = format!("HTTP_{}", k.to_uppercase().replace('-', "_"));
        set(&key, v.clone());
    }
    env
}

/// Split raw CGI output into (status, headers, body). Accepts CRLF or LF separators.
pub fn split_cgi_output(raw: &[u8]) -> (u16, Vec<(String, String)>, Vec<u8>) {
    let (head_end, sep_len) = match (find(raw, b"\r\n\r\n"), find(raw, b"\n\n")) {
        (Some(a), Some(b)) if b < a => (b, 2),
        (Some(a), _) => (a, 4),
        (None, Some(b)) => (b, 2),
        (None, None) => return (200, vec![], raw.to_vec()),
    };
    let head = String::from_utf8_lossy(&raw[..head_end]);
    let mut headers = vec![];
    let mut status = 200;
    for line in head.lines() {
        let Some((k, v)) = line.split_once(':') else {
            // Not a header block at all: treat everything as body.
            return (200, vec![], raw.to_vec());
        };
        let (k, v) = (k.trim().to_string(), v.trim().to_string());
        if k.eq_ignore_ascii_case("Status") {
            status = v.split_whitespace().next().and_then(|s| s.parse().ok()).unwrap_or(200);
        } else if k.eq_ignore_ascii_case("Location") && status == 200 {
            status = 302;
            headers.push((k, v));
        } else {
            headers.push((k, v));
        }
    }
    (status, headers, raw[head_end + sep_len..].to_vec())
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// Build the command for a run configuration (shared with the debugger).
pub fn build_command(cfg: &RunConfig, extra_flags: &[String]) -> Result<std::process::Command, String> {
    let perl = resolve(&cfg.perl).ok_or("No Perl interpreter configured. Set one in Settings → Perl.")?;
    let mut cmd = command(&perl);
    let source = std::fs::read_to_string(&cfg.script).unwrap_or_default();
    let mut flags = cfg.perl_flags.clone();
    for f in crate::util::shebang_switches(&source) {
        if !flags.contains(&f) {
            flags.push(f);
        }
    }
    cmd.args(include_args(&cfg.includes)).args(extra_flags).args(&flags).arg(&cfg.script).args(&cfg.args);
    let cwd = if cfg.cwd.is_empty() {
        Path::new(&cfg.script).parent().map(path_str).unwrap_or_default()
    } else {
        cfg.cwd.clone()
    };
    if !cwd.is_empty() {
        cmd.current_dir(cwd);
    }
    if cfg.mode == "cgi" {
        let req = cfg.cgi.clone().unwrap_or_default();
        cmd.envs(cgi_env(&cfg.script, &req, 80));
    }
    cmd.envs(&cfg.env);
    cmd.env("PERL5_CAMELCODE", "1");
    Ok(cmd)
}

pub struct RunProc {
    pub child: Arc<Mutex<Child>>,
    pub stdin: Option<ChildStdin>,
}

#[derive(Default)]
pub struct RunState {
    pub procs: Mutex<HashMap<u32, RunProc>>,
    pub next: Mutex<u32>,
}

#[derive(Serialize, Clone)]
pub struct RunOutput {
    pub id: u32,
    pub stream: String,
    pub data: String,
}

#[derive(Serialize, Clone)]
pub struct RunExit {
    pub id: u32,
    pub code: Option<i32>,
}

pub fn pump<R: Read + Send + 'static>(app: AppHandle, id: u32, stream: &'static str, mut r: R, event: &'static str) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending: Vec<u8> = vec![];
        loop {
            match r.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    // Don't split a UTF-8 sequence across events.
                    let valid = match std::str::from_utf8(&pending) {
                        Ok(_) => pending.len(),
                        Err(e) if e.error_len().is_none() => e.valid_up_to(),
                        Err(_) => pending.len(),
                    };
                    let chunk: Vec<u8> = pending.drain(..valid).collect();
                    let data = String::from_utf8_lossy(&chunk).to_string();
                    let _ = app.emit(event, RunOutput { id, stream: stream.into(), data });
                }
            }
        }
        if !pending.is_empty() {
            let _ = app.emit(event, RunOutput { id, stream: stream.into(), data: String::from_utf8_lossy(&pending).to_string() });
        }
    })
}

/// Spawn a configured process and stream its output on `run-output` / `run-exit`.
pub fn spawn_streaming(app: &AppHandle, state: &RunState, mut cmd: std::process::Command, stdin_data: String) -> Result<u32, String> {
    let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(err)?;
    let id = {
        let mut n = state.next.lock().unwrap();
        *n += 1;
        *n
    };
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let mut stdin = child.stdin.take();
    if !stdin_data.is_empty() {
        if let Some(s) = stdin.as_mut() {
            let _ = s.write_all(stdin_data.as_bytes());
        }
        stdin = None; // close so the script sees EOF (CGI POST bodies)
    }
    let child = Arc::new(Mutex::new(child));
    state.procs.lock().unwrap().insert(id, RunProc { child: child.clone(), stdin });
    let t1 = pump(app.clone(), id, "stdout", stdout, "run-output");
    let t2 = pump(app.clone(), id, "stderr", stderr, "run-output");
    let app2 = app.clone();
    std::thread::spawn(move || {
        let _ = t1.join();
        let _ = t2.join();
        let code = loop {
            if let Ok(Some(status)) = child.lock().unwrap().try_wait() {
                break status.code();
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        };
        let _ = app2.emit("run-exit", RunExit { id, code });
    });
    Ok(id)
}

#[tauri::command]
pub fn run_start(app: AppHandle, state: State<'_, RunState>, config: RunConfig) -> Result<u32, String> {
    let cmd = build_command(&config, &[])?;
    let stdin = if config.mode == "cgi" { config.cgi.as_ref().map(|c| c.body.clone()).unwrap_or_default() } else { config.stdin.clone() };
    spawn_streaming(&app, &state, cmd, stdin)
}

#[tauri::command]
pub fn run_stop(state: State<'_, RunState>, id: u32) -> Result<(), String> {
    if let Some(p) = state.procs.lock().unwrap().get(&id) {
        let _ = p.child.lock().unwrap().kill();
    }
    Ok(())
}

#[tauri::command]
pub fn run_write_stdin(state: State<'_, RunState>, id: u32, data: String) -> Result<(), String> {
    if let Some(p) = state.procs.lock().unwrap().get_mut(&id) {
        if let Some(s) = p.stdin.as_mut() {
            s.write_all(data.as_bytes()).map_err(err)?;
            s.flush().map_err(err)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cgi_env_post() {
        let req = CgiRequest { method: "post".into(), query: "?a=1".into(), body: "x=2".into(), headers: [("User-Agent".to_string(), "t".to_string())].into(), ..Default::default() };
        let env = cgi_env("/srv/cgi-bin/app.cgi", &req, 8080);
        assert_eq!(env["REQUEST_METHOD"], "POST");
        assert_eq!(env["QUERY_STRING"], "a=1");
        assert_eq!(env["CONTENT_LENGTH"], "3");
        assert_eq!(env["SCRIPT_NAME"], "/app.cgi");
        assert_eq!(env["HTTP_USER_AGENT"], "t");
    }

    #[test]
    fn splits_headers() {
        let (s, h, b) = split_cgi_output(b"Content-Type: text/html\r\nStatus: 404 Not Found\r\n\r\n<p>x</p>");
        assert_eq!(s, 404);
        assert_eq!(h, vec![("Content-Type".to_string(), "text/html".to_string())]);
        assert_eq!(b, b"<p>x</p>");
        let (s, _, b) = split_cgi_output(b"Location: /x\n\n");
        assert_eq!(s, 302);
        assert!(b.is_empty());
        let (_, h, b) = split_cgi_output(b"hello world\n\nmore");
        assert!(h.is_empty());
        assert_eq!(b, b"hello world\n\nmore");
    }

    #[test]
    fn runs_real_cgi_script() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("t.cgi");
        std::fs::write(&script, "#!/usr/bin/perl -T\nmy $b = <STDIN>;\nprint \"Content-Type: text/plain\\n\\n$ENV{REQUEST_METHOD} $ENV{QUERY_STRING} $b\";\n").unwrap();
        let cfg = RunConfig {
            script: path_str(&script),
            mode: "cgi".into(),
            cgi: Some(CgiRequest { method: "POST".into(), query: "q=1".into(), body: "name=x".into(), ..Default::default() }),
            ..Default::default()
        };
        let mut cmd = build_command(&cfg, &[]).unwrap();
        let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        child.stdin.take().unwrap().write_all(b"name=x").unwrap();
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let (_, _, body) = split_cgi_output(&out.stdout);
        assert_eq!(String::from_utf8_lossy(&body), "POST q=1 name=x");
    }
}
