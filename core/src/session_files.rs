//! Find and read the collected files of one session for the transcript view.
//!
//! The pipeline does not record which file holds a session. Claude, Codex, and
//! Pi put the session ID in the file name or folder name, so a match on the ID
//! finds the main file, its " 2" copies, and Claude subagent files. Files may
//! live in the compressed archive (hot `.zst` or cold `.tpk` pack) or as legacy
//! uncompressed files on disk.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

use crate::archive::{logical_relpath, zstd_decompress_file, zstd_decompress_slice, Archive, FileLocation};

#[derive(Serialize, Debug, PartialEq)]
pub struct SessionFile {
    /// Source folder name, for example `local-claude`.
    pub source: String,
    /// Logical path relative to the source folder, with `/` separators.
    pub path: String,
    /// Uncompressed byte length (or on-disk size for unindexed `.zst` files).
    pub bytes: u64,
}

const SUFFIXES: [&str; 2] = ["jsonl", "json"];
/// Session IDs are UUIDs or similar. A short ID would match unrelated files.
const MIN_ID_LENGTH: usize = 8;

/// A source name is one folder name in the sessions folder.
fn check_source(source: &str) -> Result<(), String> {
    let mut parts = Path::new(source).components();
    match (parts.next(), parts.next()) {
        (Some(Component::Normal(_)), None) if !source.starts_with('.') => Ok(()),
        _ => Err(format!("not a source name: {source}")),
    }
}

fn check_id(id: &str) -> Result<(), String> {
    if id.len() < MIN_ID_LENGTH || id.contains(['/', '\\']) || id.contains("..") {
        return Err(format!("not a session ID: {id}"));
    }
    Ok(())
}

fn walk(folder: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            walk(&entry.path(), found);
        } else if kind.is_file() {
            found.push(entry.path());
        }
    }
}

/// The files in `sources` whose logical relative path contains `id`.
pub fn find(sessions: &Path, sources: &[String], id: &str) -> Result<Vec<SessionFile>, String> {
    check_id(id)?;
    let archive = Archive::open_readonly(sessions).ok().flatten();
    let mut files = Vec::new();
    for source in sources {
        check_source(source)?;
        let mut by_rel: BTreeMap<PathBuf, SessionFile> = BTreeMap::new();

        // 1. Indexed archive entries (hot `.zst` and cold `.tpk` packs).
        if let Some(arch) = &archive {
            for (relpath, size) in arch.find_matching(source, id)? {
                let suffix = Path::new(&relpath).extension().and_then(|e| e.to_str()).unwrap_or("");
                if SUFFIXES.contains(&suffix) {
                    by_rel.insert(
                        PathBuf::from(&relpath),
                        SessionFile { source: source.clone(), path: relpath, bytes: size },
                    );
                }
            }
        }
        // 2. Any unindexed legacy uncompressed (or loose `.zst`) files on disk.
        let base = sessions.join(source);
        let mut found = Vec::new();
        walk(&base, &mut found);
        for path in found {
            let raw_rel = path.strip_prefix(&base).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            let Some((logical, _)) = logical_relpath(&raw_rel) else { continue };
            let suffix = Path::new(&logical).extension().and_then(|e| e.to_str()).unwrap_or("");
            if SUFFIXES.contains(&suffix) && logical.contains(id) {
                let key = PathBuf::from(&logical);
                if !by_rel.contains_key(&key) {
                    let bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                    by_rel.insert(key, SessionFile { source: source.clone(), path: logical, bytes });
                }
            }
        }
        files.extend(by_rel.into_values());
    }
    Ok(files)
}

/// Read one file that [`find`] returned. The path must stay in the source folder.
pub fn read(sessions: &Path, source: &str, path: &str) -> Result<Vec<u8>, String> {
    check_source(source)?;
    let relative = Path::new(path);
    if !relative.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("not a relative path: {path}"));
    }
    let suffix = relative.extension().and_then(|e| e.to_str()).unwrap_or("");
    if !SUFFIXES.contains(&suffix) {
        return Err(format!("not a session file: {path}"));
    }

    if let Some(archive) = Archive::open_readonly(sessions)? {
        if let Some(item) = archive.find_one(source, path)? {
            return match item.location {
                FileLocation::Raw(p) => std::fs::read(&p).map_err(|e| e.to_string()),
                FileLocation::HotZst(p) => zstd_decompress_file(&p),
                FileLocation::Pack { pack_path, offset, size, .. } => zstd_decompress_slice(&pack_path, offset, size),
            };
        }
    }

    let base = sessions.join(source).canonicalize().map_err(|e| e.to_string())?;
    let zst_rel = PathBuf::from(format!("{path}.zst"));
    if let Ok(full_zst) = base.join(&zst_rel).canonicalize() {
        if full_zst.starts_with(&base) && full_zst.is_file() {
            return zstd_decompress_file(&full_zst);
        }
    }
    let full = base.join(relative).canonicalize().map_err(|e| e.to_string())?;
    if !full.starts_with(&base) {
        return Err(format!("outside the source folder: {path}"));
    }
    std::fs::read(&full).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn tree() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let claude = dir.path().join("local-claude/-Users-me-project");
        std::fs::create_dir_all(claude.join("aaaaaaaa-1111/subagents")).unwrap();
        std::fs::write(claude.join("aaaaaaaa-1111.jsonl"), "{}\n").unwrap();
        std::fs::write(claude.join("aaaaaaaa-1111 2.jsonl"), "{}\n").unwrap();
        std::fs::write(claude.join("aaaaaaaa-1111/subagents/agent-ff.jsonl"), "{}\n").unwrap();
        std::fs::write(claude.join("aaaaaaaa-1111/notes.txt"), "x").unwrap();
        std::fs::write(claude.join("bbbbbbbb-2222.jsonl"), "{}\n").unwrap();
        std::fs::write(dir.path().join("secret.json"), "{}").unwrap();
        dir
    }

    #[test]
    fn finds_copies_and_subagent_files() {
        let dir = tree();
        let files = find(dir.path(), &["local-claude".into(), "missing".into()], "aaaaaaaa-1111").unwrap();
        let paths: Vec<_> = files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "-Users-me-project/aaaaaaaa-1111/subagents/agent-ff.jsonl",
                "-Users-me-project/aaaaaaaa-1111 2.jsonl",
                "-Users-me-project/aaaaaaaa-1111.jsonl",
            ]
        );
        assert!(files.iter().all(|f| f.source == "local-claude" && f.bytes == 3));
    }

    #[test]
    fn reads_from_hot_and_cold_packs() {
        let dir = tempfile::tempdir().unwrap();
        let mut archive = Archive::open(dir.path()).unwrap();
        archive.put_hot("local-claude", "-Users-me/aaaaaaaa-1111.jsonl", b"{\"a\":1}\n", 1_700_000_000_000_000_000).unwrap();
        archive.put_hot("local-claude", "-Users-me/aaaaaaaa-1111/subagents/agent-1.jsonl", b"{\"b\":2}\n", 1_700_000_000_000_000_000).unwrap();
        let cancel = AtomicBool::new(false);
        archive.compact(None, crate::archive::cutoff_mtime_ns(7), &cancel, &mut |_| {}).unwrap();

        let files = find(dir.path(), &["local-claude".into()], "aaaaaaaa-1111").unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(read(dir.path(), "local-claude", "-Users-me/aaaaaaaa-1111.jsonl").unwrap(), b"{\"a\":1}\n");
        assert_eq!(read(dir.path(), "local-claude", "-Users-me/aaaaaaaa-1111/subagents/agent-1.jsonl").unwrap(), b"{\"b\":2}\n");
    }

    #[test]
    fn rejects_bad_names() {
        let dir = tree();
        assert!(find(dir.path(), &["local-claude".into()], "aaaa").is_err());
        assert!(find(dir.path(), &["../x".into()], "aaaaaaaa-1111").is_err());
        assert!(find(dir.path(), &[".hidden".into()], "aaaaaaaa-1111").is_err());
        assert!(read(dir.path(), "local-claude", "../secret.json").is_err());
        assert!(read(dir.path(), "local-claude", "/etc/hosts.json").is_err());
        assert!(read(dir.path(), "local-claude", "-Users-me-project/aaaaaaaa-1111/notes.txt").is_err());
        assert_eq!(read(dir.path(), "local-claude", "-Users-me-project/aaaaaaaa-1111.jsonl").unwrap(), b"{}\n");
    }
}
