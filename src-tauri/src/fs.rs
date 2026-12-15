//! File system commands: tree listing, reading/writing with encoding & EOL preservation, watching.
use crate::util::{err, path_str};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

#[derive(Serialize, Clone, Debug)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FileContent {
    pub text: String,
    /// "LF" or "CRLF"
    pub eol: String,
    /// "UTF-8" or "Latin-1"
    pub encoding: String,
}

const HIDDEN: &[&str] = &[".git", "node_modules", ".DS_Store", ".svn", ".hg"];

pub fn list_dir(path: &Path) -> std::io::Result<Vec<DirEntry>> {
    let mut entries: Vec<DirEntry> = std::fs::read_dir(path)?
        .filter_map(|e| e.ok())
        .filter(|e| !HIDDEN.contains(&e.file_name().to_string_lossy().as_ref()))
        .map(|e| {
            let p = e.path();
            DirEntry {
                name: e.file_name().to_string_lossy().to_string(),
                is_dir: p.is_dir(),
                path: path_str(&p),
            }
        })
        .collect();
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

pub fn decode(bytes: &[u8]) -> FileContent {
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let (text, encoding) = match std::str::from_utf8(bytes) {
        Ok(s) => (s.to_string(), "UTF-8"),
        Err(_) => (bytes.iter().map(|&b| b as char).collect(), "Latin-1"),
    };
    let eol = if text.contains("\r\n") { "CRLF" } else { "LF" };
    FileContent {
        text: text.replace("\r\n", "\n"),
        eol: eol.into(),
        encoding: encoding.into(),
    }
}

pub fn encode(content: &FileContent) -> Vec<u8> {
    let text = if content.eol == "CRLF" {
        content.text.replace("\r\n", "\n").replace('\n', "\r\n")
    } else {
        content.text.clone()
    };
    if content.encoding == "Latin-1" && text.chars().all(|c| (c as u32) < 256) {
        text.chars().map(|c| c as u8).collect()
    } else {
        text.into_bytes()
    }
}

#[tauri::command]
pub fn fs_read_dir(path: String) -> Result<Vec<DirEntry>, String> {
    list_dir(Path::new(&path)).map_err(err)
}

#[tauri::command]
pub fn fs_read_file(path: String) -> Result<FileContent, String> {
    let bytes = std::fs::read(&path).map_err(err)?;
    Ok(decode(&bytes))
}

#[tauri::command]
pub fn fs_write_file(path: String, content: FileContent) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(err)?;
    }
    std::fs::write(&path, encode(&content)).map_err(err)
}

#[tauri::command]
pub fn fs_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[tauri::command]
pub fn fs_create_dir(path: String) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(err)
}

#[tauri::command]
pub fn fs_rename(from: String, to: String) -> Result<(), String> {
    std::fs::rename(from, to).map_err(err)
}

#[tauri::command]
pub fn fs_delete(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if p.is_dir() {
        std::fs::remove_dir_all(p).map_err(err)
    } else {
        std::fs::remove_file(p).map_err(err)
    }
}

/// All files under a root, honouring .gitignore (used by Go to File / Search Everywhere).
pub fn walk_files(root: &Path, limit: usize) -> Vec<String> {
    let mut out = vec![];
    for entry in ignore::WalkBuilder::new(root)
        .hidden(true)
        .filter_entry(|e| !HIDDEN.contains(&e.file_name().to_string_lossy().as_ref()))
        .build()
        .flatten()
    {
        if entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            out.push(path_str(entry.path()));
            if out.len() >= limit {
                break;
            }
        }
    }
    out
}

#[tauri::command]
pub async fn fs_list_files(root: String) -> Result<Vec<String>, String> {
    Ok(walk_files(Path::new(&root), 50_000))
}

#[derive(Default)]
pub struct WatchState(pub Mutex<Option<RecommendedWatcher>>);

#[derive(Serialize, Clone)]
struct FsChange {
    paths: Vec<String>,
    kind: String,
}

#[tauri::command]
pub fn fs_watch(app: AppHandle, state: State<'_, WatchState>, root: String) -> Result<(), String> {
    let handle = app.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(ev) = res {
            let paths: Vec<String> = ev
                .paths
                .iter()
                .filter(|p| !p.components().any(|c| c.as_os_str() == ".git"))
                .map(|p| path_str(p))
                .collect();
            if paths.is_empty() {
                return;
            }
            let kind = match ev.kind {
                notify::EventKind::Create(_) => "create",
                notify::EventKind::Remove(_) => "remove",
                notify::EventKind::Modify(notify::event::ModifyKind::Name(_)) => "rename",
                notify::EventKind::Modify(_) => "modify",
                _ => return,
            };
            let _ = handle.emit("fs-changed", FsChange { paths, kind: kind.into() });
        }
    })
    .map_err(err)?;
    watcher
        .watch(&PathBuf::from(&root), RecursiveMode::Recursive)
        .map_err(err)?;
    *state.0.lock().unwrap() = Some(watcher);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn roundtrip_crlf_latin1() {
        let bytes = b"caf\xe9\r\nline2\r\n";
        let c = decode(bytes);
        assert_eq!(c.eol, "CRLF");
        assert_eq!(c.encoding, "Latin-1");
        assert_eq!(c.text, "caf\u{e9}\nline2\n");
        assert_eq!(encode(&c), bytes.to_vec());
    }
    #[test]
    fn utf8_lf() {
        let c = decode("hé\n".as_bytes());
        assert_eq!(c.encoding, "UTF-8");
        assert_eq!(c.eol, "LF");
    }
}
