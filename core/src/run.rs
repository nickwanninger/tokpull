//! One sync: pull each source into the compressed archive, compact cold files
//! into solid packs, then rebuild the summary and the dashboard database.

use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::archive::{cutoff_mtime_ns, Archive, PutOutcome, DEFAULT_COLD_AGE_DAYS};
use crate::config::{Config, Resolved, Source};
use crate::process;

/// Where the app keeps its files.
#[derive(Clone, Debug, Serialize)]
pub struct Paths {
    pub data_dir: PathBuf,
    pub config: PathBuf,
    pub sessions: PathBuf,
    pub database: PathBuf,
    pub logs: PathBuf,
}

impl Paths {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            config: data_dir.join("config.toml"),
            sessions: data_dir.join("sessions"),
            database: data_dir.join("usage.db"),
            logs: data_dir.join("logs"),
            data_dir,
        }
    }

    pub fn cache(&self, name: &str) -> PathBuf {
        self.sessions.join(".tokpull").join(name)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Pull,
    SummarizeOnly,
    ReloadBenchmarks,
}

pub struct RunOptions {
    pub mode: Mode,
    pub api_key: Option<String>,
    pub cancel: Arc<AtomicBool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Detail,
    Info,
    Warn,
    Error,
}

#[derive(Clone, Debug, Serialize)]
pub struct LogEvent {
    pub time: String,
    pub level: Level,
    pub scope: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SourceReport {
    pub name: String,
    pub ok: bool,
    pub skipped: bool,
    pub error: Option<String>,
    pub duration_ms: u64,
    pub changed_files: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SummaryStats {
    pub files_scanned: u64,
    pub recorded_cost_usd: f64,
    pub priced_estimate_usd: f64,
    pub total_cost_usd: Option<f64>,
    pub issue_sessions: u64,
    pub parse_error_files: u64,
    pub sessions: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RunReport {
    pub mode: Mode,
    pub started_at: String,
    pub finished_at: String,
    pub duration_ms: u64,
    /// 0 success, 1 a source failed or records could not be read, 2 setup error, 130 cancelled.
    pub exit_code: i32,
    pub cancelled: bool,
    pub error: Option<String>,
    pub sources: Vec<SourceReport>,
    pub warnings: Vec<String>,
    pub summary: Option<SummaryStats>,
}

struct Logger<'a> {
    sink: &'a (dyn Fn(LogEvent) + Sync),
    warnings: std::sync::Mutex<Vec<String>>,
}

impl Logger<'_> {
    fn emit(&self, level: Level, scope: &str, message: impl Into<String>) {
        let message = message.into();
        if level == Level::Warn {
            self.warnings.lock().unwrap().push(format!("[{scope}] {message}"));
        }
        (self.sink)(LogEvent { time: crate::time::now_iso(), level, scope: scope.into(), message });
    }
}

/// An exclusive lock on the collection folder. Released on drop.
pub struct OutputLock(#[allow(dead_code)] File);

pub fn output_lock(sessions: &Path) -> Result<OutputLock, String> {
    std::fs::create_dir_all(sessions).map_err(|error| error.to_string())?;
    let file = File::options()
        .create(true)
        .append(true)
        .open(sessions.join(".tokpull.lock"))
        .map_err(|error| error.to_string())?;
    // SAFETY: flock on a valid descriptor owned by `file`.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(format!("another sync uses {}", sessions.display()));
    }
    Ok(OutputLock(file))
}

fn ssh_args(source: &Source) -> Vec<String> {
    // ConnectTimeout only limits the connect step. The keepalive makes ssh exit after
    // about 60 s of silence (for example, when the Mac sleeps mid-transfer).
    let mut args: Vec<String> = [
        "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4", "-p",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    args.push(source.port.to_string());
    if let Some(identity) = &source.identity_file {
        args.push("-i".into());
        args.push(identity.clone());
    }
    args
}

struct Tools {
    ssh: Option<PathBuf>,
    path_env: std::ffi::OsString,
}

impl Tools {
    fn command(&self, program: &Path) -> Command {
        let mut command = Command::new(program);
        command.env("PATH", &self.path_env);
        command
    }
}

fn remote_home(source: &Source, tools: &Tools, cancel: &AtomicBool) -> Result<String, String> {
    let ssh = tools.ssh.as_deref().ok_or("ssh is required for remote sources")?;
    let mut command = tools.command(ssh);
    command.args(ssh_args(source)).arg(source.ssh_target().unwrap()).arg(r#"printf '%s\n' "$HOME""#);
    let output = process::run(command, Some(Duration::from_secs(30)), cancel, None, &mut |_| {}).map_err(|e| format!("ssh {e}"))?;
    if output.status != 0 {
        return Err(format!("ssh exited with status {}: {}", output.status, output.stderr.trim()));
    }
    let home = String::from_utf8_lossy(&output.stdout).trim_end_matches('\n').to_string();
    if !home.starts_with('/') || home.contains('\n') || home.contains('\0') {
        return Err("SSH did not report an absolute home folder".into());
    }
    Ok(home)
}

fn now_ns() -> i128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as i128)
        .unwrap_or(0)
}

fn pull_source(
    source: &Source,
    archive: &Archive,
    tools: &Tools,
    homes: &mut HashMap<String, String>,
    log: &Logger,
    cancel: &AtomicBool,
) -> Result<usize, String> {
    let sessions = archive.sessions_dir();
    let destination = sessions.join(&source.name);
    if std::fs::symlink_metadata(&destination).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        return Err("destination must not be a symlink".into());
    }
    archive.check_and_set_origin(&source.name, &source.origin())?;

    // If legacy loose files exist for this source and have not been indexed yet, ingest them once.
    if destination.is_dir() && archive.known_files(&source.name)?.is_empty() {
        let (ingested, _) = archive.ingest_loose_files(Some(&source.name), cancel)?;
        if ingested > 0 {
            log.emit(Level::Info, &source.name, format!("indexed {ingested} existing files into archive"));
        }
    }

    if source.host.is_none() {
        let exists = if source.is_database() {
            Path::new(&source.path).is_file()
        } else {
            source.roots().iter().any(|(_, p)| Path::new(p).is_dir())
        };
        if !exists {
            return Err(format!("source path does not exist: {}", source.path));
        }
    }

    log.emit(Level::Info, &source.name, format!("{} -> archive", source.path));

    if source.is_database() {
        let mut transfer = source.clone();
        if source.host.is_some() && source.path.starts_with("~/") {
            let key = format!("{:?}|{:?}|{}|{:?}", source.host, source.user, source.port, source.identity_file);
            if !homes.contains_key(&key) {
                homes.insert(key.clone(), remote_home(source, tools, cancel)?);
            }
            transfer.path = format!("{}{}", homes[&key].trim_end_matches('/'), &source.path[1..]);
        }
        let records = match transfer.ssh_target() {
            None => crate::export::local(&source.format, Path::new(&transfer.path))?,
            Some(target) => {
                let ssh = tools.ssh.as_deref().ok_or("ssh is required for remote sources")?;
                let remote = shlex::try_join(["python3", "-c", crate::export::script(&source.format), transfer.path.as_str()])
                    .map_err(|e| e.to_string())?;
                let mut command = tools.command(ssh);
                command.args(ssh_args(source)).arg(target).arg(remote);
                let output = process::run(command, Some(Duration::from_secs(60)), cancel, None, &mut |line| {
                    log.emit(Level::Detail, &source.name, line)
                })
                .map_err(|e| format!("export {e}"))?;
                if output.status != 0 {
                    return Err(format!("export exited with status {}: {}", output.status, output.stderr.trim()));
                }
                let value: Value = serde_json::from_slice(&output.stdout).map_err(|e| format!("export output: {e}"))?;
                value.as_array().cloned().ok_or("export output is not a list")?
            }
        };
        let mut text = serde_json::to_string_pretty(&Value::Array(records)).map_err(|e| e.to_string())?;
        text.push('\n');
        let outcome = archive.put_hot(&source.name, "usage.json", text.as_bytes(), now_ns())?;
        archive.touch_source(&source.name)?;
        return Ok(usize::from(outcome == PutOutcome::Updated));
    }

    match source.ssh_target() {
        None => crate::sync::pull_local(
            source,
            archive,
            cancel,
            &mut |rel| log.emit(Level::Detail, &source.name, rel),
            &mut |line| log.emit(Level::Warn, &source.name, line),
        ),
        Some(target) => {
            let ssh = tools.ssh.as_deref().ok_or("ssh is required for remote sources")?;
            let remote = shlex::try_join(["python3", "-c", crate::sync::REMOTE_PULL_SCRIPT]).map_err(|e| e.to_string())?;
            let mut command = tools.command(ssh);
            command.args(ssh_args(source)).arg(target).arg(remote);
            crate::sync::pull_remote(
                source,
                command,
                archive,
                cancel,
                &mut |rel| log.emit(Level::Detail, &source.name, rel),
                &mut |line| log.emit(Level::Warn, &source.name, line),
            )
        }
    }
}

/// Build the summary and write `usage.db`. Returns the exit status part (1 for parse errors).
fn write_summary(paths: &Paths, config: &Config, resolved: &Resolved, options: &RunOptions, log: &Logger) -> Result<(i32, SummaryStats), String> {
    let mut warnings = Vec::new();
    let cache = paths.cache("pricing.json");
    let pricing = crate::pricing::Pricing::load(
        crate::pricing::PricingOptions { cache: &cache, overrides: &resolved.pricing, offline: config.sync.offline },
        &mut warnings,
    );
    for warning in warnings.drain(..) {
        log.emit(Level::Warn, "pricing", warning);
    }
    let mut summary = crate::summary::build_summary(crate::summary::SummaryInput {
        output: &paths.sessions,
        pricing: &pricing,
        subscriptions: &resolved.subscriptions,
        zone: &resolved.timezone,
    })?;
    let names: BTreeSet<String> = summary["timeline"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p["model"].as_str().map(str::to_string))
        .collect();
    let bench_cache = paths.cache("benchmarks.json");
    let loaded = crate::benchmarks::load(crate::benchmarks::BenchmarkOptions {
        cache: &bench_cache,
        key: options.api_key.as_deref(),
        offline: config.sync.offline,
        force_refresh: options.mode == Mode::ReloadBenchmarks,
    });
    for warning in &loaded.warnings {
        log.emit(Level::Warn, "benchmarks", warning.clone());
    }
    summary["benchmarks"] = crate::benchmarks::summarize(&loaded, &names);
    if config.sync.export_json {
        let path = paths.sessions.join("summaries.json");
        crate::fsutil::atomic_json(&path, &summary).map_err(|e| e.to_string())?;
        log.emit(Level::Info, "summary", path.display().to_string());
    }
    crate::database::write_usage_database(&paths.database, &summary)?;
    log.emit(Level::Info, "dashboard", paths.database.display().to_string());
    let parse_errors = summary["parse_errors"].as_object().map(|m| m.len()).unwrap_or(0);
    if parse_errors > 0 {
        log.emit(Level::Warn, "summary", "some records could not be read; see the Data view");
    }
    let issues = summary["verification"]["issue_sessions"].as_u64().unwrap_or(0);
    if issues > 0 {
        log.emit(Level::Info, "summary", format!("{issues} sessions have discrepancies; see the Data view"));
    }
    let stats = SummaryStats {
        files_scanned: summary["files_scanned"].as_u64().unwrap_or(0),
        recorded_cost_usd: summary["recorded_cost_usd"].as_f64().unwrap_or(0.0),
        priced_estimate_usd: summary["priced_estimate_usd"].as_f64().unwrap_or(0.0),
        total_cost_usd: summary["total_cost_usd"].as_f64(),
        issue_sessions: issues,
        parse_error_files: parse_errors as u64,
        sessions: summary["sessions"].as_array().map(|s| s.len() as u64).unwrap_or(0),
    };
    Ok((if parse_errors > 0 { 1 } else { 0 }, stats))
}

/// Run one sync or one summary rebuild. Never panics on bad input; errors go in the report.
pub fn run(config: &Config, paths: &Paths, options: &RunOptions, sink: &(dyn Fn(LogEvent) + Sync)) -> RunReport {
    let started = Instant::now();
    let started_at = crate::time::now_iso();
    let log = Logger { sink, warnings: Default::default() };
    let mut sources_report = Vec::new();
    let mut summary = None;
    let cancel = &*options.cancel;
    let outcome: Result<i32, String> = (|| {
        let resolved = config.resolve(&paths.data_dir, &paths.sessions)?;
        let tool_settings = &config.tools;
        let tools = Tools {
            ssh: crate::tools::find("ssh", tool_settings.ssh.as_deref(), tool_settings),
            path_env: crate::tools::path_env(tool_settings),
        };
        let _lock = output_lock(&paths.sessions)?;
        let mut failures = 0;
        if options.mode == Mode::Pull {
            let mut archive = Archive::open(&paths.sessions)?;
            let mut homes = HashMap::new();
            for source in &resolved.sources {
                if cancel.load(Ordering::Relaxed) {
                    return Err("cancelled".into());
                }
                let begin = Instant::now();
                if !source.enabled {
                    sources_report.push(SourceReport { name: source.name.clone(), ok: true, skipped: true, error: None, duration_ms: 0, changed_files: 0 });
                    continue;
                }
                let result = pull_source(source, &archive, &tools, &mut homes, &log, cancel);
                if cancel.load(Ordering::Relaxed) {
                    return Err("cancelled".into());
                }
                if let Err(error) = &result {
                    log.emit(Level::Error, &source.name, format!("failed: {error}"));
                    failures += 1;
                }
                sources_report.push(SourceReport {
                    name: source.name.clone(),
                    ok: result.is_ok(),
                    skipped: false,
                    changed_files: *result.as_ref().unwrap_or(&0),
                    error: result.err(),
                    duration_ms: begin.elapsed().as_millis() as u64,
                });
            }
            if cancel.load(Ordering::Relaxed) {
                return Err("cancelled".into());
            }
            match archive.compact(None, cutoff_mtime_ns(DEFAULT_COLD_AGE_DAYS), cancel, &mut |msg| {
                log.emit(Level::Detail, "archive", msg)
            }) {
                Ok(stats) if stats.packs_created > 0 || stats.packs_removed > 0 => {
                    log.emit(
                        Level::Info,
                        "archive",
                        format!(
                            "packed {} cold files into {} packs ({:.1} MB -> {:.1} MB)",
                            stats.files_packed,
                            stats.packs_created,
                            stats.raw_bytes as f64 / 1e6,
                            stats.packed_bytes as f64 / 1e6,
                        ),
                    );
                }
                Ok(_) => {}
                Err(error) if cancel.load(Ordering::Relaxed) => return Err(error),
                Err(error) => log.emit(Level::Warn, "archive", format!("compact skipped: {error}")),
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        let (status, stats) = write_summary(paths, config, &resolved, options, &log)?;
        summary = Some(stats);
        Ok(if failures > 0 || status != 0 { 1 } else { 0 })
    })();
    let cancelled = cancel.load(Ordering::Relaxed);
    let (exit_code, error) = match outcome {
        Ok(code) => (code, None),
        Err(_) if cancelled => (130, Some("cancelled".to_string())),
        Err(error) => {
            log.emit(Level::Error, "tokpull", error.clone());
            (2, Some(error))
        }
    };
    RunReport {
        mode: options.mode,
        started_at,
        finished_at: crate::time::now_iso(),
        duration_ms: started.elapsed().as_millis() as u64,
        exit_code,
        cancelled,
        error,
        sources: sources_report,
        warnings: log.warnings.into_inner().unwrap(),
        summary,
    }
}

/// Print the actions a pull would run, without a connection or a file write.
pub fn dry_run(config: &Config, paths: &Paths) -> Result<Vec<String>, String> {
    let resolved = config.resolve(&paths.data_dir, &paths.sessions)?;
    let mut lines = Vec::new();
    for source in resolved.sources.iter().filter(|s| s.enabled) {
        if source.is_database() {
            lines.push(match source.ssh_target() {
                Some(target) => format!("ssh {} {target} python3 -c <{}_export.py> {}", ssh_args(source).join(" "), source.format, source.path),
                None => format!("export {} {} -> archive/{}", source.format, source.path, source.name),
            });
        } else {
            let include = source.include.join(", ");
            let paths = if source.extra_paths.is_empty() {
                source.path.clone()
            } else {
                let extras: Vec<&str> = source.extra_paths.iter().map(|(_, p)| p.as_str()).collect();
                format!("{} (+ {})", source.path, extras.join(", "))
            };
            lines.push(match source.ssh_target() {
                Some(target) => format!(
                    "ssh {} {target} python3 -c <remote_pull.py> ({paths} [{include}]) -> archive/{}",
                    ssh_args(source).join(" "),
                    source.name
                ),
                None => format!("pull {paths} [{include}] -> archive/{}", source.name),
            });
        }
    }
    Ok(lines)
}
