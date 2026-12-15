//! Integrated terminal backed by a pseudo-terminal (ConPTY on Windows).
use crate::util::err;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

pub struct Term {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
}

#[derive(Default)]
pub struct TermState {
    terms: Mutex<HashMap<u32, Term>>,
    next: Mutex<u32>,
}

#[derive(Serialize, Clone)]
struct TermOutput {
    id: u32,
    data: String,
}

fn default_shell() -> String {
    if cfg!(windows) {
        std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".into())
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into())
    }
}

#[tauri::command]
pub fn term_open(
    app: AppHandle,
    state: State<'_, TermState>,
    cwd: Option<String>,
    shell: Option<String>,
    cols: u16,
    rows: u16,
    env: Option<HashMap<String, String>>,
) -> Result<u32, String> {
    let pty = native_pty_system();
    let pair = pty.openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(err)?;
    let shell = shell.filter(|s| !s.is_empty()).unwrap_or_else(default_shell);
    let mut cmd = CommandBuilder::new(shell);
    if let Some(c) = cwd.filter(|c| std::path::Path::new(c).is_dir()) {
        cmd.cwd(c);
    }
    cmd.env("TERM", "xterm-256color");
    for (k, v) in env.unwrap_or_default() {
        cmd.env(k, v);
    }
    let child = pair.slave.spawn_command(cmd).map_err(err)?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(err)?;
    let writer = pair.master.take_writer().map_err(err)?;
    let id = {
        let mut n = state.next.lock().unwrap();
        *n += 1;
        *n
    };
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending = vec![];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    let valid = match std::str::from_utf8(&pending) {
                        Ok(_) => pending.len(),
                        Err(e) if e.error_len().is_none() => e.valid_up_to(),
                        Err(_) => pending.len(),
                    };
                    let chunk: Vec<u8> = pending.drain(..valid).collect();
                    let _ = app.emit("term-output", TermOutput { id, data: String::from_utf8_lossy(&chunk).to_string() });
                }
            }
        }
        let _ = app.emit("term-exit", id);
    });
    state.terms.lock().unwrap().insert(id, Term { master: pair.master, writer, child });
    Ok(id)
}

#[tauri::command]
pub fn term_write(state: State<'_, TermState>, id: u32, data: String) -> Result<(), String> {
    if let Some(t) = state.terms.lock().unwrap().get_mut(&id) {
        t.writer.write_all(data.as_bytes()).map_err(err)?;
        t.writer.flush().map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
pub fn term_resize(state: State<'_, TermState>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    if let Some(t) = state.terms.lock().unwrap().get(&id) {
        t.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
pub fn term_close(state: State<'_, TermState>, id: u32) {
    if let Some(mut t) = state.terms.lock().unwrap().remove(&id) {
        let _ = t.child.kill();
    }
}
