//! Find / replace across the project (respects .gitignore).
use crate::util::{err, path_str};
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Deserialize, Clone)]
pub struct SearchQuery {
    pub root: String,
    pub pattern: String,
    #[serde(default)]
    pub regex: bool,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    /// Optional comma separated globs, e.g. "*.pm,*.pl"
    #[serde(default)]
    pub include: String,
    #[serde(default)]
    pub exclude: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct SearchMatch {
    pub file: String,
    pub line: u32,
    pub column: u32,
    pub length: u32,
    pub text: String,
}

fn build_regex(q: &SearchQuery) -> Result<regex::Regex, String> {
    let mut pat = if q.regex { q.pattern.clone() } else { regex::escape(&q.pattern) };
    if q.whole_word {
        pat = format!(r"\b(?:{pat})\b");
    }
    RegexBuilder::new(&pat).case_insensitive(!q.case_sensitive).build().map_err(err)
}

fn walker(q: &SearchQuery) -> Result<ignore::Walk, String> {
    let mut ob = ignore::overrides::OverrideBuilder::new(&q.root);
    for g in q.include.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        ob.add(g).map_err(err)?;
    }
    for g in q.exclude.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        ob.add(&format!("!{g}")).map_err(err)?;
    }
    Ok(ignore::WalkBuilder::new(&q.root).overrides(ob.build().map_err(err)?).build())
}

pub fn search(q: &SearchQuery, limit: usize) -> Result<Vec<SearchMatch>, String> {
    if q.pattern.is_empty() {
        return Ok(vec![]);
    }
    let re = build_regex(q)?;
    let mut out = vec![];
    for entry in walker(q)?.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let Ok(bytes) = std::fs::read(entry.path()) else { continue };
        if bytes.len() > 5_000_000 || bytes.iter().take(8000).any(|&b| b == 0) {
            continue; // binary / huge
        }
        let text = String::from_utf8_lossy(&bytes);
        for (i, line) in text.lines().enumerate() {
            for m in re.find_iter(line) {
                out.push(SearchMatch {
                    file: path_str(entry.path()),
                    line: i as u32 + 1,
                    column: line[..m.start()].chars().count() as u32,
                    length: m.as_str().chars().count() as u32,
                    text: line.chars().take(300).collect(),
                });
                if out.len() >= limit {
                    return Ok(out);
                }
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn search_project(query: SearchQuery) -> Result<Vec<SearchMatch>, String> {
    tauri::async_runtime::spawn_blocking(move || search(&query, 5000)).await.map_err(err)?
}

/// Replace all matches in the given files. Returns the number of replacements.
#[tauri::command]
pub async fn replace_in_files(query: SearchQuery, replacement: String, files: Vec<String>) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let re = build_regex(&query)?;
        let mut count = 0;
        for f in files {
            let bytes = std::fs::read(&f).map_err(err)?;
            let content = crate::fs::decode(&bytes);
            let n = re.find_iter(&content.text).count();
            if n == 0 {
                continue;
            }
            let rep = if query.regex { replacement.clone() } else { replacement.replace('$', "$$") };
            let text = re.replace_all(&content.text, rep.as_str()).to_string();
            std::fs::write(Path::new(&f), crate::fs::encode(&crate::fs::FileContent { text, ..content })).map_err(err)?;
            count += n;
        }
        Ok(count)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn finds_and_filters() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("a.pm"), "sub foo {}\nfoo();\n").unwrap();
        std::fs::write(d.path().join("b.txt"), "foo\n").unwrap();
        let q = SearchQuery { root: path_str(d.path()), pattern: "foo".into(), regex: false, case_sensitive: true, whole_word: true, include: "*.pm".into(), exclude: String::new() };
        let r = search(&q, 100).unwrap();
        assert_eq!(r.len(), 2);
        assert_eq!(r[1].line, 2);
        assert_eq!(r[0].column, 4);
    }
}
