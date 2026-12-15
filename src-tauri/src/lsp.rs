//! Optional bridge to an external Perl language server (e.g. PerlNavigator) over stdio.
//! The frontend implements the (small) LSP client; this module only frames messages.
use crate::util::{command, err};
use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct LspState(pub Mutex<Option<(Child, ChildStdin)>>);

pub fn read_message<R: BufRead>(r: &mut R) -> Option<String> {
    let mut len = None;
    loop {
        let mut line = String::new();
        if r.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some(v) = line.strip_prefix("Content-Length:") {
            len = v.trim().parse::<usize>().ok();
        }
    }
    let mut buf = vec![0; len?];
    r.read_exact(&mut buf).ok()?;
    String::from_utf8(buf).ok()
}

pub fn frame(body: &str) -> String {
    format!("Content-Length: {}\r\n\r\n{}", body.len(), body)
}

#[tauri::command]
pub fn lsp_start(app: AppHandle, state: State<'_, LspState>, program: String, args: Vec<String>, cwd: Option<String>) -> Result<(), String> {
    if let Some((mut c, _)) = state.0.lock().unwrap().take() {
        let _ = c.kill();
    }
    let mut cmd = command(&program);
    cmd.args(&args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    if let Some(c) = cwd {
        cmd.current_dir(c);
    }
    let mut child = cmd.spawn().map_err(|e| format!("could not start language server '{program}': {e}"))?;
    let stdout = child.stdout.take().unwrap();
    let stdin = child.stdin.take().unwrap();
    std::thread::spawn(move || {
        let mut r = BufReader::new(stdout);
        while let Some(msg) = read_message(&mut r) {
            if let Ok(v) = serde_json::from_str::<Value>(&msg) {
                let _ = app.emit("lsp-message", v);
            }
        }
        let _ = app.emit("lsp-exit", ());
    });
    *state.0.lock().unwrap() = Some((child, stdin));
    Ok(())
}

#[tauri::command]
pub fn lsp_send(state: State<'_, LspState>, message: Value) -> Result<(), String> {
    let mut g = state.0.lock().unwrap();
    let (_, stdin) = g.as_mut().ok_or("language server not running")?;
    stdin.write_all(frame(&message.to_string()).as_bytes()).map_err(err)?;
    stdin.flush().map_err(err)
}

#[tauri::command]
pub fn lsp_stop(state: State<'_, LspState>) {
    if let Some((mut c, _)) = state.0.lock().unwrap().take() {
        let _ = c.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn framing_roundtrip() {
        let msg = r#"{"jsonrpc":"2.0","id":1}"#;
        let framed = frame(msg) + &frame("{}");
        let mut r = std::io::Cursor::new(framed.into_bytes());
        assert_eq!(read_message(&mut r).as_deref(), Some(msg));
        assert_eq!(read_message(&mut r).as_deref(), Some("{}"));
        assert_eq!(read_message(&mut r), None);
    }
}
