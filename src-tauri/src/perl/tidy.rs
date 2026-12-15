//! Code formatting via perltidy (honours a project .perltidyrc).
use crate::perl::detect::{find_tool, resolve};
use crate::util::{command, err};
use std::io::Write;
use std::process::Stdio;

pub fn tidy(perl: &str, text: &str, project_root: Option<&str>) -> Result<String, String> {
    let perl = resolve(perl).ok_or("No Perl interpreter configured")?;
    let tool = find_tool(&perl, "perltidy").ok_or(
        "perltidy was not found. Install Perl::Tidy (cpan Perl::Tidy) next to your Perl interpreter.",
    )?;
    let mut cmd = command(&perl);
    cmd.arg(if tool.extension().map(|e| e == "bat").unwrap_or(false) { tool.with_extension("") } else { tool });
    cmd.args(["-st", "-se"]);
    if let Some(root) = project_root {
        let rc = std::path::Path::new(root).join(".perltidyrc");
        if rc.exists() {
            cmd.arg(format!("--profile={}", rc.to_string_lossy()));
        }
        cmd.current_dir(root);
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(err)?;
    let mut stdin = child.stdin.take().unwrap();
    let input = text.to_string();
    std::thread::spawn(move || {
        let _ = stdin.write_all(input.as_bytes());
    });
    let out = child.wait_with_output().map_err(err)?;
    if !out.status.success() || out.stdout.is_empty() {
        return Err(format!("perltidy failed: {}", String::from_utf8_lossy(&out.stderr)));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

#[tauri::command]
pub async fn perl_tidy(perl: String, text: String, project_root: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || tidy(&perl, &text, project_root.as_deref()))
        .await
        .map_err(err)?
}
