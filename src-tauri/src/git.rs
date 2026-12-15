//! Thin wrapper around the git command line.
use crate::util::{command, path_str};
use serde::Serialize;
use std::path::Path;

fn git(root: &str, args: &[&str]) -> Result<String, String> {
    let out = command("git").args(args).current_dir(root).output().map_err(|e| format!("git not available: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

#[derive(Serialize, Debug)]
pub struct GitFile {
    pub path: String,
    /// two-letter porcelain code, e.g. " M", "A ", "??"
    pub code: String,
    pub staged: bool,
}

#[derive(Serialize, Debug)]
pub struct GitStatus {
    pub branch: String,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<GitFile>,
}

pub fn parse_status(root: &str, out: &str) -> GitStatus {
    let mut st = GitStatus { branch: String::new(), ahead: 0, behind: 0, files: vec![] };
    let mut parts = out.split('\0').peekable();
    while let Some(entry) = parts.next() {
        if entry.is_empty() {
            continue;
        }
        if let Some(b) = entry.strip_prefix("## ") {
            let (name, rest) = b.split_once("...").map(|(n, r)| (n, r)).unwrap_or((b, ""));
            st.branch = name.trim_start_matches("No commits yet on ").to_string();
            if let Some(i) = rest.find("ahead ") {
                st.ahead = rest[i + 6..].chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0);
            }
            if let Some(i) = rest.find("behind ") {
                st.behind = rest[i + 7..].chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0);
            }
            continue;
        }
        if entry.len() < 4 {
            continue;
        }
        let code = entry[..2].to_string();
        let path = &entry[3..];
        if code.starts_with('R') || code.starts_with('C') {
            parts.next(); // original name
        }
        st.files.push(GitFile {
            path: path_str(&Path::new(root).join(path)),
            staged: !code.starts_with(' ') && !code.starts_with('?'),
            code,
        });
    }
    st
}

#[tauri::command]
pub async fn git_status(root: String) -> Result<GitStatus, String> {
    let out = git(&root, &["status", "--porcelain=v1", "-b", "-z", "-uall"])?;
    Ok(parse_status(&root, &out))
}

#[derive(Serialize, Debug, PartialEq)]
pub struct LineChange {
    pub line: u32,
    pub count: u32,
    /// added | modified | deleted
    pub kind: String,
}

pub fn parse_hunks(diff: &str) -> Vec<LineChange> {
    let mut out = vec![];
    for l in diff.lines().filter(|l| l.starts_with("@@")) {
        // @@ -a,b +c,d @@
        let mut it = l.split_whitespace().skip(1);
        let old = it.next().unwrap_or("-0");
        let new = it.next().unwrap_or("+0");
        let parse = |s: &str| -> (u32, u32) {
            let s = &s[1..];
            match s.split_once(',') {
                Some((a, b)) => (a.parse().unwrap_or(0), b.parse().unwrap_or(0)),
                None => (s.parse().unwrap_or(0), 1),
            }
        };
        let (_, old_n) = parse(old);
        let (new_start, new_n) = parse(new);
        let kind = if old_n == 0 { "added" } else if new_n == 0 { "deleted" } else { "modified" };
        out.push(LineChange { line: new_start.max(1), count: new_n.max(1), kind: kind.into() });
    }
    out
}

#[tauri::command]
pub async fn git_line_changes(root: String, file: String) -> Result<Vec<LineChange>, String> {
    let out = git(&root, &["diff", "-U0", "--no-color", "HEAD", "--", &file])?;
    Ok(parse_hunks(&out))
}

/// Contents of a file at HEAD (for the diff viewer).
#[tauri::command]
pub async fn git_head_content(root: String, file: String) -> Result<String, String> {
    let rel = Path::new(&file).strip_prefix(&root).map(|p| path_str(p)).unwrap_or(file.clone());
    git(&root, &["show", &format!("HEAD:{rel}")])
}

#[tauri::command]
pub async fn git_stage(root: String, files: Vec<String>, stage: bool) -> Result<(), String> {
    let mut args: Vec<&str> = if stage { vec!["add", "--"] } else { vec!["reset", "-q", "HEAD", "--"] };
    args.extend(files.iter().map(|s| s.as_str()));
    git(&root, &args).map(|_| ())
}

#[tauri::command]
pub async fn git_commit(root: String, message: String, amend: bool) -> Result<String, String> {
    let mut args = vec!["commit", "-m", &message];
    if amend {
        args.push("--amend");
    }
    git(&root, &args)
}

#[derive(Serialize)]
pub struct GitLogEntry {
    pub hash: String,
    pub author: String,
    pub date: String,
    pub subject: String,
}

#[tauri::command]
pub async fn git_log(root: String, limit: u32) -> Result<Vec<GitLogEntry>, String> {
    let out = git(&root, &["log", &format!("-{limit}"), "--pretty=format:%h%x1f%an%x1f%ar%x1f%s"])?;
    Ok(out
        .lines()
        .filter_map(|l| {
            let p: Vec<&str> = l.split('\x1f').collect();
            (p.len() == 4).then(|| GitLogEntry { hash: p[0].into(), author: p[1].into(), date: p[2].into(), subject: p[3].into() })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn status_and_hunks() {
        let s = parse_status("/r", "## main...origin/main [ahead 2]\0 M lib/A.pm\0A  new.pl\0?? x.t\0R  b.pl\0a.pl\0");
        assert_eq!(s.branch, "main");
        assert_eq!(s.ahead, 2);
        assert_eq!(s.files.len(), 4);
        assert!(!s.files[0].staged);
        assert!(s.files[1].staged);
        assert_eq!(s.files[3].path, "/r/b.pl");
        let h = parse_hunks("@@ -3,0 +4,2 @@\n+a\n+b\n@@ -10 +12 @@\n-x\n+y\n@@ -20,2 +21,0 @@\n");
        assert_eq!(h[0], LineChange { line: 4, count: 2, kind: "added".into() });
        assert_eq!(h[1].kind, "modified");
        assert_eq!(h[2].kind, "deleted");
    }
}
