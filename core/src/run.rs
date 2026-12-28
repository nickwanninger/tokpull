//! One sync: pull each source, then rebuild the summary
//! and the dashboard database.

use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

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
    rsync: Option<PathBuf>,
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

fn rsync_command(source: &Source, destination: &Path, tools: &Tools) -> Result<Command, String> {
    let rsync = tools.rsync.as_deref().ok_or("rsync is required on the local machine; install it with `brew install rsync`")?;
    let mut command = tools.command(rsync);
    // Checksums detect content changes even when file size and mtime match.
    command.args(["--recursive", "--times", "--checksum", "--itemize-changes", "--include=*/"]);
    for pattern in &source.include {
        command.arg(format!("--include={pattern}"));
    }
    command.arg("--exclude=*");
    let mut path = format!("{}/", source.path.trim_end_matches('/'));
    if let Some(target) = source.ssh_target() {
        let ssh = tools.ssh.as_deref().ok_or("ssh is required for remote sources")?;
        let mut rsh = vec![ssh.display().to_string()];
        rsh.extend(ssh_args(source));
        command.arg("--rsh").arg(shlex::try_join(rsh.iter().map(String::as_str)).map_err(|e| e.to_string())?);
        path = format!("{target}:{path}");
    }
    command.arg("--").arg(path).arg(format!("{}/", destination.display()));
    Ok(command)
}

fn write_index(source: &Source, destination: &Path, index: &Path) -> Result<(), String> {
    let mut paths = Vec::new();
    fn walk(folder: &Path, out: &mut Vec<PathBuf>) {
        let Ok(entries) = std::fs::read_dir(folder) else { return };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                walk(&entry.path(), out);
            } else if kind.is_file() {
                out.push(entry.path());
            }
        }
    }
    walk(destination, &mut paths);
    paths.sort();
    let mut files = Vec::new();
    for path in paths {
        use std::os::unix::fs::MetadataExt;
        let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut file = File::open(&path).map_err(|e| e.to_string())?;
        std::io::copy(&mut file, &mut hasher).map_err(|e| e.to_string())?;
        files.push(json!({
            "path": path.strip_prefix(destination).unwrap_or(&path).to_string_lossy(),
            "size": meta.len(),
            "mtime_ns": meta.mtime() as i128 * 1_000_000_000 + meta.mtime_nsec() as i128,
            "sha256": hex::encode(hasher.finalize()),
        }));
    }
    let data = json!({"version": 1, "source": source.name, "origin": source.origin(),
                      "indexed_at": crate::time::now_iso(), "files": files});
    crate::fsutil::atomic_json(index, &data).map_err(|e| e.to_string())
}

fn pull_source(source: &Source, sessions: &Path, tools: &Tools, homes: &mut HashMap<String, String>, log: &Logger, cancel: &AtomicBool) -> Result<usize, String> {
    let destination = sessions.join(&source.name);
    let index = sessions.join(".tokpull").join(format!("{}.json", source.name));
    if std::fs::symlink_metadata(&destination).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        return Err("destination must not be a symlink".into());
    }
    if let Ok(text) = std::fs::read_to_string(&index) {
        let data: Value = serde_json::from_str(&text).map_err(|e| format!("{}: {e}", index.display()))?;
        if data.get("origin") != Some(&source.origin()) {
            return Err("origin changed; use a new source name".into());
        }
    }
    if source.host.is_none() {
        let path = Path::new(&source.path);
        let exists = if source.is_database() { path.is_file() } else { path.is_dir() };
        if !exists {
            return Err(format!("source path does not exist: {}", source.path));
        }
    }
    std::fs::create_dir_all(&destination).map_err(|e| e.to_string())?;
    log.emit(Level::Info, &source.name, format!("{} -> {}", source.path, destination.display()));
    let mut transfer = source.clone();
    if source.host.is_some() && source.path.starts_with("~/") {
        let key = format!("{:?}|{:?}|{}|{:?}", source.host, source.user, source.port, source.identity_file);
        if !homes.contains_key(&key) {
            homes.insert(key.clone(), remote_home(source, tools, cancel)?);
        }
        transfer.path = format!("{}{}", homes[&key].trim_end_matches('/'), &source.path[1..]);
    }
    let mut changed = 0;
    if source.is_database() {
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
        crate::fsutil::atomic_json(&destination.join("usage.json"), &Value::Array(records)).map_err(|e| e.to_string())?;
    } else {
        let command = rsync_command(&transfer, &destination, tools)?;
        let output = process::run(
            command,
            None,
            cancel,
            Some(&mut |line: String| {
                if !line.is_empty() {
                    changed += 1;
                    log.emit(Level::Detail, &source.name, line);
                }
            }),
            &mut |line| log.emit(Level::Warn, &source.name, line),
        )
        .map_err(|e| format!("rsync {e}"))?;
        if output.status != 0 {
            return Err(format!("rsync exited with status {}", output.status));
        }
    }
    write_index(source, &destination, &index)?;
    Ok(changed)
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
            rsync: crate::tools::find("rsync", tool_settings.rsync.as_deref(), tool_settings),
            ssh: crate::tools::find("ssh", tool_settings.ssh.as_deref(), tool_settings),
            path_env: crate::tools::path_env(tool_settings),
        };
        let _lock = output_lock(&paths.sessions)?;
        let mut failures = 0;
        if options.mode == Mode::Pull {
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
                let result = pull_source(source, &paths.sessions, &tools, &mut homes, &log, cancel);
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

/// Print the commands a pull would run, without a connection or a file write.
pub fn dry_run(config: &Config, paths: &Paths) -> Result<Vec<String>, String> {
    let resolved = config.resolve(&paths.data_dir, &paths.sessions)?;
    let settings = &config.tools;
    let tools = Tools {
        rsync: Some(crate::tools::find("rsync", settings.rsync.as_deref(), settings).unwrap_or_else(|| "rsync".into())),
        ssh: Some(crate::tools::find("ssh", settings.ssh.as_deref(), settings).unwrap_or_else(|| "ssh".into())),
        path_env: crate::tools::path_env(settings),
    };
    let mut lines = Vec::new();
    for source in resolved.sources.iter().filter(|s| s.enabled) {
        if source.is_database() {
            lines.push(match source.ssh_target() {
                Some(target) => format!("ssh {} {target} python3 -c <{}_export.py> {}", ssh_args(source).join(" "), source.format, source.path),
                None => format!("export {} {}", source.format, source.path),
            });
        } else {
            let command = rsync_command(source, &paths.sessions.join(&source.name), &tools)?;
            let mut parts = vec![command.get_program().to_string_lossy().into_owned()];
            parts.extend(command.get_args().map(|a| a.to_string_lossy().into_owned()));
            lines.push(shlex::try_join(parts.iter().map(String::as_str)).unwrap_or_else(|_| parts.join(" ")));
        }
    }
    Ok(lines)
}
