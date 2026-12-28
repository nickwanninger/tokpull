//! The menu bar popover: today and the last 7 days.
//!
//! A left click on the tray icon shows it under the icon. It hides when it
//! loses focus, on Escape, or on a second click.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Rect, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "today";
const WIDTH: f64 = 320.0;
const HEIGHT: f64 = 400.0;
/// Space between the menu bar and the popover, and the least space to a screen edge, in points.
const GAP: f64 = 6.0;
/// A click on the tray icon first takes focus from the popover, which hides it.
/// A show this soon after that hide is the same click, so the popover stays hidden.
const SAME_CLICK: Duration = Duration::from_millis(300);

#[derive(Default)]
pub struct Popover {
    hidden_at: Mutex<Option<Instant>>,
}

/// Create the window hidden at launch, so the first click shows it at once.
pub fn create(app: &AppHandle) -> tauri::Result<()> {
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("tokpull")
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .visible(false)
        .focused(false)
        .build()?;
    app.manage(Popover::default());
    Ok(())
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

pub fn hide(app: &AppHandle) {
    let Some(window) = window(app) else { return };
    if window.is_visible().unwrap_or(false) {
        let _ = window.hide();
        if let Some(state) = app.try_state::<Popover>() {
            *state.hidden_at.lock().unwrap() = Some(Instant::now());
        }
    }
}

/// Center the popover under the tray icon and keep it on the screen.
fn place(window: &WebviewWindow, icon: Rect) {
    let scale = window.scale_factor().unwrap_or(1.0);
    let position = icon.position.to_physical::<f64>(scale);
    let size = icon.size.to_physical::<f64>(scale);
    let Ok(outer) = window.outer_size() else { return };
    let gap = GAP * scale;
    let mut x = position.x + size.width / 2.0 - outer.width as f64 / 2.0;
    let y = position.y + size.height + gap;
    if let Ok(Some(monitor)) = window.app_handle().monitor_from_point(position.x, position.y) {
        let left = monitor.position().x as f64 + gap;
        let right = monitor.position().x as f64 + monitor.size().width as f64 - outer.width as f64 - gap;
        x = x.min(right).max(left);
    }
    let _ = window.set_position(PhysicalPosition::new(x, y));
}

pub fn toggle(app: &AppHandle, icon: Rect) {
    let Some(window) = window(app) else { return };
    if window.is_visible().unwrap_or(false) {
        hide(app);
        return;
    }
    let same_click = app.try_state::<Popover>().is_some_and(|s| s.hidden_at.lock().unwrap().is_some_and(|t| t.elapsed() < SAME_CLICK));
    if same_click {
        return;
    }
    place(&window, icon);
    let _ = window.show();
    let _ = window.set_focus();
    // The page reads the database again: a sync can finish while it is hidden.
    let _ = app.emit_to(LABEL, "popover://shown", ());
}

/// Fit the window height to the page. Width stays fixed.
pub fn resize(app: &AppHandle, height: f64) {
    if let Some(window) = window(app) {
        let _ = window.set_size(tauri::LogicalSize::new(WIDTH, height.clamp(120.0, 800.0)));
    }
}
