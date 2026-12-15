//! Locate Perl interpreters and companion tools on Windows, macOS and Linux.
use crate::util::{command, err, include_args, path_str};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone, Debug)]
pub struct PerlInfo {
    pub path: String,
    pub version: String,
    pub inc: Vec<String>,
    pub perltidy: Option<String>,
    pub perlcritic: Option<String>,
    pub prove: Option<String>,
}

fn candidate_paths() -> Vec<PathBuf> {
    let mut c: Vec<PathBuf> = which::which_all("perl").map(|i| i.collect()).unwrap_or_default();
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_default();
    if cfg!(windows) {
        for p in [
            r"C:\Strawberry\perl\bin\perl.exe",
            r"C:\Perl64\bin\perl.exe",
            r"C:\Perl\bin\perl.exe",
            r"C:\Program Files\Git\usr\bin\perl.exe",
        ] {
            c.push(PathBuf::from(p));
        }
    } else {
        for p in [
            "/usr/bin/perl",
            "/usr/local/bin/perl",
            "/opt/homebrew/bin/perl",
            "/opt/local/bin/perl",
        ] {
            c.push(PathBuf::from(p));
        }
        for base in [home.join("perl5/perlbrew/perls"), home.join(".plenv/versions")] {
            if let Ok(rd) = std::fs::read_dir(&base) {
                for e in rd.flatten() {
                    c.push(e.path().join("bin").join("perl"));
                }
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    c.into_iter()
        .filter(|p| p.is_file())
        .filter(|p| seen.insert(std::fs::canonicalize(p).unwrap_or_else(|_| p.clone())))
        .collect()
}

/// Find a companion script (perltidy, perlcritic, prove) next to the interpreter or on PATH.
pub fn find_tool(perl: &Path, name: &str) -> Option<PathBuf> {
    let mut dirs = vec![];
    if let Some(bin) = perl.parent() {
        dirs.push(bin.to_path_buf());
        // Strawberry Perl keeps CPAN-installed scripts in perl/site/bin
        if let Some(perl_root) = bin.parent() {
            dirs.push(perl_root.join("site").join("bin"));
        }
    }
    for d in dirs {
        for n in [name.to_string(), format!("{name}.bat")] {
            let p = d.join(&n);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    which::which(name).ok()
}

pub fn query(perl: &Path, includes: &[String]) -> Result<PerlInfo, String> {
    let out = command(perl)
        .args(include_args(includes))
        .arg("-e")
        .arg(r#"print sprintf("%vd", $^V), "\n", join("\n", grep { !ref } @INC)"#)
        .output()
        .map_err(err)?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).to_string());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines();
    let version = lines.next().unwrap_or("").to_string();
    let inc = lines.filter(|l| !l.is_empty() && *l != ".").map(String::from).collect();
    Ok(PerlInfo {
        path: path_str(perl),
        version,
        inc,
        perltidy: find_tool(perl, "perltidy").map(|p| path_str(&p)),
        perlcritic: find_tool(perl, "perlcritic").map(|p| path_str(&p)),
        prove: find_tool(perl, "prove").map(|p| path_str(&p)),
    })
}

/// Resolve the interpreter to use: an explicit setting or the first one detected.
pub fn resolve(setting: &str) -> Option<PathBuf> {
    if !setting.trim().is_empty() {
        return Some(PathBuf::from(setting));
    }
    candidate_paths().into_iter().next()
}

#[tauri::command]
pub async fn perl_detect() -> Vec<PerlInfo> {
    candidate_paths().iter().filter_map(|p| query(p, &[]).ok()).collect()
}

#[tauri::command]
pub async fn perl_info(perl: String, includes: Vec<String>) -> Result<PerlInfo, String> {
    let p = resolve(&perl).ok_or("No Perl interpreter found. Set one in Settings → Perl.")?;
    query(&p, &includes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn detects_system_perl() {
        let found = candidate_paths();
        assert!(!found.is_empty(), "expected a perl on this machine");
        let info = query(&found[0], &["/tmp/x".into()]).unwrap();
        assert!(info.version.starts_with("5."));
        assert_eq!(info.inc[0], "/tmp/x");
    }
}
