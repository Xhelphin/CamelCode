//! Settings, per-project state and user extension folders (themes / plugins).
use crate::util::{err, path_str};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub fn config_dir(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from(".camelcode"));
    let _ = std::fs::create_dir_all(dir.join("themes"));
    let _ = std::fs::create_dir_all(dir.join("plugins"));
    dir
}

fn read_json(path: &Path) -> Value {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Object(Default::default()))
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p).map_err(err)?;
    }
    std::fs::write(path, serde_json::to_string_pretty(value).map_err(err)?).map_err(err)
}

#[derive(Serialize)]
pub struct AppPaths {
    pub config: String,
    pub themes: String,
    pub plugins: String,
    pub resources: String,
}

pub fn resource_perl_dir(app: &AppHandle) -> PathBuf {
    // In a bundle resources live in the resource dir; during `tauri dev`/tests use the source tree.
    if let Ok(dir) = app.path().resource_dir() {
        let p = dir.join("resources").join("perl");
        if p.join("Devel").join("CamelDB.pm").exists() {
            return p;
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("perl")
}

#[tauri::command]
pub fn app_paths(app: AppHandle) -> AppPaths {
    let c = config_dir(&app);
    AppPaths {
        config: path_str(&c),
        themes: path_str(&c.join("themes")),
        plugins: path_str(&c.join("plugins")),
        resources: path_str(&resource_perl_dir(&app)),
    }
}

#[tauri::command]
pub fn settings_load_global(app: AppHandle) -> Value {
    read_json(&config_dir(&app).join("settings.json"))
}

#[tauri::command]
pub fn settings_save_global(app: AppHandle, value: Value) -> Result<(), String> {
    write_json(&config_dir(&app).join("settings.json"), &value)
}

/// Read `<root>/.camelcode/<name>.json` (settings, run configurations, workspace state...).
#[tauri::command]
pub fn project_read_json(root: String, name: String) -> Value {
    read_json(&Path::new(&root).join(".camelcode").join(format!("{name}.json")))
}

#[tauri::command]
pub fn project_write_json(root: String, name: String, value: Value) -> Result<(), String> {
    write_json(&Path::new(&root).join(".camelcode").join(format!("{name}.json")), &value)
}

/// Global key/value state (recent projects, window layout).
#[tauri::command]
pub fn state_read(app: AppHandle) -> Value {
    read_json(&config_dir(&app).join("state.json"))
}

#[tauri::command]
pub fn state_write(app: AppHandle, value: Value) -> Result<(), String> {
    write_json(&config_dir(&app).join("state.json"), &value)
}

/// All user theme files (`<config>/themes/*.json`), returned as parsed JSON with a `file` key.
#[tauri::command]
pub fn themes_list(app: AppHandle) -> Vec<Value> {
    let dir = config_dir(&app).join("themes");
    let mut out = vec![];
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().map(|x| x == "json").unwrap_or(false) {
                let mut v = read_json(&p);
                if let Value::Object(ref mut m) = v {
                    m.insert("file".into(), Value::String(path_str(&p)));
                    out.push(v);
                }
            }
        }
    }
    out
}

/// Plugin manifests from `<config>/plugins/<id>/manifest.json`.
#[tauri::command]
pub fn plugins_list(app: AppHandle) -> Vec<Value> {
    let dir = config_dir(&app).join("plugins");
    let mut out = vec![];
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let manifest = e.path().join("manifest.json");
            if manifest.exists() {
                let mut v = read_json(&manifest);
                if let Value::Object(ref mut m) = v {
                    m.insert("dir".into(), Value::String(path_str(&e.path())));
                    out.push(v);
                }
            }
        }
    }
    out
}

/// Read a file inside a plugin directory (refuses paths escaping it).
#[tauri::command]
pub fn plugin_read_file(app: AppHandle, id: String, file: String) -> Result<String, String> {
    let base = config_dir(&app).join("plugins").join(&id);
    let base = std::fs::canonicalize(&base).map_err(err)?;
    let target = std::fs::canonicalize(base.join(&file)).map_err(err)?;
    if !target.starts_with(&base) {
        return Err("path escapes plugin directory".into());
    }
    std::fs::read_to_string(target).map_err(err)
}
