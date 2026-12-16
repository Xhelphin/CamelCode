//! Update checks against the GitHub releases, using tauri-plugin-updater.
//!
//! Releases built with the signing key carry `latest.json` and signed installers; an update is
//! installed only if its signature matches the public key in `tauri.conf.json`
//! (`plugins.updater.pubkey`). With no key configured, updates are reported as unavailable.
//!
//! The web UI never talks to the plugin directly (its commands are not in the capabilities):
//! it goes through these two commands, which apply CamelCode's network settings.
use crate::net::insecure_tls;
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct UpdateState(Mutex<Option<Update>>);

#[derive(Serialize)]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

#[derive(Serialize, Clone)]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

fn configured(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .is_some_and(|k| !k.trim().is_empty())
}

fn updater(app: &AppHandle) -> Result<tauri_plugin_updater::Updater, String> {
    let insecure = insecure_tls(app);
    app.updater_builder()
        // The updater's client already trusts the system certificate store.
        .configure_client(move |c| if insecure { c.danger_accept_invalid_certs(true) } else { c })
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

/// Ask the release feed for a newer version. `None` when up to date, or when this build
/// has no update key (development builds, forks).
#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    if !configured(&app) {
        return Ok(None);
    }
    let update = updater(&app)?.check().await.map_err(|e| e.to_string())?;
    let info = update.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    });
    *app.state::<UpdateState>().0.lock().unwrap() = update;
    Ok(info)
}

/// Download, verify and install the update found by the last `update_check`, then restart.
/// Emits `update-progress` while downloading. On Windows the installer closes the app itself.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    let update = app.state::<UpdateState>().0.lock().unwrap().take().ok_or("no update has been found yet")?;
    let mut downloaded = 0u64;
    let progress = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = progress.emit("update-progress", Progress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    app.restart();
}
