//! CamelCode backend: a Tauri application exposing Perl tooling to the web UI.
pub mod cgi_server;
pub mod debug;
pub mod fs;
pub mod git;
pub mod lsp;
pub mod net;
pub mod perl;
pub mod plugins;
pub mod run;
pub mod search;
pub mod settings;
pub mod terminal;
pub mod tests;
pub mod updater;
pub mod util;

#[tauri::command]
fn app_info() -> serde_json::Value {
    serde_json::json!({
        "version": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "pathSeparator": std::path::MAIN_SEPARATOR.to_string(),
    })
}

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct LaunchPath {
    pub path: String,
    pub is_dir: bool,
}

/// Turn command-line arguments into absolute paths of existing files and folders.
/// Flags (anything starting with `-`) and paths that don't exist are skipped.
pub fn launch_paths_from<I: IntoIterator<Item = String>>(args: I, cwd: &std::path::Path) -> Vec<LaunchPath> {
    args.into_iter()
        .filter(|a| !a.is_empty() && !a.starts_with('-'))
        .filter_map(|a| {
            let p = std::path::PathBuf::from(&a);
            let p = if p.is_absolute() { p } else { cwd.join(p) };
            let p = dunce_canonical(&p)?;
            Some(LaunchPath { is_dir: p.is_dir(), path: p.to_string_lossy().into_owned() })
        })
        .collect()
}

fn dunce_canonical(p: &std::path::Path) -> Option<std::path::PathBuf> {
    let c = std::fs::canonicalize(p).ok()?;
    // Strip Windows' verbatim prefix (\\?\C:\...) so paths match the rest of the app.
    #[cfg(windows)]
    {
        let s = c.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            if !rest.starts_with("UNC\\") {
                return Some(std::path::PathBuf::from(rest));
            }
        }
    }
    Some(c)
}

/// Files and folders passed on the command line (`camelcode script.pl`).
#[tauri::command]
fn launch_paths() -> Vec<LaunchPath> {
    let cwd = std::env::current_dir().unwrap_or_default();
    launch_paths_from(std::env::args().skip(1), &cwd)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::UpdateState::default())
        .manage(fs::WatchState::default())
        .manage(perl::index::IndexState::default())
        .manage(run::RunState::default())
        .manage(debug::DebugState::default())
        .manage(terminal::TermState::default())
        .manage(cgi_server::ServerState::default())
        .manage(lsp::LspState::default())
        .invoke_handler(tauri::generate_handler![
            app_info,
            launch_paths,
            fs::fs_read_dir,
            fs::fs_read_file,
            fs::fs_write_file,
            fs::fs_exists,
            fs::fs_create_dir,
            fs::fs_rename,
            fs::fs_delete,
            fs::fs_list_files,
            fs::fs_watch,
            settings::app_paths,
            settings::settings_load_global,
            settings::settings_save_global,
            settings::project_read_json,
            settings::project_write_json,
            settings::state_read,
            settings::state_write,
            settings::themes_list,
            plugins::plugins_list,
            plugins::plugin_read_file,
            plugins::plugin_install,
            plugins::plugin_uninstall,
            plugins::plugin_scaffold,
            plugins::plugin_package,
            plugins::plugin_fs,
            plugins::plugin_http,
            updater::update_check,
            updater::update_install,
            perl::detect::perl_detect,
            perl::detect::perl_info,
            perl::check::perl_check,
            perl::tidy::perl_tidy,
            perl::index::index_build,
            perl::index::index_update_file,
            perl::index::index_modules,
            perl::index::index_module_info,
            perl::index::index_missing_modules,
            perl::index::index_find_definition,
            perl::index::index_workspace_symbols,
            perl::index::index_module_exports,
            perl::index::perl_outline,
            run::run_start,
            run::run_stop,
            run::run_write_stdin,
            tests::tests_run,
            tests::tests_discover,
            debug::debug_start,
            debug::debug_request,
            debug::debug_end,
            terminal::term_open,
            terminal::term_write,
            terminal::term_resize,
            terminal::term_close,
            search::search_project,
            search::replace_in_files,
            git::git_status,
            git::git_line_changes,
            git::git_head_content,
            git::git_stage,
            git::git_commit,
            git::git_log,
            cgi_server::cgi_server_start,
            cgi_server::cgi_server_stop,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running CamelCode");
}

#[cfg(test)]
mod launch_tests {
    use super::*;

    #[test]
    fn launch_paths_resolve_files_and_dirs() {
        let dir = std::env::temp_dir().join(format!("camelcode-launch-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("lib")).unwrap();
        std::fs::write(dir.join("script.pl"), "print 1;\n").unwrap();
        let args = ["--flag", "script.pl", "lib", "missing.pl", ""].map(String::from);
        let got = launch_paths_from(args, &dir);
        // Windows: expect plain `C:\...` paths, not the verbatim `\\?\C:\...` form.
        let canon = dunce_canonical(&dir).unwrap();
        assert!(got.iter().all(|p| !p.path.starts_with(r"\\?\")), "{got:?}");
        assert_eq!(
            got,
            vec![
                LaunchPath { path: canon.join("script.pl").to_string_lossy().into(), is_dir: false },
                LaunchPath { path: canon.join("lib").to_string_lossy().into(), is_dir: true },
            ]
        );
        std::fs::remove_dir_all(&dir).ok();
    }
}
