//! Command-line access to the core, for tests and scripts.
//!
//! tokpull [--data-dir DIR] [--config FILE] [--summarize-only] [--offline] [--dry-run]
//!         [--sessions DIR] [--database FILE] [--timezone ZONE] [--export-json]
//! tokpull import-yaml FILE   (print the TOML config for a tokpull.yaml file)

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use tokpull_core::{config, run, Config, Mode, Paths, RunOptions};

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
                println!("{}", include_str!("tokpull.rs").lines().take(5).map(|l| l.trim_start_matches("//! ")).collect::<Vec<_>>().join("\n"));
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
