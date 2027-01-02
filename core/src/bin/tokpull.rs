//! Command-line access to the core, for tests and scripts.
//!
//! tokpull [--data-dir DIR] [--config FILE] [--summarize-only] [--offline] [--dry-run]
//!         [--sessions DIR] [--database FILE] [--timezone ZONE] [--export-json]
//! tokpull import-yaml FILE   (print the TOML config for a tokpull.yaml file)
//! tokpull compact [--data-dir DIR] [--sessions DIR] [--cold-days N] [--all]
//! tokpull migrate --from DIR [--to DIR] [--data-dir DIR] [--cold-days N] [--all]

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use tokpull_core::{archive, config, run, Config, Mode, Paths, RunOptions};

fn run_compact(mut args: impl Iterator<Item = String>) -> i32 {
    let mut data_dir = tokpull_core::default_data_dir(tokpull_core::APP_IDENTIFIER);
    let mut sessions = None;
    let mut cold_days = archive::DEFAULT_COLD_AGE_DAYS;
    let mut pack_all = false;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--data-dir" => data_dir = PathBuf::from(args.next().expect("--data-dir DIR")),
            "--sessions" => sessions = Some(PathBuf::from(args.next().expect("--sessions DIR"))),
            "--cold-days" => cold_days = args.next().expect("--cold-days N").parse().expect("valid integer"),
            "--all" => pack_all = true,
            other => {
                eprintln!("tokpull compact: unknown argument {other}");
                return 2;
            }
        }
    }
    let sessions = sessions.unwrap_or_else(|| Paths::new(data_dir).sessions);
    let _lock = match run::output_lock(&sessions) {
        Ok(lock) => lock,
        Err(error) => {
            eprintln!("tokpull compact: {error}");
            return 2;
        }
    };
    let cutoff = if pack_all { i128::MAX } else { archive::cutoff_mtime_ns(cold_days) };
    let cancel = AtomicBool::new(false);
    match archive::migrate_sessions(&sessions, &sessions, cutoff, &cancel, &mut |msg| eprintln!("[archive] {msg}")) {
        Ok(stats) => {
            eprintln!(
                "ingested {} loose files ({:.1} MB raw); packed {} files into {} packs ({:.1} MB -> {:.1} MB, {} old packs removed)",
                stats.files_imported,
                stats.raw_bytes as f64 / 1e6,
                stats.compact.files_packed,
                stats.compact.packs_created,
                stats.compact.raw_bytes as f64 / 1e6,
                stats.compact.packed_bytes as f64 / 1e6,
                stats.compact.packs_removed,
            );
            0
        }
        Err(error) => {
            eprintln!("tokpull compact: {error}");
            2
        }
    }
}

fn run_migrate(mut args: impl Iterator<Item = String>) -> i32 {
    let mut data_dir = tokpull_core::default_data_dir(tokpull_core::APP_IDENTIFIER);
    let mut from: Option<PathBuf> = None;
    let mut to: Option<PathBuf> = None;
    let mut cold_days = archive::DEFAULT_COLD_AGE_DAYS;
    let mut pack_all = false;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--from" => from = Some(PathBuf::from(args.next().expect("--from DIR"))),
            "--to" => to = Some(PathBuf::from(args.next().expect("--to DIR"))),
            "--data-dir" => data_dir = PathBuf::from(args.next().expect("--data-dir DIR")),
            "--cold-days" => cold_days = args.next().expect("--cold-days N").parse().expect("valid integer"),
            "--all" => pack_all = true,
            other => {
                eprintln!("tokpull migrate: unknown argument {other}");
                return 2;
            }
        }
    }
    let Some(from) = from else {
        eprintln!("tokpull migrate: --from DIR is required");
        return 2;
    };
    let to = to.unwrap_or_else(|| Paths::new(data_dir).sessions);
    let _lock = match run::output_lock(&to) {
        Ok(lock) => lock,
        Err(error) => {
            eprintln!("tokpull migrate: {error}");
            return 2;
        }
    };
    let cutoff = if pack_all { i128::MAX } else { archive::cutoff_mtime_ns(cold_days) };
    let cancel = AtomicBool::new(false);
    match archive::migrate_sessions(&from, &to, cutoff, &cancel, &mut |msg| eprintln!("[migrate] {msg}")) {
        Ok(stats) => {
            eprintln!(
                "imported {} files ({:.1} MB raw); packed {} files into {} packs ({:.1} MB -> {:.1} MB); hot tier {:.1} MB",
                stats.files_imported,
                stats.raw_bytes as f64 / 1e6,
                stats.compact.files_packed,
                stats.compact.packs_created,
                stats.compact.raw_bytes as f64 / 1e6,
                stats.compact.packed_bytes as f64 / 1e6,
                stats.hot_bytes as f64 / 1e6,
            );
            0
        }
        Err(error) => {
            eprintln!("tokpull migrate: {error}");
            2
        }
    }
}

fn main() {
    let mut args = std::env::args().skip(1);
    let mut data_dir = tokpull_core::default_data_dir(tokpull_core::APP_IDENTIFIER);
    let (mut config_path, mut sessions, mut database, mut timezone) = (None, None, None, None);
    let (mut mode, mut offline, mut dry, mut export_json) = (Mode::Pull, false, false, false);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "import-yaml" => {
                let path = PathBuf::from(args.next().expect("import-yaml FILE"));
                match config::import_yaml(&path).and_then(|c| c.to_toml()) {
                    Ok(text) => print!("{text}"),
                    Err(error) => {
                        eprintln!("tokpull: {error}");
                        std::process::exit(2);
                    }
                }
                return;
            }
            "compact" => std::process::exit(run_compact(args)),
            "migrate" => std::process::exit(run_migrate(args)),
            "--data-dir" => data_dir = PathBuf::from(args.next().expect("--data-dir DIR")),
            "--config" => config_path = Some(PathBuf::from(args.next().expect("--config FILE"))),
            "--sessions" => sessions = Some(PathBuf::from(args.next().expect("--sessions DIR"))),
            "--database" => database = Some(PathBuf::from(args.next().expect("--database FILE"))),
            "--timezone" => timezone = Some(args.next().expect("--timezone ZONE")),
            "--summarize-only" => mode = Mode::SummarizeOnly,
            "--offline" => offline = true,
            "--dry-run" => dry = true,
            "--export-json" => export_json = true,
            "-h" | "--help" => {
                println!("{}", include_str!("tokpull.rs").lines().take(7).map(|l| l.trim_start_matches("//! ")).collect::<Vec<_>>().join("\n"));
                return;
            }
            other => {
                eprintln!("tokpull: unknown argument {other}");
                std::process::exit(2);
            }
        }
    }
    let mut paths = Paths::new(data_dir);
    if let Some(path) = config_path {
        paths.config = path;
    }
    if let Some(path) = sessions {
        paths.sessions = path;
    }
    if let Some(path) = database {
        paths.database = path;
    }
    let mut config = match Config::load(&paths.config) {
        Ok(config) => config,
        Err(error) => {
            eprintln!("tokpull: {error}");
            std::process::exit(2);
        }
    };
    config.sync.offline |= offline;
    config.sync.export_json |= export_json;
    if timezone.is_some() {
        config.timezone = timezone;
    }
    if dry {
        match run::dry_run(&config, &paths) {
            Ok(lines) => lines.iter().for_each(|line| println!("{line}")),
            Err(error) => {
                eprintln!("tokpull: {error}");
                std::process::exit(2);
            }
        }
        return;
    }
    let api_key = std::env::var("ARTIFICIAL_ANALYSIS_API_KEY").ok();
    let options = RunOptions { mode, api_key, cancel: Arc::new(AtomicBool::new(false)) };
    let report = run::run(&config, &paths, &options, &|event| {
        if event.level != run::Level::Detail {
            eprintln!("[{}] {}", event.scope, event.message);
        }
    });
    eprintln!("finished in {} ms", report.duration_ms);
    std::process::exit(report.exit_code);
}
