//! App state, the sync scheduler, and the log.
//!
//! One worker thread runs syncs. It waits for a manual request or for the
//! next scheduled time. Only one sync runs at a time; the core also holds a
//! file lock on the collection folder.

use std::collections::VecDeque;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokpull_core::run::{Level, LogEvent, Mode, Paths, RunOptions, RunReport};
use tokpull_core::Config;

const LOG_LIMIT: usize = 3000;
const LOG_FILE_LIMIT: u64 = 5_000_000;

#[derive(Clone, Debug, Default, Serialize)]
pub struct Status {
    pub running: bool,
    pub mode: Option<Mode>,
    pub started_at: Option<String>,
    /// Seconds since the Unix epoch.
    pub next_run_at: Option<f64>,
    pub last_report: Option<RunReport>,
    pub last_success_at: Option<String>,
}

#[derive(Default)]
struct Schedule {
    pending: Option<Mode>,
    reload_benchmarks: bool,
    next_due: Option<SystemTime>,
    shutdown: bool,
}

pub struct Core {
    pub paths: Paths,
    pub config: Mutex<Config>,
    pub status: Mutex<Status>,
    logs: Mutex<VecDeque<LogEvent>>,
    schedule: Mutex<Schedule>,
    wake: Condvar,
    cancel: Mutex<Option<Arc<AtomicBool>>>,
    /// A new install waits for a settings save, an import, or a manual sync.
    /// An early automatic pull would fill the sessions folder before an import.
    waiting_for_setup: AtomicBool,
    app: AppHandle,
}

fn epoch(time: SystemTime) -> f64 {
    time.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

/// Run this thread at utility priority so a sync does not compete with the user's work.
fn lower_priority() {
    #[cfg(target_os = "macos")]
    unsafe {
        libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_UTILITY, 0);
    }
}

impl Core {
    pub fn new(app: AppHandle, paths: Paths) -> Result<Arc<Self>, String> {
        std::fs::create_dir_all(&paths.data_dir).map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&paths.logs).map_err(|e| e.to_string())?;
        let first_run = !paths.config.exists();
        let config = if !first_run {
            Config::load(&paths.config)?
        } else {
            let starter = Config::starter();
            starter.save(&paths.config, &paths.sessions)?;
            starter
        };
        let last_report: Option<RunReport> = std::fs::read_to_string(paths.data_dir.join("last-run.json"))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok());
        let last_success_at = std::fs::read_to_string(paths.data_dir.join("last-success")).ok().map(|s| s.trim().to_string());
        Ok(Arc::new(Self {
            status: Mutex::new(Status { last_report, last_success_at, ..Status::default() }),
            config: Mutex::new(config),
            logs: Mutex::new(VecDeque::new()),
            schedule: Mutex::new(Schedule::default()),
            wake: Condvar::new(),
            cancel: Mutex::new(None),
            waiting_for_setup: AtomicBool::new(first_run),
            paths,
            app,
        }))
    }

    pub fn logs(&self, limit: usize, include_detail: bool) -> Vec<LogEvent> {
        let logs = self.logs.lock().unwrap();
        let filtered: Vec<&LogEvent> = logs.iter().filter(|e| include_detail || e.level != Level::Detail).collect();
        filtered[filtered.len().saturating_sub(limit)..].iter().map(|e| (*e).clone()).collect()
    }

    fn record(&self, event: LogEvent) {
        if event.level != Level::Detail {
            let path = self.paths.logs.join("sync.log");
            if std::fs::metadata(&path).map(|m| m.len() > LOG_FILE_LIMIT).unwrap_or(false) {
                let _ = std::fs::rename(&path, self.paths.logs.join("sync.log.1"));
            }
            if let Ok(mut file) = std::fs::File::options().create(true).append(true).open(&path) {
                let _ = writeln!(file, "{} {:?} [{}] {}", event.time, event.level, event.scope, event.message);
            }
        }
        {
            let mut logs = self.logs.lock().unwrap();
            if logs.len() >= LOG_LIMIT {
                logs.pop_front();
            }
            logs.push_back(event.clone());
        }
        let _ = self.app.emit("sync://log", event);
    }

    fn publish(&self) {
        let status = self.status.lock().unwrap().clone();
        let _ = self.app.emit("sync://status", &status);
        crate::tray::refresh(&self.app, &status);
    }

    /// Ask the worker to run now. A request during a run queues one more run.
    pub fn request(&self, mode: Mode) {
        self.waiting_for_setup.store(false, Ordering::Relaxed);
        let mut schedule = self.schedule.lock().unwrap();
        if mode == Mode::ReloadBenchmarks {
            schedule.reload_benchmarks = true;
        } else if schedule.pending != Some(Mode::Pull) {
            schedule.pending = Some(mode);
        }
        self.wake.notify_all();
    }

    pub fn cancel(&self) {
        if let Some(flag) = self.cancel.lock().unwrap().as_ref() {
            flag.store(true, Ordering::Relaxed);
        }
    }

    /// Recompute the next scheduled time after a settings change or a run.
    pub fn reschedule(&self, from: SystemTime) {
        let config = self.config.lock().unwrap().clone();
        let mut schedule = self.schedule.lock().unwrap();
        schedule.next_due = (config.sync.enabled && !self.waiting_for_setup.load(Ordering::Relaxed))
            .then(|| from + Duration::from_secs(u64::from(config.sync.interval_minutes.max(1)) * 60));
        self.status.lock().unwrap().next_run_at = schedule.next_due.map(epoch);
        self.wake.notify_all();
        drop(schedule);
        self.publish();
    }

    /// Settings were saved: end the first-run wait.
    pub fn configured(&self) {
        self.waiting_for_setup.store(false, Ordering::Relaxed);
        self.reschedule(SystemTime::now());
    }

    pub fn shutdown(&self) {
        self.cancel();
        self.schedule.lock().unwrap().shutdown = true;
        self.wake.notify_all();
    }

    pub fn start(self: &Arc<Self>) {
        let on_launch = self.config.lock().unwrap().sync.on_launch;
        if on_launch && !self.waiting_for_setup.load(Ordering::Relaxed) {
            self.request(Mode::Pull);
        }
        self.reschedule(SystemTime::now());
        let core = Arc::clone(self);
        std::thread::Builder::new()
            .name("tokpull-sync".into())
            .spawn(move || {
                lower_priority();
                core.worker();
            })
            .expect("start the sync thread");
    }

    fn worker(&self) {
        loop {
            let mode = {
                let mut schedule = self.schedule.lock().unwrap();
                loop {
                    if schedule.shutdown {
                        return;
                    }
                    if let Some(mode) = schedule.pending.take() {
                        break mode;
                    }
                    if std::mem::take(&mut schedule.reload_benchmarks) {
                        break Mode::ReloadBenchmarks;
                    }
                    let now = SystemTime::now();
                    if schedule.next_due.is_some_and(|due| due <= now) {
                        schedule.next_due = None;
                        break Mode::Pull;
                    }
                    // Wall-clock waits in short steps: a Mac that sleeps past the
                    // due time syncs soon after it wakes.
                    let wait = schedule
                        .next_due
                        .and_then(|due| due.duration_since(now).ok())
                        .unwrap_or(Duration::from_secs(60))
                        .min(Duration::from_secs(30));
                    schedule = self.wake.wait_timeout(schedule, wait).unwrap().0;
                }
            };
            self.run_once(mode);
            self.reschedule(SystemTime::now());
        }
    }

    fn run_once(&self, mode: Mode) {
        let config = self.config.lock().unwrap().clone();
        let flag = Arc::new(AtomicBool::new(false));
        *self.cancel.lock().unwrap() = Some(Arc::clone(&flag));
        {
            let mut status = self.status.lock().unwrap();
            status.running = true;
            status.mode = Some(mode);
            status.started_at = Some(tokpull_core::time::now_iso());
        }
        self.publish();
        let options = RunOptions { mode, api_key: crate::keychain::get().ok().flatten(), cancel: flag };
        let report = tokpull_core::run(&config, &self.paths, &options, &|event| self.record(event));
        *self.cancel.lock().unwrap() = None;
        let _ = std::fs::write(self.paths.data_dir.join("last-run.json"), serde_json::to_vec_pretty(&report).unwrap_or_default());
        let wrote_database = report.summary.is_some();
        {
            let mut status = self.status.lock().unwrap();
            status.running = false;
            status.mode = None;
            status.started_at = None;
            if report.exit_code == 0 {
                status.last_success_at = Some(report.finished_at.clone());
                let _ = std::fs::write(self.paths.data_dir.join("last-success"), &report.finished_at);
            }
            status.last_report = Some(report);
        }
        self.publish();
        if wrote_database {
            let _ = self.app.emit("db://updated", ());
        }
    }
}
