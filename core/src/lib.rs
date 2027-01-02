//! tokpull core: collect coding agent sessions and build cost and token summaries.
//!
//! The shell calls [`run::run`] for a sync and reads `usage.db` for the dashboard.

pub mod archive;
pub mod benchmarks;
pub mod config;
pub mod database;
pub mod export;
pub mod fsutil;
pub mod models;
pub mod money;
pub mod price_catalog;
pub mod pricing;
pub mod process;
pub mod py;
pub mod records;
pub mod run;
pub mod session_files;
pub mod summary;
pub mod sync;
pub mod time;
pub mod today;
pub mod tools;

pub use config::Config;
pub use run::{run, LogEvent, Mode, Paths, RunOptions, RunReport};

/// The default data folder: `~/Library/Application Support/<identifier>` on macOS.
pub fn default_data_dir(identifier: &str) -> std::path::PathBuf {
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_default();
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support").join(identifier)
    } else {
        std::env::var_os("XDG_DATA_HOME").map(std::path::PathBuf::from).unwrap_or_else(|| home.join(".local/share")).join(identifier)
    }
}

pub const APP_IDENTIFIER: &str = "dev.tokpull.desktop";
