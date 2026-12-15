//! Small cross-platform helpers shared by the backend modules.
use std::path::{Path, PathBuf};
use std::process::Command;

/// Build a `Command` that never pops up a console window on Windows.
pub fn command<S: AsRef<std::ffi::OsStr>>(program: S) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Convert a path to a string with forward slashes (stable across platforms for the UI).
pub fn path_str(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        let s = s.strip_prefix(r"\\?\").map(|x| x.to_string()).unwrap_or(s);
        return s.replace('\\', "/");
    }
    #[cfg(not(windows))]
    s
}

/// Best-effort canonicalisation that does not fail for missing files.
pub fn normalize(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())
}

/// Stringify any error for returning across the IPC boundary.
pub fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// Build the `-I` arguments for a list of include paths.
pub fn include_args(includes: &[String]) -> Vec<String> {
    includes
        .iter()
        .filter(|s| !s.trim().is_empty())
        .map(|s| format!("-I{}", s))
        .collect()
}

/// Shebang switches perl insists are repeated on the command line (e.g. -T, -t).
pub fn shebang_switches(source: &str) -> Vec<String> {
    let first = source.lines().next().unwrap_or("");
    if !first.starts_with("#!") || !first.contains("perl") {
        return vec![];
    }
    let mut out = vec![];
    for tok in first.split_whitespace().skip(1) {
        if tok == "-T" || tok == "-t" {
            out.push(tok.to_string());
        } else if tok.starts_with('-') && !tok.starts_with("--") {
            // bundled switches like -wT
            if tok.contains('T') {
                out.push("-T".into());
            } else if tok.contains('t') {
                out.push("-t".into());
            }
        }
    }
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shebang() {
        assert_eq!(shebang_switches("#!/usr/bin/perl -wT\nprint 1"), vec!["-T"]);
        assert_eq!(shebang_switches("#!/usr/bin/perl -w\n"), Vec::<String>::new());
        assert_eq!(shebang_switches("print 1"), Vec::<String>::new());
    }
}
