//! Test runner: executes `.t` files and parses their TAP output into a tree.
use crate::perl::detect::resolve;
use crate::util::{command, err, include_args, path_str};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct TestCase {
    pub number: u32,
    pub ok: bool,
    pub name: String,
    pub directive: Option<String>,
    pub diag: Vec<String>,
    pub subtests: Vec<TestCase>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct TestFileResult {
    pub file: String,
    pub passed: bool,
    pub planned: Option<u32>,
    pub tests: Vec<TestCase>,
    pub exit_code: Option<i32>,
    pub stderr: String,
    pub duration_ms: u128,
    pub bail_out: Option<String>,
}

fn parse_level(lines: &[&str], i: &mut usize, indent: usize, planned: &mut Option<u32>, bail: &mut Option<String>) -> Vec<TestCase> {
    let mut tests: Vec<TestCase> = vec![];
    let mut pending_sub: Option<(String, Vec<TestCase>)> = None;
    while *i < lines.len() {
        let raw = lines[*i];
        let ws = raw.len() - raw.trim_start().len();
        let line = raw.trim_start();
        if ws > indent && !line.is_empty() {
            // nested subtest block
            let mut sub_plan = None;
            let subs = parse_level(lines, i, ws, &mut sub_plan, bail);
            let name = pending_sub.take().map(|p| p.0).unwrap_or_default();
            pending_sub = Some((name, subs));
            continue;
        }
        if ws < indent && !line.is_empty() {
            return tests;
        }
        *i += 1;
        if let Some(rest) = line.strip_prefix("1..") {
            *planned = rest.split_whitespace().next().and_then(|n| n.parse().ok());
        } else if let Some(rest) = line.strip_prefix("# Subtest: ") {
            pending_sub = Some((rest.to_string(), vec![]));
        } else if line.starts_with("ok") || line.starts_with("not ok") {
            let ok = line.starts_with("ok");
            let rest = line.trim_start_matches("not ok").trim_start_matches("ok").trim();
            let (num, rest) = match rest.split_once(char::is_whitespace) {
                Some((n, r)) if n.parse::<u32>().is_ok() => (n.parse().unwrap(), r.trim()),
                _ => match rest.parse::<u32>() {
                    Ok(n) => (n, ""),
                    Err(_) => (tests.len() as u32 + 1, rest),
                },
            };
            let rest = rest.trim_start_matches("- ");
            let (name, directive) = match rest.find(" # ") {
                Some(p) => (rest[..p].to_string(), Some(rest[p + 3..].to_string())),
                None => match rest.strip_prefix("# ") {
                    Some(d) => (String::new(), Some(d.to_string())),
                    None => (rest.to_string(), None),
                },
            };
            let mut tc = TestCase { number: num, ok, name, directive, ..Default::default() };
            if let Some((_, subs)) = pending_sub.take() {
                tc.subtests = subs;
            }
            tests.push(tc);
        } else if let Some(d) = line.strip_prefix('#') {
            if let Some(last) = tests.last_mut() {
                last.diag.push(d.trim_start().to_string());
            }
        } else if let Some(r) = line.strip_prefix("Bail out!") {
            *bail = Some(r.trim().to_string());
        }
    }
    tests
}

pub fn parse_tap(output: &str) -> (Option<u32>, Vec<TestCase>, Option<String>) {
    let lines: Vec<&str> = output.lines().collect();
    let mut i = 0;
    let mut planned = None;
    let mut bail = None;
    let tests = parse_level(&lines, &mut i, 0, &mut planned, &mut bail);
    (planned, tests, bail)
}

fn is_todo(t: &TestCase) -> bool {
    t.directive.as_deref().map(|d| d.to_uppercase().starts_with("TODO")).unwrap_or(false)
}

pub fn run_file(perl: &Path, includes: &[String], root: &str, file: &str) -> TestFileResult {
    let start = std::time::Instant::now();
    let mut cmd = command(perl);
    cmd.args(include_args(includes)).arg(file).current_dir(root).env("HARNESS_ACTIVE", "1");
    let out = match cmd.output() {
        Ok(o) => o,
        Err(e) => return TestFileResult { file: file.into(), stderr: e.to_string(), ..Default::default() },
    };
    let stdout = String::from_utf8_lossy(&out.stdout);
    let (planned, tests, bail_out) = parse_tap(&stdout);
    let all_ok = tests.iter().all(|t| t.ok || is_todo(t));
    let count_ok = planned.map(|p| p as usize == tests.len()).unwrap_or(false);
    TestFileResult {
        file: file.into(),
        passed: out.status.success() && all_ok && count_ok && bail_out.is_none(),
        planned,
        tests,
        exit_code: out.status.code(),
        stderr: String::from_utf8_lossy(&out.stderr).to_string(),
        duration_ms: start.elapsed().as_millis(),
        bail_out,
    }
}

#[derive(Deserialize)]
pub struct TestRequest {
    pub perl: String,
    pub includes: Vec<String>,
    pub root: String,
    /// Specific files; empty = every `.t` under `<root>/t` (or the root).
    pub files: Vec<String>,
}

pub fn discover_tests(root: &str) -> Vec<String> {
    let base = Path::new(root).join("t");
    let base = if base.is_dir() { base } else { Path::new(root).to_path_buf() };
    let mut v: Vec<String> = ignore::WalkBuilder::new(base)
        .build()
        .flatten()
        .filter(|e| e.path().extension().map(|x| x == "t").unwrap_or(false))
        .map(|e| path_str(e.path()))
        .collect();
    v.sort();
    v
}

#[tauri::command]
pub async fn tests_run(app: AppHandle, req: TestRequest) -> Result<Vec<TestFileResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let perl = resolve(&req.perl).ok_or("No Perl interpreter configured")?;
        let files = if req.files.is_empty() { discover_tests(&req.root) } else { req.files.clone() };
        let _ = app.emit("test-started", &files);
        let mut results = vec![];
        for f in files {
            let r = run_file(&perl, &req.includes, &req.root, &f);
            let _ = app.emit("test-file-done", &r);
            results.push(r);
        }
        Ok(results)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn tests_discover(root: String) -> Vec<String> {
    discover_tests(&root)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tap_with_subtests() {
        let tap = "ok 1 - loads\nnot ok 2 - adds\n#   Failed test 'adds'\n#   got: 3\n# Subtest: group\n    ok 1 - inner a\n    not ok 2 - inner b # TODO later\n    1..2\nok 3 - group\nok 4 # SKIP no db\n1..4\n";
        let (plan, tests, bail) = parse_tap(tap);
        assert_eq!(plan, Some(4));
        assert!(bail.is_none());
        assert_eq!(tests.len(), 4, "{tests:#?}");
        assert!(!tests[1].ok);
        assert_eq!(tests[1].diag.len(), 2);
        assert_eq!(tests[2].name, "group");
        assert_eq!(tests[2].subtests.len(), 2);
        assert_eq!(tests[2].subtests[1].directive.as_deref(), Some("TODO later"));
        assert_eq!(tests[3].directive.as_deref(), Some("SKIP no db"));
    }

    #[test]
    fn runs_real_test_file() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("t")).unwrap();
        std::fs::write(dir.path().join("t/a.t"), "use Test::More;\nok(1, 'one');\nsubtest s => sub { ok(1) };\ndone_testing;\n").unwrap();
        std::fs::write(dir.path().join("t/b.t"), "use Test::More tests => 1;\nis(1, 2, 'bad');\n").unwrap();
        let root = path_str(dir.path());
        let files = discover_tests(&root);
        assert_eq!(files.len(), 2);
        let perl = resolve("").unwrap();
        let a = run_file(&perl, &[], &root, &files[0]);
        assert!(a.passed, "{a:#?}");
        assert_eq!(a.tests[1].subtests.len(), 1);
        let b = run_file(&perl, &[], &root, &files[1]);
        assert!(!b.passed);
        assert!(!b.tests[0].ok);
    }
}
