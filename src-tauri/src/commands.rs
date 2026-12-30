//! Commands the web view calls.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_autostart::ManagerExt;
use tokpull_core::{config, Config, Mode};

use crate::core::{Core, Status};

type CoreState<'a> = State<'a, Arc<Core>>;

#[derive(Serialize)]
pub struct AppInfo {
    version: String,
    paths: tokpull_core::Paths,
    config: Config,
    status: Status,
    has_api_key: bool,
    launch_at_login: bool,
    has_database: bool,
    legacy: Option<Legacy>,
}

/// A tokpull.yaml setup that the app can import once.
#[derive(Serialize, Clone)]
pub struct Legacy {
    config: String,
    sessions: Option<String>,
    sessions_bytes: u64,
}

fn folder_size(path: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(path) else { return 0 };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => folder_size(&entry.path()),
            Ok(kind) if kind.is_file() => entry.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

/// Look for a legacy setup in the usual places, only while the app has no data.
fn find_legacy(core: &Core) -> Option<Legacy> {
    if core.paths.database.exists() || core.paths.sessions.join(".tokpull").exists() {
        return None;
    }
    let home = PathBuf::from(std::env::var_os("HOME")?);
    let candidates = [home.join("dev/tokpull/tokpull.yaml"), home.join("tokpull/tokpull.yaml"), home.join(".config/tokpull/tokpull.yaml")];
    let yaml = candidates.into_iter().find(|p| p.is_file())?;
    legacy_at(&yaml)
}

fn legacy_at(yaml: &Path) -> Option<Legacy> {
    let sessions = yaml.parent()?.join("sessions");
    let has_sessions = sessions.join(".tokpull").is_dir();
    Some(Legacy {
        config: yaml.display().to_string(),
        sessions_bytes: if has_sessions { folder_size(&sessions) } else { 0 },
        sessions: has_sessions.then(|| sessions.display().to_string()),
    })
}

#[tauri::command]
pub fn app_info(app: AppHandle, core: CoreState) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        paths: core.paths.clone(),
        config: core.config.lock().unwrap().clone(),
        status: core.status.lock().unwrap().clone(),
        has_api_key: crate::keychain::get().ok().flatten().is_some(),
        launch_at_login: app.autolaunch().is_enabled().unwrap_or(false),
        has_database: core.paths.database.is_file(),
        legacy: find_legacy(&core),
    }
}

/// Run file I/O on a worker thread. A command without `async` runs on the main thread.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

/// The dashboard database bytes, sent as binary.
#[tauri::command]
pub async fn read_database(core: CoreState<'_>) -> Result<Response, String> {
    let path = core.paths.database.clone();
    blocking(move || std::fs::read(&path).map(Response::new).map_err(|e| e.to_string())).await
}

#[tauri::command]
pub async fn api_prices(core: CoreState<'_>, usage_models: Vec<String>) -> Result<tokpull_core::price_catalog::PriceCatalog, String> {
    let paths = core.paths.clone();
    let config = core.config.lock().unwrap().clone();
    blocking(move || tokpull_core::price_catalog::read(&paths, &config, &usage_models)).await
}

/// The collected files of one session. `sources` are folder names from `session_sources`.
#[tauri::command]
pub async fn session_files(core: CoreState<'_>, sources: Vec<String>, id: String) -> Result<Vec<tokpull_core::session_files::SessionFile>, String> {
    let sessions = core.paths.sessions.clone();
    blocking(move || tokpull_core::session_files::find(&sessions, &sources, &id)).await
}

/// One file that `session_files` returned, sent as binary.
#[tauri::command]
pub async fn read_session_file(core: CoreState<'_>, source: String, path: String) -> Result<Response, String> {
    let sessions = core.paths.sessions.clone();
    blocking(move || tokpull_core::session_files::read(&sessions, &source, &path).map(Response::new)).await
}

/// Today and the last 7 days for the menu bar popover. None before the first sync.
#[tauri::command]
pub async fn today_summary(core: CoreState<'_>) -> Result<Option<tokpull_core::today::Today>, String> {
    let path = core.paths.database.clone();
    blocking(move || if path.is_file() { tokpull_core::today::read(&path, chrono::Utc::now()).map(Some) } else { Ok(None) }).await
}

#[tauri::command]
pub fn sync_status(core: CoreState) -> Status {
    core.status.lock().unwrap().clone()
}

#[tauri::command]
pub fn show_dashboard(app: AppHandle, settings: Option<bool>) {
    if settings == Some(true) {
        let _ = app.emit("config://open-settings", ());
    }
    crate::popover::hide(&app);
    crate::show_main(&app);
}

#[tauri::command]
pub fn hide_popover(app: AppHandle) {
    crate::popover::hide(&app);
}

#[tauri::command]
pub fn resize_popover(app: AppHandle, height: f64) {
    crate::popover::resize(&app, height);
}

#[tauri::command]
pub fn sync_now(core: CoreState, mode: Option<Mode>) {
    core.request(mode.unwrap_or(Mode::Pull));
}

#[tauri::command]
pub fn cancel_sync(core: CoreState) {
    core.cancel();
}

#[tauri::command]
pub fn logs(core: CoreState, limit: Option<usize>, detail: Option<bool>) -> Vec<tokpull_core::LogEvent> {
    core.logs(limit.unwrap_or(500), detail.unwrap_or(false))
}

/// Check a config without saving it. Returns the error text, or nothing.
#[tauri::command]
pub fn validate_config(core: CoreState, config: Config) -> Option<String> {
    config.resolve(&core.paths.data_dir, &core.paths.sessions).err()
}

#[tauri::command]
pub fn save_config(app: AppHandle, core: CoreState, config: Config) -> Result<Config, String> {
    config.save(&core.paths.config, &core.paths.sessions)?;
    *core.config.lock().unwrap() = config.clone();
    core.configured();
    let _ = app.emit("config://updated", &config);
    Ok(config)
}

#[tauri::command]
pub fn config_text(core: CoreState) -> Result<String, String> {
    std::fs::read_to_string(&core.paths.config).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_config_text(app: AppHandle, core: CoreState, text: String) -> Result<Config, String> {
    let config = Config::from_toml(&text)?;
    save_config(app, core, config)
}

#[tauri::command]
pub fn set_api_key(key: Option<String>) -> Result<bool, String> {
    crate::keychain::set(key.as_deref())?;
    Ok(crate::keychain::get()?.is_some())
}

#[tauri::command]
pub fn check_tools(core: CoreState) -> Vec<tokpull_core::tools::ToolStatus> {
    tokpull_core::tools::check(&core.config.lock().unwrap().tools)
}

#[tauri::command]
pub fn dry_run(core: CoreState) -> Result<Vec<String>, String> {
    let config = core.config.lock().unwrap().clone();
    tokpull_core::run::dry_run(&config, &core.paths)
}

#[tauri::command]
pub fn set_launch_at_login(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let manager = app.autolaunch();
    if enabled { manager.enable() } else { manager.disable() }.map_err(|e| e.to_string())?;
    manager.is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reveal_data_dir(core: CoreState) -> Result<(), String> {
    std::process::Command::new("/usr/bin/open").arg(&core.paths.data_dir).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn inspect_legacy(path: String) -> Result<Legacy, String> {
    legacy_at(Path::new(&path)).ok_or_else(|| format!("{path} is not a tokpull.yaml file"))
}

/// One-time import: convert tokpull.yaml, copy the API key from .env into the
/// Keychain, and copy the collected sessions folder. Then rebuild the summary.
#[tauri::command]
pub async fn import_legacy(app: AppHandle, core: CoreState<'_>, config_path: String, copy_sessions: bool) -> Result<Config, String> {
    let core = Arc::clone(&core);
    let yaml = PathBuf::from(&config_path);
    let imported = config::import_yaml(&yaml)?;
    if core.status.lock().unwrap().running {
        return Err("wait for the current sync to finish".into());
    }
    let env = yaml.with_file_name(".env");
    if let Ok(text) = std::fs::read_to_string(&env) {
        for line in text.lines() {
            let line = line.trim().trim_start_matches("export ").trim();
            if let Some(value) = line.strip_prefix("ARTIFICIAL_ANALYSIS_API_KEY") {
                let value = value.trim().trim_start_matches('=').trim().trim_matches(['"', '\'']);
                if !value.is_empty() {
                    crate::keychain::set(Some(value))?;
                }
            }
        }
    }
    let source = yaml.parent().unwrap_or(Path::new(".")).join("sessions");
    if copy_sessions && source.join(".tokpull").is_dir() {
        let target = core.paths.sessions.clone();
        if target.exists() && std::fs::read_dir(&target).map(|mut d| d.next().is_some()).unwrap_or(false) {
            return Err(format!("{} is not empty; the import copies only into an empty folder", target.display()));
        }
        let _ = app.emit("import://progress", "Copying sessions…");
        // ditto keeps modification times, which snapshot selection uses.
        let status = tauri::async_runtime::spawn_blocking(move || {
            std::process::Command::new("/usr/bin/ditto").arg(&source).arg(&target).status()
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!("ditto exited with status {status}"));
        }
        let _ = std::fs::remove_file(core.paths.sessions.join(".tokpull.lock"));
    }
    let saved = save_config(app.clone(), app.state::<Arc<Core>>(), imported)?;
    core.request(Mode::SummarizeOnly);
    Ok(saved)
}

use tauri::Manager;
