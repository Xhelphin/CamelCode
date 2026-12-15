//! Syntax checking with `perl -c` (and optional Perl::Critic), parsed into diagnostics.
use crate::perl::detect::{find_tool, resolve};
use crate::util::{command, err, include_args, shebang_switches};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::Path;
use std::process::Stdio;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Diagnostic {
    pub file: String,
    pub line: u32,
    pub column: u32,
    pub severity: String, // error | warning | info
    pub message: String,
    pub source: String,
}

static AT_LINE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"^(?s)(.*?) at (.+?) line (\d+)(?:, (?:near|at) .*)?[.,]?\s*$"#).unwrap());
static INC_LIST: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s*\(@INC (?:entries checked|contains): [^)]*\)").unwrap());
static ERROR_PREFIX: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^(syntax error|Global symbol|Can't |Bareword|Missing|Unmatched|Execution of|Undefined subroutine|Not enough|Too many|Type of arg|Illegal|Unknown|Number found|String found|Scalar found|Array found|Operator or semicolon|Might be a runaway|Search pattern not terminated|Substitution |Transliteration |Unterminated|Bad name|Not a|Experimental .* is not|Can't find string terminator|.* not allowed while strict|Attempt to)").unwrap()
});

/// Join continuation lines (multi-line "near" quotes) into whole messages.
fn messages(output: &str) -> Vec<String> {
    let mut msgs: Vec<String> = vec![];
    for line in output.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let starts_new = msgs.last().map(|m| AT_LINE.is_match(m) && !m.ends_with('"') || m.ends_with('.')).unwrap_or(true);
        if starts_new || line.ends_with("had compilation errors.") || line.ends_with("syntax OK") {
            msgs.push(line.to_string());
        } else if let Some(last) = msgs.last_mut() {
            last.push('\n');
            last.push_str(line);
        }
    }
    msgs
}

pub fn parse_perl_c(output: &str, default_file: &str) -> Vec<Diagnostic> {
    let mut out: Vec<Diagnostic> = vec![];
    for msg in messages(output) {
        if msg.ends_with("syntax OK") || msg.ends_with("had compilation errors.") {
            continue;
        }
        let Some(c) = AT_LINE.captures(&msg) else { continue };
        let text = c.get(1).unwrap().as_str().trim();
        let mut file = c.get(2).unwrap().as_str().to_string();
        if file == "-" {
            file = default_file.to_string();
        }
        let line: u32 = c[3].parse().unwrap_or(1);
        // Consequential noise after a real error
        if text.starts_with("BEGIN failed--compilation aborted") && !out.is_empty() {
            continue;
        }
        let near = msg.find(", near ").map(|i| msg[i + 2..].trim_end_matches('.').to_string());
        let mut message = INC_LIST.replace_all(text, "").to_string();
        if let Some(n) = near {
            message = format!("{message} ({})", n.replace('\n', " ").trim());
        }
        let severity = if ERROR_PREFIX.is_match(text) || text.starts_with("BEGIN failed") {
            "error"
        } else {
            "warning"
        };
        let d = Diagnostic { file, line, column: 0, severity: severity.into(), message, source: "perl".into() };
        if !out.contains(&d) {
            out.push(d);
        }
    }
    out
}

pub fn parse_critic(output: &str, file: &str) -> Vec<Diagnostic> {
    output
        .lines()
        .filter_map(|l| {
            let mut parts = l.splitn(4, ':');
            let line = parts.next()?.parse().ok()?;
            let column = parts.next()?.parse().ok()?;
            let sev: u32 = parts.next()?.parse().ok()?;
            let message = parts.next()?.to_string();
            Some(Diagnostic {
                file: file.to_string(),
                line,
                column,
                severity: if sev >= 4 { "warning" } else { "info" }.into(),
                message,
                source: "perlcritic".into(),
            })
        })
        .collect()
}

#[derive(Deserialize)]
pub struct CheckRequest {
    pub perl: String,
    pub includes: Vec<String>,
    pub file: String,
    pub text: String,
    pub critic: bool,
    pub critic_severity: Option<u32>,
    pub project_root: Option<String>,
}

fn run_with_stdin(mut cmd: std::process::Command, input: &str) -> Result<String, String> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(err)?;
    {
        let mut stdin = child.stdin.take().unwrap();
        let input = input.to_string();
        std::thread::spawn(move || {
            let _ = stdin.write_all(input.as_bytes());
        });
    }
    let out = child.wait_with_output().map_err(err)?;
    Ok(format!(
        "{}{}",
        String::from_utf8_lossy(&out.stderr),
        String::from_utf8_lossy(&out.stdout)
    ))
}

pub fn check(req: &CheckRequest) -> Result<Vec<Diagnostic>, String> {
    let perl = resolve(&req.perl).ok_or("No Perl interpreter configured")?;
    let file_dir = Path::new(&req.file).parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let mut cmd = command(&perl);
    cmd.args(include_args(&req.includes))
        .args(shebang_switches(&req.text))
        .arg("-wc")
        .arg("-");
    if file_dir.is_dir() {
        cmd.current_dir(&file_dir);
    }
    // FindBin / __FILE__ users get the real name through the #line directive.
    let source = format!("#line 1 \"{}\"\n{}", req.file.replace('"', ""), req.text);
    let output = run_with_stdin(cmd, &source)?;
    let mut diags = parse_perl_c(&output, &req.file);

    if req.critic {
        if let Some(critic) = find_tool(&perl, "perlcritic") {
            let mut cmd = if critic.extension().map(|e| e == "bat").unwrap_or(false) {
                let mut c = command(&perl);
                c.arg(critic.with_extension(""));
                c
            } else {
                let mut c = command(&perl);
                c.arg(&critic);
                c
            };
            cmd.arg("--severity")
                .arg(req.critic_severity.unwrap_or(4).to_string())
                .arg("--verbose")
                .arg("%l:%c:%s:%m [%p]%n")
                .arg("-");
            if let Some(root) = &req.project_root {
                cmd.current_dir(root);
            }
            if let Ok(o) = run_with_stdin(cmd, &req.text) {
                diags.extend(parse_critic(&o, &req.file));
            }
        }
    }
    Ok(diags)
}

#[tauri::command]
pub async fn perl_check(req: CheckRequest) -> Result<Vec<Diagnostic>, String> {
    tauri::async_runtime::spawn_blocking(move || check(&req)).await.map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_syntax_error() {
        let out = "syntax error at /a/b.pl line 3, near \"print\"\n/a/b.pl had compilation errors.\n";
        let d = parse_perl_c(out, "/a/b.pl");
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].line, 3);
        assert_eq!(d[0].severity, "error");
        assert!(d[0].message.contains("near \"print\""));
    }

    #[test]
    fn parses_missing_module_and_warning() {
        let out = "\"my\" variable $x masks earlier declaration in same scope at - line 1.\nCan't locate Foo/Bar.pm in @INC (you may need to install the Foo::Bar module) (@INC entries checked: /etc/perl /usr/share/perl5) at /a/b.pl line 4.\nBEGIN failed--compilation aborted at /a/b.pl line 4.\n";
        let d = parse_perl_c(out, "/x.pl");
        assert_eq!(d.len(), 2, "{d:?}");
        assert_eq!(d[0].severity, "warning");
        assert_eq!(d[0].file, "/x.pl");
        assert_eq!(d[1].severity, "error");
        assert!(!d[1].message.contains("/etc/perl"));
    }

    #[test]
    fn multiline_near() {
        let out = "syntax error at /a.pl line 2, near \"1\n  print\"\n/a.pl had compilation errors.\n";
        let d = parse_perl_c(out, "/a.pl");
        assert_eq!(d.len(), 1, "{d:?}");
        assert_eq!(d[0].line, 2);
    }

    #[test]
    fn real_perl_check_uses_includes() {
        let dir = tempfile::tempdir().unwrap();
        let lib = dir.path().join("lib/My");
        std::fs::create_dir_all(&lib).unwrap();
        std::fs::write(lib.join("Mod.pm"), "package My::Mod; sub hi {1} 1;\n").unwrap();
        let file = dir.path().join("x.pl");
        let mut req = CheckRequest {
            perl: String::new(),
            includes: vec![],
            file: file.to_string_lossy().into(),
            text: "use strict;\nuse My::Mod;\nprint 1;\n".into(),
            critic: false,
            critic_severity: None,
            project_root: None,
        };
        let d = check(&req).unwrap();
        assert_eq!(d.len(), 1, "missing module should error: {d:?}");
        assert_eq!(d[0].line, 2);
        req.includes = vec![dir.path().join("lib").to_string_lossy().into()];
        let d = check(&req).unwrap();
        assert!(d.is_empty(), "{d:?}");
        req.text = "use strict;\nmy $x = 1\nprint $x;\n".into();
        let d = check(&req).unwrap();
        assert_eq!(d[0].severity, "error");
        assert_eq!(d[0].file, req.file);
    }
}
