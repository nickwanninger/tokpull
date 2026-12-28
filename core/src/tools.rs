//! Find external programs. A macOS app starts with a minimal PATH, so the
//! search adds the usual Homebrew and user folders.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::config::ToolSettings;

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default()
}

/// The PATH for child processes: configured folders, common folders, then the inherited PATH.
pub fn search_path(settings: &ToolSettings) -> Vec<PathBuf> {
    let home = home();
    let mut folders: Vec<PathBuf> = settings.extra_path.iter().map(|p| crate::config::local_path(p, &home)).collect();
    for folder in ["/opt/homebrew/bin", "/usr/local/bin"] {
        folders.push(PathBuf::from(folder));
    }
    for folder in [".local/bin", ".bun/bin", ".npm-global/bin", ".cargo/bin", ".volta/bin"] {
        folders.push(home.join(folder));
    }
    if let Some(path) = std::env::var_os("PATH") {
        folders.extend(std::env::split_paths(&path));
    }
    for folder in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
        folders.push(PathBuf::from(folder));
    }
    let mut seen = std::collections::HashSet::new();
    folders.retain(|folder| seen.insert(folder.clone()));
    folders
}

pub fn path_env(settings: &ToolSettings) -> OsString {
    std::env::join_paths(search_path(settings)).unwrap_or_default()
}

fn executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
}

/// The configured path, or the first match in the search path.
pub fn find(name: &str, configured: Option<&str>, settings: &ToolSettings) -> Option<PathBuf> {
    if let Some(configured) = configured.filter(|c| !c.trim().is_empty()) {
        let path = crate::config::local_path(configured, &home());
        return executable(&path).then_some(path);
    }
    search_path(settings).into_iter().map(|folder| folder.join(name)).find(|path| executable(path))
}

#[derive(Clone, Debug, Serialize)]
pub struct ToolStatus {
    pub name: String,
    pub path: Option<String>,
    pub version: Option<String>,
    pub required_for: String,
    pub problem: Option<String>,
}

fn version(path: &Path, settings: &ToolSettings, args: &[&str]) -> Option<String> {
    let output = std::process::Command::new(path).args(args).env("PATH", path_env(settings)).output().ok()?;
    let text = if output.stdout.is_empty() { output.stderr } else { output.stdout };
    String::from_utf8_lossy(&text).lines().next().map(|l| l.trim().to_string())
}

/// Report each external program, its version, and known problems.
pub fn check(settings: &ToolSettings) -> Vec<ToolStatus> {
    let mut result = Vec::new();
    let rsync = find("rsync", settings.rsync.as_deref(), settings);
    let rsync_version = rsync.as_deref().and_then(|p| version(p, settings, &["--version"]));
    let problem = match (&rsync, &rsync_version) {
        (None, _) => Some("not found; install with `brew install rsync`".to_string()),
        (Some(_), Some(v)) if v.contains("openrsync") => Some("openrsync can fail on remote sources; install rsync 3 with `brew install rsync`".into()),
        _ => None,
    };
    result.push(ToolStatus {
        name: "rsync".into(),
        path: rsync.map(|p| p.display().to_string()),
        version: rsync_version,
        required_for: "file sources".into(),
        problem,
    });
    let ssh = find("ssh", settings.ssh.as_deref(), settings);
    result.push(ToolStatus {
        name: "ssh".into(),
        version: ssh.as_deref().and_then(|p| version(p, settings, &["-V"])),
        problem: ssh.is_none().then(|| "not found".into()),
        path: ssh.map(|p| p.display().to_string()),
        required_for: "remote machines".into(),
    });
    result
}
