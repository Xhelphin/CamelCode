//! Debugger sessions: launches `perl -d:CamelDB` and speaks JSON lines over a local socket.
use crate::run::{build_command, spawn_streaming, RunConfig, RunState};
use crate::settings::resource_perl_dir;
use crate::util::{err, path_str};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

pub struct Session {
    writer: Mutex<TcpStream>,
    pending: Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>>,
    next_id: AtomicU64,
}

impl Session {
    pub fn request(&self, mut msg: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        msg["id"] = json!(id);
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, tx);
        {
            let mut w = self.writer.lock().unwrap();
            w.write_all(format!("{msg}\n").as_bytes()).map_err(err)?;
            w.flush().map_err(err)?;
        }
        let r = rx.recv_timeout(timeout).map_err(|_| "debugger did not respond".to_string());
        self.pending.lock().unwrap().remove(&id);
        r
    }
}

#[derive(Default)]
pub struct DebugState {
    pub sessions: Mutex<HashMap<u32, Arc<Session>>>,
}

#[derive(Deserialize, Clone)]
pub struct Breakpoint {
    pub line: u32,
    pub condition: Option<String>,
}

#[derive(Deserialize)]
pub struct DebugLaunch {
    pub config: RunConfig,
    /// file → breakpoints
    pub breakpoints: HashMap<String, Vec<Breakpoint>>,
    pub stop_on_entry: bool,
}

fn accept_with_timeout(listener: &TcpListener, timeout: Duration) -> Result<TcpStream, String> {
    listener.set_nonblocking(true).map_err(err)?;
    let start = Instant::now();
    loop {
        match listener.accept() {
            Ok((s, _)) => {
                s.set_nonblocking(false).map_err(err)?;
                return Ok(s);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if start.elapsed() > timeout {
                    return Err("The Perl process did not connect to the debugger (did it fail to compile?)".into());
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// Connect a debugger session: everything except spawning the process (shared with tests).
pub fn attach(
    stream: TcpStream,
    on_event: impl Fn(Value) + Send + 'static,
    breakpoints: &HashMap<String, Vec<Breakpoint>>,
) -> Result<Arc<Session>, String> {
    let reader_stream = stream.try_clone().map_err(err)?;
    let pending: Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>> = Default::default();
    let session = Arc::new(Session { writer: Mutex::new(stream), pending: pending.clone(), next_id: AtomicU64::new(1) });
    let (hello_tx, hello_rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut hello_tx = Some(hello_tx);
        for line in BufReader::new(reader_stream).lines() {
            let Ok(line) = line else { break };
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            if let Some(id) = v.get("id").and_then(|i| i.as_u64()) {
                if let Some(tx) = pending.lock().unwrap().remove(&id) {
                    let _ = tx.send(v);
                }
            } else if v.get("event").and_then(|e| e.as_str()) == Some("hello") {
                if let Some(tx) = hello_tx.take() {
                    let _ = tx.send(v);
                }
            } else {
                on_event(v);
            }
        }
        on_event(json!({"event": "disconnected"}));
    });
    hello_rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "debugger handshake failed".to_string())?;
    for (file, bps) in breakpoints {
        let list: Vec<Value> = bps.iter().map(|b| json!({"line": b.line, "condition": b.condition})).collect();
        session.request(json!({"cmd": "setBreakpoints", "file": file, "breakpoints": list}), Duration::from_secs(5))?;
    }
    session.request(json!({"cmd": "configurationDone"}), Duration::from_secs(5))?;
    Ok(session)
}

#[tauri::command]
pub async fn debug_start(
    app: AppHandle,
    run: State<'_, RunState>,
    dbg: State<'_, DebugState>,
    launch: DebugLaunch,
) -> Result<u32, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(err)?;
    let port = listener.local_addr().map_err(err)?.port();
    let lib = path_str(&resource_perl_dir(&app));
    let mut cmd = build_command(&launch.config, &[format!("-I{lib}"), "-d:CamelDB".into()])?;
    cmd.env("CAMELDB_PORT", port.to_string());
    if launch.stop_on_entry {
        cmd.env("CAMELDB_STOP_ON_ENTRY", "1");
    }
    let stdin = if launch.config.mode == "cgi" {
        launch.config.cgi.as_ref().map(|c| c.body.clone()).unwrap_or_default()
    } else {
        String::new()
    };
    let id = spawn_streaming(&app, &run, cmd, stdin)?;
    let app2 = app.clone();
    let bps = launch.breakpoints.clone();
    let session = tauri::async_runtime::spawn_blocking(move || {
        let stream = accept_with_timeout(&listener, Duration::from_secs(15))?;
        attach(stream, move |mut ev| {
            ev["session"] = json!(id);
            let _ = app2.emit("debug-event", ev);
        }, &bps)
    })
    .await
    .map_err(err)??;
    dbg.sessions.lock().unwrap().insert(id, session);
    Ok(id)
}

/// Send a command (continue, next, stepIn, stepOut, pause, stack, variables, evaluate, setBreakpoints, terminate).
#[tauri::command]
pub async fn debug_request(dbg: State<'_, DebugState>, session: u32, message: Value) -> Result<Value, String> {
    let s = dbg.sessions.lock().unwrap().get(&session).cloned().ok_or("no such debug session")?;
    tauri::async_runtime::spawn_blocking(move || s.request(message, Duration::from_secs(30)))
        .await
        .map_err(err)?
}

#[tauri::command]
pub fn debug_end(dbg: State<'_, DebugState>, session: u32) {
    dbg.sessions.lock().unwrap().remove(&session);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run::RunConfig;
    use std::process::Stdio;

    #[test]
    fn debugger_breakpoint_step_inspect() {
        debugger_session(false);
    }

    /// Without PadWalker lexicals come from scanning the source.
    #[test]
    fn debugger_without_padwalker() {
        debugger_session(true);
    }

    fn has_padwalker() -> bool {
        crate::util::command("perl").args(["-MPadWalker", "-e1"]).output().map(|o| o.status.success()).unwrap_or(false)
    }

    fn debugger_session(no_padwalker: bool) {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("t.pl");
        std::fs::write(
            &script,
            "use strict;\nsub add {\n    my ($a, $b) = @_;\n    return $a + $b;\n}\nmy $x = 20;\nmy $y = add($x, 2);\nprint \"y=$y\\n\";\n",
        )
        .unwrap();
        let script_s = path_str(&script);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let lib = format!("-I{}/resources/perl", env!("CARGO_MANIFEST_DIR"));
        let cfg = RunConfig { script: script_s.clone(), ..Default::default() };
        let mut cmd = build_command(&cfg, &[lib, "-d:CamelDB".into()]).unwrap();
        if no_padwalker {
            cmd.env("CAMELDB_NO_PADWALKER", "1");
        }
        cmd.env("CAMELDB_PORT", port.to_string()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let child = cmd.spawn().unwrap();
        let stream = accept_with_timeout(&listener, Duration::from_secs(10)).unwrap();
        let (tx, rx) = mpsc::channel::<Value>();
        let mut bps = HashMap::new();
        bps.insert(script_s.clone(), vec![Breakpoint { line: 7, condition: None }]);
        let session = attach(stream, move |v| { let _ = tx.send(v); }, &bps).unwrap();
        let t = Duration::from_secs(10);

        let stopped = rx.recv_timeout(t).unwrap();
        assert_eq!(stopped["event"], "stopped");
        assert_eq!(stopped["line"], 7);
        assert_eq!(stopped["reason"], "breakpoint");

        let vars = session.request(json!({"cmd": "variables"}), t).unwrap();
        let locals = vars["scopes"]["locals"].as_array().unwrap();
        assert!(locals.iter().any(|v| v["name"] == "$x" && v["value"] == 20), "{vars}");

        let ev = session.request(json!({"cmd": "evaluate", "expression": "$x + 1"}), t).unwrap();
        assert_eq!(ev["result"]["value"], 21);

        session.request(json!({"cmd": "stepIn"}), t).unwrap();
        let s2 = rx.recv_timeout(t).unwrap();
        assert_eq!(s2["line"], 3);
        assert_eq!(s2["frames"][0]["sub"], "main::add");
        assert_eq!(s2["frames"].as_array().unwrap().len(), 2);
        // Step past `my ($a, $b) = @_;` and look at add()'s own lexicals, not the debugger's.
        session.request(json!({"cmd": "next"}), t).unwrap();
        let s3 = rx.recv_timeout(t).unwrap();
        assert_eq!(s3["line"], 4);
        let vars = session.request(json!({"cmd": "variables"}), t).unwrap();
        let names: Vec<&str> = vars["scopes"]["locals"].as_array().unwrap().iter().filter_map(|v| v["name"].as_str()).collect();
        assert!(names.contains(&"$a") && names.contains(&"$b"), "{vars}");
        let a = vars["scopes"]["locals"].as_array().unwrap().iter().find(|v| v["name"] == "$a").unwrap();
        assert_eq!(a["value"], 20, "{vars}");
        assert!(!names.contains(&"$bps") && !names.contains(&"$hit"), "{vars}");
        // The caller's frame (needs PadWalker).
        if !no_padwalker && has_padwalker() {
            let vars = session.request(json!({"cmd": "variables", "frame": 1}), t).unwrap();
            let locals = vars["scopes"]["locals"].as_array().unwrap();
            assert!(locals.iter().any(|v| v["name"] == "$x" && v["value"] == 20), "{vars}");
        }

        session.request(json!({"cmd": "continue"}), t).unwrap();
        let exited = rx.recv_timeout(t).unwrap();
        assert_eq!(exited["event"], "exited");
        let out = child.wait_with_output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).replace("\r\n", "\n"), "y=22\n");
    }
}
