//! The menu bar item. Left click shows the popover (`popover.rs`); right click
//! shows the menu: status, Sync Now, Open, and Quit.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::core::Status;

const TRAY_ID: &str = "tokpull";

pub struct TrayItems {
    status: MenuItem<Wry>,
    sync: MenuItem<Wry>,
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "status", "Not synced yet", false, None::<&str>)?;
    let sync = MenuItem::with_id(app, "sync", "Sync Now", true, Some("CmdOrCtrl+R"))?;
    let open = MenuItem::with_id(app, "open", "Open Dashboard", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit tokpull", true, Some("CmdOrCtrl+Q"))?;
    let menu = Menu::with_items(app, &[&status, &PredefinedMenuItem::separator(app)?, &sync, &open, &PredefinedMenuItem::separator(app)?, &quit])?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(tauri::include_image!("icons/tray.png"))
        .icon_as_template(true)
        .tooltip("tokpull")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = event {
                crate::popover::toggle(tray.app_handle(), rect);
            }
        })
        .on_menu_event(|app, event| match event.id.as_ref() {
            "sync" => {
                if let Some(core) = app.try_state::<std::sync::Arc<crate::core::Core>>() {
                    core.request(tokpull_core::Mode::Pull);
                }
            }
            "open" => crate::show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    app.manage(TrayItems { status, sync });
    Ok(())
}

fn at(stamp: &str) -> String {
    let Some(then) = tokpull_core::time::parse_iso(stamp) else { return stamp.to_string() };
    let local = then.with_timezone(&chrono::Local);
    if local.date_naive() == chrono::Local::now().date_naive() {
        format!("at {}", local.format("%H:%M"))
    } else {
        format!("on {}", local.format("%b %-d, %H:%M"))
    }
}

pub fn refresh(app: &AppHandle, status: &Status) {
    let Some(items) = app.try_state::<TrayItems>() else { return };
    let text = if status.running {
        "Syncing…".to_string()
    } else {
        match (&status.last_report, &status.last_success_at) {
            (Some(report), _) if report.exit_code == 2 => format!("Sync failed: {}", report.error.clone().unwrap_or_default()),
            (Some(report), _) if report.exit_code == 1 => format!("Synced with problems {}", at(&report.finished_at)),
            (_, Some(success)) => format!("Synced {}", at(success)),
            _ => "Not synced yet".into(),
        }
    };
    let _ = items.status.set_text(text);
    let _ = items.sync.set_enabled(!status.running);
}
