//! Sync file sources into the compressed archive without rsync.
//!
//! Local sources walk the folder in Rust and write changed files directly as
//! hot `.zst` files. Remote SSH sources run an embedded Python 3 script over
//! one SSH connection and stream only changed files through a zlib pipe.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;

use flate2::read::ZlibDecoder;
use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use serde::Deserialize;
use serde_json::json;

use crate::archive::{file_mtime_ns, sha256_hex, Archive, KnownFile, PutOutcome};
use crate::config::Source;

pub const REMOTE_PULL_SCRIPT: &str = include_str!("sync/remote_pull.py");

/// Files modified within this window are re-checked by SHA-256 even if size and mtime match.
const RECENT_HASH_WINDOW_NS: i128 = 600 * 1_000_000_000;

/// Match relative paths against rsync-style `include` patterns.
pub struct IncludeMatcher {
    basename: GlobSet,
    relative: GlobSet,
}

impl IncludeMatcher {
    pub fn new(patterns: &[String]) -> Result<Self, String> {
        let mut base = GlobSetBuilder::new();
        let mut rel = GlobSetBuilder::new();
        for pattern in patterns {
            if !pattern.contains('/') {
                base.add(
                    GlobBuilder::new(pattern)
                        .literal_separator(true)
                        .build()
                        .map_err(|e| format!("invalid include pattern {pattern}: {e}"))?,
                );
            } else if let Some(anchored) = pattern.strip_prefix('/') {
                rel.add(
                    GlobBuilder::new(anchored)
                        .literal_separator(true)
                        .build()
                        .map_err(|e| format!("invalid include pattern {pattern}: {e}"))?,
                );
            } else {
                rel.add(
                    GlobBuilder::new(pattern)
                        .literal_separator(true)
                        .build()
                        .map_err(|e| format!("invalid include pattern {pattern}: {e}"))?,
                );
                rel.add(
                    GlobBuilder::new(&format!("**/{pattern}"))
                        .literal_separator(true)
                        .build()
                        .map_err(|e| format!("invalid include pattern {pattern}: {e}"))?,
                );
            }
        }
        Ok(Self {
            basename: base.build().map_err(|e| e.to_string())?,
            relative: rel.build().map_err(|e| e.to_string())?,
        })
    }

    pub fn is_match(&self, relpath: &str) -> bool {
        let name = relpath.rsplit('/').next().unwrap_or(relpath);
        self.basename.is_match(name) || self.relative.is_match(relpath)
    }
}

fn walk_local(root: &Path, current: &Path, prefix: &str, matcher: &IncludeMatcher, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(current) else { return };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_symlink() {
            continue;
        }
        let path = entry.path();
        if kind.is_dir() {
            walk_local(root, &path, prefix, matcher, out);
        } else if kind.is_file() {
            let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            if matcher.is_match(&rel) {
                let stored = if prefix.is_empty() { rel } else { format!("{prefix}/{rel}") };
                out.push((stored, path));
            }
        }
    }
}

fn now_ns() -> i128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as i128)
        .unwrap_or(0)
}

/// Pull a local folder source (and any existing optional extra roots) into `archive`.
pub fn pull_local(
    source: &Source,
    archive: &Archive,
    cancel: &AtomicBool,
    on_change: &mut dyn FnMut(String),
    on_warn: &mut dyn FnMut(String),
) -> Result<usize, String> {
    let roots: Vec<(String, PathBuf)> = source
        .roots()
        .into_iter()
        .map(|(prefix, path)| (prefix, PathBuf::from(path)))
        .filter(|(_, path)| path.is_dir())
        .collect();
    if roots.is_empty() {
        return Err(format!("source path does not exist: {}", source.path));
    }
    let matcher = IncludeMatcher::new(&source.include)?;
    let known = archive.known_files(&source.name)?;
    let recent_cutoff = now_ns() - RECENT_HASH_WINDOW_NS;

    let mut found = Vec::new();
    for (prefix, root) in &roots {
        walk_local(root, root, prefix, &matcher, &mut found);
    }
    found.sort_by(|a, b| a.0.cmp(&b.0));

    let mut changed = 0usize;
    for (rel, full) in found {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        let meta = match std::fs::metadata(&full) {
            Ok(m) => m,
            Err(e) => {
                on_warn(format!("skip {rel}: {e}"));
                continue;
            }
        };
        let size = meta.len();
        let mtime_ns = file_mtime_ns(&full);
        if let Some(prev) = known.get(&rel) {
            if prev.size == size && prev.mtime_ns == mtime_ns {
                if mtime_ns < recent_cutoff {
                    continue;
                }
                let bytes = match std::fs::read(&full) {
                    Ok(b) => b,
                    Err(e) => {
                        on_warn(format!("skip {rel}: {e}"));
                        continue;
                    }
                };
                if sha256_hex(&bytes) == prev.sha256 {
                    continue;
                }
                if archive.put_hot(&source.name, &rel, &bytes, mtime_ns)? == PutOutcome::Updated {
                    changed += 1;
                    on_change(rel);
                }
                continue;
            }
        }
        let bytes = match std::fs::read(&full) {
            Ok(b) => b,
            Err(e) => {
                on_warn(format!("skip {rel}: {e}"));
                continue;
            }
        };
        if archive.put_hot(&source.name, &rel, &bytes, mtime_ns)? == PutOutcome::Updated {
            changed += 1;
            on_change(rel);
        }
    }
    archive.touch_source(&source.name)?;
    Ok(changed)
}

#[derive(Deserialize)]
struct FrameHeader {
    p: String,
    m: i128,
    s: usize,
}

fn read_exact_or_eof(reader: &mut impl Read, buf: &mut [u8]) -> Result<bool, String> {
    let mut filled = 0;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..]) {
            Ok(0) if filled == 0 => return Ok(false),
            Ok(0) => return Err("unexpected end of SSH stream".into()),
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("read SSH stream: {e}")),
        }
    }
    Ok(true)
}

/// Pull a remote SSH folder source into `archive` using one SSH connection and Python 3.
pub fn pull_remote(
    source: &Source,
    mut ssh_command: Command,
    archive: &Archive,
    cancel: &AtomicBool,
    on_change: &mut dyn FnMut(String),
    on_warn: &mut dyn FnMut(String),
) -> Result<usize, String> {
    let known = archive.known_files(&source.name)?;
    let known_json: HashMap<&str, (u64, i128, &str)> = known
        .iter()
        .map(|(k, KnownFile { size, mtime_ns, sha256 })| (k.as_str(), (*size, *mtime_ns, sha256.as_str())))
        .collect();
    let request = json!({
        "path": source.path,
        "roots": source.roots(),
        "include": source.include,
        "known": known_json,
        "recent_cutoff_ns": now_ns() - RECENT_HASH_WINDOW_NS,
    });
    let request_bytes = serde_json::to_vec(&request).map_err(|e| e.to_string())?;

    ssh_command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = ssh_command.spawn().map_err(|e| format!("ssh could not start: {e}"))?;

    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();

    // Write the manifest request in a background thread so a large stdin never deadlocks with stdout.
    let writer_thread = std::thread::spawn(move || {
        let _ = stdin.write_all(&request_bytes);
        let _ = stdin.flush();
        drop(stdin);
    });

    let (err_tx, err_rx) = mpsc::channel::<String>();
    let err_thread = std::thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut line = String::new();
        while reader.read_line(&mut line).map(|n| n > 0).unwrap_or(false) {
            let trimmed = line.trim_end().to_string();
            if !trimmed.is_empty() {
                let _ = err_tx.send(trimmed);
            }
            line.clear();
        }
    });

    let mut buf_stdout = BufReader::with_capacity(64 * 1024, stdout);
    let mut magic = Vec::new();
    let read_result: Result<usize, String> = (|| {
        // Expect the `TOKPULL1\n` magic line before the zlib stream.
        buf_stdout.read_until(b'\n', &mut magic).map_err(|e| format!("read SSH header: {e}"))?;
        while let Ok(line) = err_rx.try_recv() {
            on_warn(line);
        }
        if magic != b"TOKPULL1\n" {
            return Err("unexpected response from remote pull helper".into());
        }

        let mut decoder = ZlibDecoder::new(buf_stdout);
        let mut changed = 0usize;
        let mut len_buf = [0u8; 4];

        loop {
            while let Ok(line) = err_rx.try_recv() {
                on_warn(line);
            }
            if cancel.load(Ordering::Relaxed) {
                return Err("cancelled".into());
            }
            if !read_exact_or_eof(&mut decoder, &mut len_buf)? {
                return Err("SSH stream ended before completion marker".into());
            }
            let header_len = u32::from_be_bytes(len_buf) as usize;
            if header_len == 0 {
                break;
            }
            let mut header_bytes = vec![0u8; header_len];
            if !read_exact_or_eof(&mut decoder, &mut header_bytes)? {
                return Err("truncated frame header in SSH stream".into());
            }
            let header: FrameHeader = serde_json::from_slice(&header_bytes).map_err(|e| format!("invalid frame header: {e}"))?;
            let mut payload = vec![0u8; header.s];
            if header.s > 0 && !read_exact_or_eof(&mut decoder, &mut payload)? {
                return Err(format!("truncated payload for {} in SSH stream", header.p));
            }
            if archive.put_hot(&source.name, &header.p, &payload, header.m)? == PutOutcome::Updated {
                changed += 1;
                on_change(header.p);
            }
        }
        Ok(changed)
    })();

    if read_result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|e| format!("ssh wait: {e}"))?;
    let _ = writer_thread.join();
    let _ = err_thread.join();
    let mut stderr_lines = Vec::new();
    for line in err_rx.try_iter() {
        on_warn(line.clone());
        stderr_lines.push(line);
    }

    match read_result {
        Ok(changed) => {
            if !status.success() {
                let code = status.code().unwrap_or(-1);
                let detail = stderr_lines.join("; ");
                return Err(if detail.is_empty() {
                    format!("ssh pull exited with status {code}")
                } else {
                    format!("ssh pull exited with status {code}: {detail}")
                });
            }
            archive.touch_source(&source.name)?;
            Ok(changed)
        }
        Err(err) => {
            if cancel.load(Ordering::Relaxed) {
                return Err("cancelled".into());
            }
            if !stderr_lines.is_empty() {
                Err(format!("{err}: {}", stderr_lines.join("; ")))
            } else {
                Err(err)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn include_matcher_handles_basename_and_path_patterns() {
        let m = IncludeMatcher::new(&["*.jsonl".into(), "transcript_full.jsonl".into(), "sub/*.json".into()]).unwrap();
        assert!(m.is_match("a/b/session.jsonl"));
        assert!(m.is_match("conv/transcript_full.jsonl"));
        assert!(m.is_match("sub/meta.json"));
        assert!(m.is_match("deep/sub/meta.json"));
        assert!(!m.is_match("a/b/notes.txt"));
        assert!(!m.is_match("other/meta.json"));
    }

    #[test]
    fn pull_local_syncs_incrementally_into_archive() {
        let src = tempfile::tempdir().unwrap();
        let dest = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(src.path().join("proj")).unwrap();
        std::fs::write(src.path().join("proj/a.jsonl"), "{\"ok\":1}\n").unwrap();
        std::fs::write(src.path().join("proj/ignore.txt"), "nope").unwrap();

        let source = Source {
            name: "local-claude".into(),
            path: src.path().to_string_lossy().into(),
            extra_paths: Vec::new(),
            include: vec!["*.jsonl".into()],
            host: None,
            user: None,
            port: 22,
            identity_file: None,
            format: "files".into(),
            enabled: true,
        };
        let archive = Archive::open(dest.path()).unwrap();
        archive.check_and_set_origin(&source.name, &source.origin()).unwrap();
        let cancel = AtomicBool::new(false);

        let changed1 = pull_local(&source, &archive, &cancel, &mut |_| {}, &mut |_| {}).unwrap();
        assert_eq!(changed1, 1);

        // Second pull with no changes does nothing.
        let changed2 = pull_local(&source, &archive, &cancel, &mut |_| {}, &mut |_| {}).unwrap();
        assert_eq!(changed2, 0);

        // Modify file: detects update.
        std::fs::write(src.path().join("proj/a.jsonl"), "{\"ok\":1}\n{\"ok\":2}\n").unwrap();
        let changed3 = pull_local(&source, &archive, &cancel, &mut |_| {}, &mut |_| {}).unwrap();
        assert_eq!(changed3, 1);

        // Delete file from source: archive keeps it.
        std::fs::remove_file(src.path().join("proj/a.jsonl")).unwrap();
        let changed4 = pull_local(&source, &archive, &cancel, &mut |_| {}, &mut |_| {}).unwrap();
        assert_eq!(changed4, 0);
        assert!(archive.find_one("local-claude", "proj/a.jsonl").unwrap().is_some());
    }

    #[test]
    fn remote_pull_script_round_trips_locally() {
        let src = tempfile::tempdir().unwrap();
        let dest = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(src.path().join("proj")).unwrap();
        std::fs::write(src.path().join("proj/s1.jsonl"), "{\"hello\":\"world\"}\n").unwrap();
        std::fs::write(src.path().join("proj/skip.txt"), "skip").unwrap();

        let source = Source {
            name: "remote-claude".into(),
            path: src.path().to_string_lossy().into(),
            extra_paths: Vec::new(),
            include: vec!["*.jsonl".into()],
            host: Some("example".into()),
            user: None,
            port: 22,
            identity_file: None,
            format: "files".into(),
            enabled: true,
        };
        let archive = Archive::open(dest.path()).unwrap();
        archive.check_and_set_origin(&source.name, &source.origin()).unwrap();
        let cancel = AtomicBool::new(false);

        let mut cmd = Command::new("python3");
        cmd.args(["-c", REMOTE_PULL_SCRIPT]);
        let changed1 = pull_remote(&source, cmd, &archive, &cancel, &mut |_| {}, &mut |_| {}).unwrap();
        assert_eq!(changed1, 1);

        // Second run skips unchanged file.
        let mut cmd2 = Command::new("python3");
        cmd2.args(["-c", REMOTE_PULL_SCRIPT]);
        let changed2 = pull_remote(&source, cmd2, &archive, &cancel, &mut |_| {}, &mut |_| {}).unwrap();
        assert_eq!(changed2, 0);

        let file = archive.find_one("remote-claude", "proj/s1.jsonl").unwrap().unwrap();
        let mut reader = crate::archive::ArchiveReader::new();
        assert_eq!(reader.read_bytes(&file).unwrap(), b"{\"hello\":\"world\"}\n");
    }

    #[test]
    fn multi_root_pulls_extra_path_even_when_primary_is_missing() {
        let missing = tempfile::tempdir().unwrap();
        let missing_path = missing.path().join("does-not-exist");
        let orca = tempfile::tempdir().unwrap();
        let dest = tempfile::tempdir().unwrap();
        let logs = orca.path().join("hash1/brain/conv-11111111/.system_generated/logs");
        std::fs::create_dir_all(&logs).unwrap();
        std::fs::write(logs.join("transcript_full.jsonl"), "{\"ok\":1}\n").unwrap();
        std::fs::write(orca.path().join("hash1/mcp_oauth_tokens.json"), "{\"secret\":true}").unwrap();

        let source = Source {
            name: "local-antigravity".into(),
            path: missing_path.to_string_lossy().into(),
            extra_paths: vec![("orca".into(), orca.path().to_string_lossy().into())],
            include: vec!["transcript_full.jsonl".into()],
            host: None,
            user: None,
            port: 22,
            identity_file: None,
            format: "files".into(),
            enabled: true,
        };
        let archive = Archive::open(dest.path()).unwrap();
        archive.check_and_set_origin(&source.name, &source.origin()).unwrap();
        let cancel = AtomicBool::new(false);

        let changed = pull_local(&source, &archive, &cancel, &mut |_| {}, &mut |_| {}).unwrap();
        assert_eq!(changed, 1);
        assert!(archive
            .find_one("local-antigravity", "orca/hash1/brain/conv-11111111/.system_generated/logs/transcript_full.jsonl")
            .unwrap()
            .is_some());
        assert!(archive.find_one("local-antigravity", "orca/hash1/mcp_oauth_tokens.json").unwrap().is_none());

        // Remote script handles multi-root with missing primary identically.
        let dest2 = tempfile::tempdir().unwrap();
        let archive2 = Archive::open(dest2.path()).unwrap();
        archive2.check_and_set_origin(&source.name, &source.origin()).unwrap();
        let mut cmd = Command::new("python3");
        cmd.args(["-c", REMOTE_PULL_SCRIPT]);
        let changed_remote = pull_remote(&source, cmd, &archive2, &cancel, &mut |_| {}, &mut |_| {}).unwrap();
        assert_eq!(changed_remote, 1);
        assert!(archive2
            .find_one("local-antigravity", "orca/hash1/brain/conv-11111111/.system_generated/logs/transcript_full.jsonl")
            .unwrap()
            .is_some());
    }
}
