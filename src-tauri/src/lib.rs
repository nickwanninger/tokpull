//! tokpull desktop: a dashboard window, a menu bar item, and a background sync.

mod commands;
mod core;
mod keychain;
mod popover;
mod tray;

use std::sync::Arc;

use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

/// Show the dashboard window and the Dock icon.
pub fn show_main(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let core = core::Core::new(app.handle().clone(), tokpull_core::Paths::new(data_dir)).map_err(|e| e.to_string())?;
            app.manage(Arc::clone(&core));
            tray::create(app.handle())?;
            popover::create(app.handle())?;
            core.start();
            // A login launch starts in the menu bar only.
            if std::env::args().any(|arg| arg == "--hidden") {
                #[cfg(target_os = "macos")]
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            } else {
                show_main(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps the app in the menu bar; syncs continue.
            match (window.label(), event) {
                (popover::LABEL, WindowEvent::Focused(false)) => popover::hide(window.app_handle()),
                (popover::LABEL, WindowEvent::CloseRequested { api, .. }) => {
                    api.prevent_close();
                    popover::hide(window.app_handle());
                }
                (_, WindowEvent::CloseRequested { api, .. }) => {
                    api.prevent_close();
                    let _ = window.hide();
                    #[cfg(target_os = "macos")]
                    let _ = window.app_handle().set_activation_policy(tauri::ActivationPolicy::Accessory);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::read_database,
            commands::api_prices,
            commands::session_files,
            commands::read_session_file,
            commands::today_summary,
            commands::sync_status,
            commands::show_dashboard,
            commands::hide_popover,
            commands::resize_popover,
            commands::sync_now,
            commands::cancel_sync,
            commands::logs,
            commands::validate_config,
            commands::save_config,
            commands::config_text,
            commands::save_config_text,
            commands::set_api_key,
            commands::check_tools,
            commands::dry_run,
            commands::set_launch_at_login,
            commands::reveal_data_dir,
            commands::inspect_legacy,
            commands::import_legacy,
        ])
        .build(tauri::generate_context!())
        .expect("build the tokpull app")
        .run(|app, event| match event {
            // Clicking the Dock icon shows the window again.
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => show_main(app),
            RunEvent::ExitRequested { .. } | RunEvent::Exit => {
                if let Some(core) = app.try_state::<Arc<core::Core>>() {
                    core.shutdown();
                }
            }
            _ => {}
        });
}
