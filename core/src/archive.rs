//! Compressed session archive: hot per-file zstd storage, cold project-grouped
//! solid zstd packs, and a SQLite manifest index.
//!
//! Files live in two lossless tiers inside `sessions/`:
//! - Hot files (recently modified): `sessions/<source>/<relpath>.zst`
//! - Cold files (untouched past the cold threshold): immutable solid zstd pack
//!   files in `sessions/.tokpull/packs/*.tpk`, grouped by source and project.
//!
//! The SQLite index (`sessions/.tokpull/archive.db`) stores logical paths,
//! uncompressed sizes, nanosecond mtimes, SHA-256 hashes, and pack offsets.
//! Legacy uncompressed files on disk remain readable without migration.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::fsutil;

pub const ARCHIVE_DB: &str = ".tokpull/archive.db";
pub const PACKS_DIR: &str = ".tokpull/packs";
pub const SUPPORTED_SUFFIXES: [&str; 4] = ["json", "jsonc", "jsonl", "ndjson"];

pub const HOT_ZSTD_LEVEL: i32 = 6;
pub const COLD_ZSTD_LEVEL: i32 = 19;
pub const ZSTD_WINDOW_LOG: u32 = 27; // 128 MiB window, within default decoder limit
pub const LDM_MIN_HOT_BYTES: usize = 2 * 1024 * 1024;
pub const PACK_TARGET_UNCOMPRESSED: u64 = 32 * 1024 * 1024;
pub const SMALL_GROUP_THRESHOLD: u64 = 1024 * 1024;
pub const DEFAULT_COLD_AGE_DAYS: i64 = 7;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS sources (
    name TEXT PRIMARY KEY,
    origin TEXT NOT NULL,
    indexed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS packs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    group_key TEXT NOT NULL,
    file_name TEXT NOT NULL UNIQUE,
    uncompressed_bytes INTEGER NOT NULL,
    compressed_bytes INTEGER NOT NULL,
    file_count INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
    source TEXT NOT NULL,
    relpath TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ns INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    storage TEXT NOT NULL,
    hot_path TEXT,
    compressed_bytes INTEGER NOT NULL,
    pack_id INTEGER,
    pack_offset INTEGER,
    synced_at TEXT NOT NULL,
    PRIMARY KEY (source, relpath)
);

CREATE INDEX IF NOT EXISTS idx_files_source_pack ON files(source, pack_id);
"#;

/// Metadata for one indexed file, used by syncers to skip unchanged files.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KnownFile {
    pub size: u64,
    pub mtime_ns: i128,
    pub sha256: String,
}

/// Where the raw bytes of a collected file live.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FileLocation {
    Raw(PathBuf),
    HotZst(PathBuf),
    Pack { pack_path: PathBuf, pack_id: i64, offset: u64, size: u64 },
}

/// One logical session file ready for scanning or transcript loading.
#[derive(Clone, Debug)]
pub struct CollectedFile {
    pub source: String,
    /// Logical path relative to the source folder, with `/` separators and no `.zst` suffix.
    pub relpath: String,
    pub size: u64,
    pub mtime_ns: i128,
    pub location: FileLocation,
}

impl CollectedFile {
    /// Logical path relative to `sessions/`, used for keys and error reports.
    pub fn display_path(&self) -> PathBuf {
        PathBuf::from(&self.source).join(&self.relpath)
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct CompactStats {
    pub packs_created: usize,
    pub files_packed: usize,
    pub raw_bytes: u64,
    pub packed_bytes: u64,
    pub packs_removed: usize,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct MigrateStats {
    pub files_imported: usize,
    pub raw_bytes: u64,
    pub hot_bytes: u64,
    pub compact: CompactStats,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PutOutcome {
    Unchanged,
    Updated,
}

/// Strip a trailing `.zst` extension and verify the underlying file suffix is supported.
pub fn logical_relpath(raw_rel: &str) -> Option<(String, bool)> {
    let (logical, compressed) = match raw_rel.strip_suffix(".zst") {
        Some(inner) => (inner, true),
        None => (raw_rel, false),
    };
    let suffix = Path::new(logical).extension().and_then(|e| e.to_str()).unwrap_or("");
    if SUPPORTED_SUFFIXES.contains(&suffix) {
        Some((logical.to_string(), compressed))
    } else {
        None
    }
}

/// Validate that `relpath` is a clean relative path with normal components only.
pub fn validate_relpath(relpath: &str) -> Result<String, String> {
    if relpath.is_empty() || relpath.contains('\0') {
        return Err(format!("invalid relative path: {relpath}"));
    }
    let normalized = relpath.replace('\\', "/");
    let path = Path::new(&normalized);
    if !path.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("not a clean relative path: {relpath}"));
    }
    Ok(normalized)
}

/// Group key for cold packing: the top-level folder (project folder for Claude/Pi/Antigravity,
/// year for Codex), or empty string for files in the source root.
pub fn group_key(relpath: &str) -> String {
    match relpath.split_once('/') {
        Some((first, _)) => first.to_string(),
        None => String::new(),
    }
}

/// Current time minus `days`, in nanoseconds since the Unix epoch.
pub fn cutoff_mtime_ns(days: i64) -> i128 {
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as i128)
        .unwrap_or(0);
    now_ns - (days as i128) * 86_400 * 1_000_000_000
}

pub fn file_mtime_ns(path: &Path) -> i128 {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path)
        .map(|m| m.mtime() as i128 * 1_000_000_000 + m.mtime_nsec() as i128)
        .unwrap_or(0)
}

/// Set a file's modification time in nanoseconds while leaving access time unchanged.
pub fn set_file_mtime(path: &Path, mtime_ns: i128) -> Result<(), String> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c_path = CString::new(path.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
    let sec = mtime_ns.div_euclid(1_000_000_000) as libc::time_t;
    let nsec = mtime_ns.rem_euclid(1_000_000_000) as libc::c_long;
    let times = [
        libc::timespec { tv_sec: 0, tv_nsec: libc::UTIME_OMIT },
        libc::timespec { tv_sec: sec, tv_nsec: nsec },
    ];
    // SAFETY: valid NUL-terminated path and 2-element timespec array.
    let rc = unsafe { libc::utimensat(libc::AT_FDCWD, c_path.as_ptr(), times.as_ptr(), 0) };
    if rc != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn zstd_compress(bytes: &[u8], level: i32, long_distance: bool) -> Result<Vec<u8>, String> {
    let mut encoder = zstd::stream::write::Encoder::new(Vec::new(), level).map_err(|e| e.to_string())?;
    if long_distance {
        let _ = encoder.long_distance_matching(true);
        let _ = encoder.window_log(ZSTD_WINDOW_LOG);
    }
    encoder.write_all(bytes).map_err(|e| e.to_string())?;
    encoder.finish().map_err(|e| e.to_string())
}

pub fn zstd_decompress_file(path: &Path) -> Result<Vec<u8>, String> {
    let file = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut decoder = zstd::stream::read::Decoder::new(file).map_err(|e| format!("{}: {e}", path.display()))?;
    let _ = decoder.window_log_max(ZSTD_WINDOW_LOG);
    let mut out = Vec::new();
    decoder.read_to_end(&mut out).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(out)
}

/// Stream-decompress only `[offset .. offset + len]` from a packfile.
pub fn zstd_decompress_slice(pack_path: &Path, offset: u64, len: u64) -> Result<Vec<u8>, String> {
    let file = File::open(pack_path).map_err(|e| format!("{}: {e}", pack_path.display()))?;
    let mut decoder = zstd::stream::read::Decoder::new(file).map_err(|e| format!("{}: {e}", pack_path.display()))?;
    let _ = decoder.window_log_max(ZSTD_WINDOW_LOG);
    if offset > 0 {
        let mut skipped = (&mut decoder).take(offset);
        let copied = std::io::copy(&mut skipped, &mut std::io::sink()).map_err(|e| format!("{}: {e}", pack_path.display()))?;
        if copied != offset {
            return Err(format!("{}: unexpected end of pack before offset {offset}", pack_path.display()));
        }
    }
    let mut out = Vec::with_capacity(len.min(64 * 1024 * 1024) as usize);
    let mut slice = (&mut decoder).take(len);
    slice.read_to_end(&mut out).map_err(|e| format!("{}: {e}", pack_path.display()))?;
    if out.len() as u64 != len {
        return Err(format!("{}: expected {len} bytes at offset {offset}, got {}", pack_path.display(), out.len()));
    }
    Ok(out)
}

fn worker_threads() -> u32 {
    std::thread::available_parallelism().map(|n| (n.get() as u32).clamp(1, 4)).unwrap_or(2)
}

/// Write a hot `.zst` file atomically and preserve its source mtime.
fn write_hot_file(path: &Path, compressed: &[u8], mtime_ns: i128) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let temp = fsutil::temporary_path(path);
    let result = (|| -> Result<(), String> {
        let mut file = File::create(&temp).map_err(|e| e.to_string())?;
        file.write_all(compressed).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        if mtime_ns != 0 {
            let _ = set_file_mtime(&temp, mtime_ns);
        }
        std::fs::rename(&temp, path).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

fn prune_empty_parents(mut dir: Option<&Path>, stop_at: &Path) {
    while let Some(current) = dir {
        if current == stop_at || !current.starts_with(stop_at) {
            break;
        }
        if std::fs::remove_dir(current).is_err() {
            break;
        }
        dir = current.parent();
    }
}

/// Read-write handle to `sessions/.tokpull/archive.db`.
pub struct Archive {
    sessions: PathBuf,
    conn: Connection,
}

impl Archive {
    pub fn open(sessions: &Path) -> Result<Self, String> {
        let meta = sessions.join(".tokpull");
        std::fs::create_dir_all(meta.join("packs")).map_err(|e| e.to_string())?;
        let db_path = sessions.join(ARCHIVE_DB);
        let conn = Connection::open(&db_path).map_err(|e| format!("{}: {e}", db_path.display()))?;
        conn.busy_timeout(std::time::Duration::from_secs(15)).map_err(|e| e.to_string())?;
        conn.execute_batch("PRAGMA journal_mode = DELETE; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;")
            .map_err(|e| e.to_string())?;
        conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
        Ok(Self { sessions: sessions.to_path_buf(), conn })
    }

    pub fn open_readonly(sessions: &Path) -> Result<Option<Self>, String> {
        let db_path = sessions.join(ARCHIVE_DB);
        if !db_path.is_file() {
            return Ok(None);
        }
        let conn = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| format!("{}: {e}", db_path.display()))?;
        conn.busy_timeout(std::time::Duration::from_secs(15)).map_err(|e| e.to_string())?;
        Ok(Some(Self { sessions: sessions.to_path_buf(), conn }))
    }

    pub fn sessions_dir(&self) -> &Path {
        &self.sessions
    }

    /// Check that a source's origin matches any recorded origin (in `archive.db` or legacy JSON),
    /// then record it in `sources`.
    pub fn check_and_set_origin(&self, source: &str, origin: &Value) -> Result<(), String> {
        let existing: Option<String> = self
            .conn
            .query_row("SELECT origin FROM sources WHERE name = ?1", params![source], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(text) = existing {
            let saved: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
            if &saved != origin {
                return Err("origin changed; use a new source name".into());
            }
        } else {
            let legacy = self.sessions.join(".tokpull").join(format!("{source}.json"));
            if let Ok(text) = std::fs::read_to_string(&legacy) {
                let data: Value = serde_json::from_str(&text).map_err(|e| format!("{}: {e}", legacy.display()))?;
                if let Some(saved) = data.get("origin") {
                    if saved != origin {
                        return Err("origin changed; use a new source name".into());
                    }
                }
            }
        }
        let origin_text = serde_json::to_string(origin).map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "INSERT INTO sources (name, origin, indexed_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(name) DO UPDATE SET indexed_at = excluded.indexed_at",
                params![source, origin_text, crate::time::now_iso()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_origin_if_missing(&self, source: &str, origin: &Value) -> Result<(), String> {
        let origin_text = serde_json::to_string(origin).map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "INSERT OR IGNORE INTO sources (name, origin, indexed_at) VALUES (?1, ?2, ?3)",
                params![source, origin_text, crate::time::now_iso()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Return all known files for a source, keyed by logical `relpath`.
    pub fn known_files(&self, source: &str) -> Result<HashMap<String, KnownFile>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT relpath, size, mtime_ns, sha256 FROM files WHERE source = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![source], |r| {
                let relpath: String = r.get(0)?;
                let size: i64 = r.get(1)?;
                let mtime_ns: i64 = r.get(2)?;
                let sha256: String = r.get(3)?;
                Ok((relpath, KnownFile { size: size.max(0) as u64, mtime_ns: mtime_ns as i128, sha256 }))
            })
            .map_err(|e| e.to_string())?;
        let mut map = HashMap::new();
        for row in rows {
            let (k, v) = row.map_err(|e| e.to_string())?;
            map.insert(k, v);
        }
        Ok(map)
    }

    /// Store or update one file in the hot `.zst` tier.
    pub fn put_hot(&self, source: &str, relpath: &str, raw: &[u8], mtime_ns: i128) -> Result<PutOutcome, String> {
        let relpath = validate_relpath(relpath)?;
        let size = raw.len() as u64;
        let sha256 = sha256_hex(raw);

        let existing: Option<(i64, i64, String, String, Option<String>)> = self
            .conn
            .query_row(
                "SELECT size, mtime_ns, sha256, storage, hot_path FROM files WHERE source = ?1 AND relpath = ?2",
                params![source, &relpath],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some((old_size, old_mtime, old_sha, storage, hot_path)) = existing {
            if old_size as u64 == size && old_sha == sha256 {
                // Content is identical. If mtime changed, update metadata without rewriting payload.
                if old_mtime as i128 != mtime_ns {
                    self.conn
                        .execute(
                            "UPDATE files SET mtime_ns = ?1, synced_at = ?2 WHERE source = ?3 AND relpath = ?4",
                            params![mtime_ns as i64, crate::time::now_iso(), source, &relpath],
                        )
                        .map_err(|e| e.to_string())?;
                    if storage == "hot" {
                        if let Some(hp) = hot_path {
                            let _ = set_file_mtime(&self.sessions.join(source).join(hp), mtime_ns);
                        }
                    }
                    return Ok(PutOutcome::Updated);
                }
                return Ok(PutOutcome::Unchanged);
            }
        }

        let hot_rel = format!("{relpath}.zst");
        let dest = self.sessions.join(source).join(&hot_rel);
        let compressed = zstd_compress(raw, HOT_ZSTD_LEVEL, raw.len() >= LDM_MIN_HOT_BYTES)?;
        write_hot_file(&dest, &compressed, mtime_ns)?;

        self.conn
            .execute(
                "INSERT INTO files (source, relpath, size, mtime_ns, sha256, storage, hot_path, compressed_bytes, pack_id, pack_offset, synced_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'hot', ?6, ?7, NULL, NULL, ?8)
                 ON CONFLICT(source, relpath) DO UPDATE SET
                   size = excluded.size,
                   mtime_ns = excluded.mtime_ns,
                   sha256 = excluded.sha256,
                   storage = 'hot',
                   hot_path = excluded.hot_path,
                   compressed_bytes = excluded.compressed_bytes,
                   pack_id = NULL,
                   pack_offset = NULL,
                   synced_at = excluded.synced_at",
                params![
                    source,
                    &relpath,
                    size as i64,
                    mtime_ns as i64,
                    sha256,
                    hot_rel,
                    compressed.len() as i64,
                    crate::time::now_iso(),
                ],
            )
            .map_err(|e| e.to_string())?;

        // Remove any superseded legacy uncompressed file in the same slot.
        let legacy_raw = self.sessions.join(source).join(&relpath);
        if legacy_raw.is_file() {
            let _ = std::fs::remove_file(&legacy_raw);
        }

        Ok(PutOutcome::Updated)
    }

    /// Update only the `indexed_at` timestamp for a source.
    pub fn touch_source(&self, source: &str) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE sources SET indexed_at = ?1 WHERE name = ?2",
                params![crate::time::now_iso(), source],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Import any loose legacy files (uncompressed or unindexed `.zst`) under `sessions/`
    /// into `archive.db` as hot `.zst` files, removing legacy uncompressed copies after commit.
    pub fn ingest_loose_files(&self, source_filter: Option<&str>, cancel: &AtomicBool) -> Result<(usize, u64), String> {
        // Also migrate legacy origin JSON files into `sources` so origin checks persist.
        let meta_dir = self.sessions.join(".tokpull");
        if let Ok(entries) = std::fs::read_dir(&meta_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) != Some("json") {
                    continue;
                }
                let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { continue };
                if stem == "pricing" || stem == "benchmarks" {
                    continue;
                }
                if source_filter.is_some_and(|f| f != stem) {
                    continue;
                }
                if let Ok(text) = std::fs::read_to_string(&path) {
                    if let Ok(val) = serde_json::from_str::<Value>(&text) {
                        if let Some(origin) = val.get("origin") {
                            let _ = self.set_origin_if_missing(stem, origin);
                        }
                    }
                }
            }
        }

        let loose = discover_loose_files(&self.sessions, Some(self), source_filter);
        let mut count = 0usize;
        let mut raw_bytes = 0u64;
        for file in loose {
            if cancel.load(Ordering::Relaxed) {
                return Err("cancelled".into());
            }
            let bytes = match &file.location {
                FileLocation::Raw(p) => std::fs::read(p).map_err(|e| format!("{}: {e}", p.display()))?,
                FileLocation::HotZst(p) => zstd_decompress_file(p)?,
                FileLocation::Pack { .. } => continue,
            };
            raw_bytes += bytes.len() as u64;
            self.put_hot(&file.source, &file.relpath, &bytes, file.mtime_ns)?;
            count += 1;
        }
        Ok((count, raw_bytes))
    }

    /// Pack cold hot-tier files (with `mtime_ns <= cold_before_ns`) into immutable solid
    /// project-grouped zstd packs, and garbage-collect dead or fragmented packs.
    pub fn compact(
        &mut self,
        source_filter: Option<&str>,
        cold_before_ns: i128,
        cancel: &AtomicBool,
        on_log: &mut dyn FnMut(String),
    ) -> Result<CompactStats, String> {
        let mut stats = CompactStats::default();
        let packs_dir = self.sessions.join(PACKS_DIR);
        std::fs::create_dir_all(&packs_dir).map_err(|e| e.to_string())?;

        // 1. Delete completely dead packs and identify fragmented packs (>25% dead bytes).
        let mut fragmented_pack_ids = Vec::new();
        let mut dead_packs = Vec::new();
        {
            let sql = if source_filter.is_some() {
                "SELECT p.id, p.file_name, p.uncompressed_bytes, COALESCE(SUM(f.size), 0), COUNT(f.relpath)
                 FROM packs p LEFT JOIN files f ON f.pack_id = p.id
                 WHERE p.source = ?1
                 GROUP BY p.id"
            } else {
                "SELECT p.id, p.file_name, p.uncompressed_bytes, COALESCE(SUM(f.size), 0), COUNT(f.relpath)
                 FROM packs p LEFT JOIN files f ON f.pack_id = p.id
                 GROUP BY p.id"
            };
            let mut stmt = self.conn.prepare(sql).map_err(|e| e.to_string())?;
            let mapper = |r: &rusqlite::Row<'_>| -> rusqlite::Result<(i64, String, u64, u64, i64)> {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get::<_, i64>(2)?.max(0) as u64,
                    r.get::<_, i64>(3)?.max(0) as u64,
                    r.get(4)?,
                ))
            };
            let rows: Vec<_> = if let Some(src) = source_filter {
                stmt.query_map(params![src], mapper).map_err(|e| e.to_string())?.collect()
            } else {
                stmt.query_map([], mapper).map_err(|e| e.to_string())?.collect()
            };
            for row in rows {
                let (id, file_name, total_raw, live_raw, live_count) = row.map_err(|e| e.to_string())?;
                if live_count == 0 {
                    dead_packs.push((id, file_name));
                } else if total_raw > 0 && (total_raw.saturating_sub(live_raw)) * 4 > total_raw {
                    fragmented_pack_ids.push((id, file_name));
                }
            }
        }
        for (id, file_name) in dead_packs {
            self.conn.execute("DELETE FROM packs WHERE id = ?1", params![id]).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(packs_dir.join(&file_name));
            stats.packs_removed += 1;
        }

        // 2. Collect all compaction candidates: hot files older than `cold_before_ns`
        //    plus live files from fragmented packs.
        let mut candidates: Vec<PackCandidate> = Vec::new();
        {
            let sql = if source_filter.is_some() {
                "SELECT source, relpath, size, hot_path FROM files
                 WHERE storage = 'hot' AND mtime_ns <= ?1 AND source = ?2"
            } else {
                "SELECT source, relpath, size, hot_path FROM files
                 WHERE storage = 'hot' AND mtime_ns <= ?1"
            };
            let mut stmt = self.conn.prepare(sql).map_err(|e| e.to_string())?;
            let mapper = |r: &rusqlite::Row<'_>| -> rusqlite::Result<(String, String, i64, Option<String>)> {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            };
            let rows: Vec<_> = if let Some(src) = source_filter {
                stmt.query_map(params![cold_before_ns as i64, src], mapper).map_err(|e| e.to_string())?.collect()
            } else {
                stmt.query_map(params![cold_before_ns as i64], mapper).map_err(|e| e.to_string())?.collect()
            };
            for row in rows {
                let (source, relpath, size, hot_path) = row.map_err(|e| e.to_string())?;
                let hp = hot_path.unwrap_or_else(|| format!("{relpath}.zst"));
                let full = self.sessions.join(&source).join(hp);
                if full.is_file() {
                    candidates.push(PackCandidate {
                        source,
                        relpath,
                        size: size.max(0) as u64,
                        location: FileLocation::HotZst(full),
                    });
                }
            }
        }
        for (pack_id, file_name) in &fragmented_pack_ids {
            let mut stmt = self
                .conn
                .prepare("SELECT source, relpath, size, pack_offset FROM files WHERE pack_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![pack_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?.max(0) as u64,
                        r.get::<_, i64>(3)?.max(0) as u64,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let pack_path = packs_dir.join(file_name);
            for row in rows {
                let (source, relpath, size, offset) = row.map_err(|e| e.to_string())?;
                candidates.push(PackCandidate {
                    source,
                    relpath,
                    size,
                    location: FileLocation::Pack { pack_path: pack_path.clone(), pack_id: *pack_id, offset, size },
                });
            }
        }

        if candidates.is_empty() {
            return Ok(stats);
        }

        // 3. Group candidates by (source, project_group). Merge small groups (<1 MiB) per source
        //    into a shared `_small` batch so we avoid emitting tiny packfiles.
        let mut by_source: BTreeMap<String, BTreeMap<String, Vec<PackCandidate>>> = BTreeMap::new();
        for c in candidates {
            let gk = group_key(&c.relpath);
            by_source.entry(c.source.clone()).or_default().entry(gk).or_default().push(c);
        }

        let mut batches: Vec<(String, String, Vec<PackCandidate>)> = Vec::new();
        for (source, groups) in by_source {
            let mut small: Vec<PackCandidate> = Vec::new();
            for (gk, mut items) in groups {
                let total: u64 = items.iter().map(|i| i.size).sum();
                if total < SMALL_GROUP_THRESHOLD {
                    small.extend(items);
                } else {
                    items.sort_by(|a, b| Path::new(&a.relpath).cmp(Path::new(&b.relpath)));
                    split_into_packs(&source, &gk, items, &mut batches);
                }
            }
            if !small.is_empty() {
                small.sort_by(|a, b| Path::new(&a.relpath).cmp(Path::new(&b.relpath)));
                split_into_packs(&source, "_small", small, &mut batches);
            }
        }

        let mut seq: i64 = self
            .conn
            .query_row("SELECT COALESCE(MAX(id), 0) FROM packs", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;

        let mut reader = ArchiveReader::new();
        for (source, gk, items) in batches {
            if cancel.load(Ordering::Relaxed) {
                return Err("cancelled".into());
            }
            let file_name = loop {
                seq += 1;
                let candidate_name = format!("{source}-{seq:06}.tpk");
                if !packs_dir.join(&candidate_name).exists() {
                    break candidate_name;
                }
            };
            let final_path = packs_dir.join(&file_name);
            let temp_path = fsutil::temporary_path(&final_path);

            let mut offsets: Vec<(String, u64, u64, Option<PathBuf>)> = Vec::with_capacity(items.len());
            let mut total_uncompressed: u64 = 0;

            let write_result = (|| -> Result<u64, String> {
                let out_file = File::create(&temp_path).map_err(|e| e.to_string())?;
                let mut encoder = zstd::stream::write::Encoder::new(out_file, COLD_ZSTD_LEVEL).map_err(|e| e.to_string())?;
                let _ = encoder.long_distance_matching(true);
                let _ = encoder.window_log(ZSTD_WINDOW_LOG);
                let _ = encoder.multithread(worker_threads());

                for item in &items {
                    if cancel.load(Ordering::Relaxed) {
                        return Err("cancelled".into());
                    }
                    let bytes = reader.read_location(&item.location)?;
                    let offset = total_uncompressed;
                    encoder.write_all(&bytes).map_err(|e| e.to_string())?;
                    total_uncompressed += bytes.len() as u64;
                    let hot_to_remove = match &item.location {
                        FileLocation::HotZst(p) => Some(p.clone()),
                        _ => None,
                    };
                    offsets.push((item.relpath.clone(), offset, bytes.len() as u64, hot_to_remove));
                }
                let out_file = encoder.finish().map_err(|e| e.to_string())?;
                out_file.sync_all().map_err(|e| e.to_string())?;
                drop(out_file);
                std::fs::rename(&temp_path, &final_path).map_err(|e| e.to_string())?;
                let packed_len = std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
                Ok(packed_len)
            })();

            let compressed_bytes = match write_result {
                Ok(n) => n,
                Err(e) => {
                    let _ = std::fs::remove_file(&temp_path);
                    return Err(e);
                }
            };

            // Commit the pack and all updated file pointers in one transaction.
            let tx = self.conn.transaction().map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT INTO packs (source, group_key, file_name, uncompressed_bytes, compressed_bytes, file_count, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    &source,
                    &gk,
                    &file_name,
                    total_uncompressed as i64,
                    compressed_bytes as i64,
                    offsets.len() as i64,
                    crate::time::now_iso(),
                ],
            )
            .map_err(|e| e.to_string())?;
            let pack_id = tx.last_insert_rowid();
            for (relpath, offset, size, _) in &offsets {
                // Proportional compressed byte estimate for accounting.
                let approx_comp = if total_uncompressed > 0 {
                    ((*size as u128 * compressed_bytes as u128) / total_uncompressed as u128) as i64
                } else {
                    0
                };
                tx.execute(
                    "UPDATE files
                     SET storage = 'pack', hot_path = NULL, pack_id = ?1, pack_offset = ?2, compressed_bytes = ?3
                     WHERE source = ?4 AND relpath = ?5",
                    params![pack_id, *offset as i64, approx_comp, &source, relpath],
                )
                .map_err(|e| e.to_string())?;
            }
            tx.commit().map_err(|e| e.to_string())?;

            // Remove old hot files only after the database commit succeeds.
            let source_root = self.sessions.join(&source);
            for (_, _, _, hot_to_remove) in offsets {
                if let Some(path) = hot_to_remove {
                    let _ = std::fs::remove_file(&path);
                    prune_empty_parents(path.parent(), &source_root);
                }
            }

            stats.packs_created += 1;
            stats.files_packed += items.len();
            stats.raw_bytes += total_uncompressed;
            stats.packed_bytes += compressed_bytes;
            on_log(format!(
                "packed {file_name}: {} files, {:.1} MB -> {:.1} MB",
                items.len(),
                total_uncompressed as f64 / 1e6,
                compressed_bytes as f64 / 1e6,
            ));
        }

        // Remove fragmented packs that are now completely unreferenced.
        for (id, file_name) in fragmented_pack_ids {
            let remaining: i64 = self
                .conn
                .query_row("SELECT COUNT(*) FROM files WHERE pack_id = ?1", params![id], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            if remaining == 0 {
                self.conn.execute("DELETE FROM packs WHERE id = ?1", params![id]).map_err(|e| e.to_string())?;
                let _ = std::fs::remove_file(packs_dir.join(&file_name));
                stats.packs_removed += 1;
            }
        }

        Ok(stats)
    }

    fn all_indexed_files(&self, source_filter: Option<&str>) -> Result<Vec<CollectedFile>, String> {
        let sql = if source_filter.is_some() {
            "SELECT f.source, f.relpath, f.size, f.mtime_ns, f.storage, f.hot_path, f.pack_id, f.pack_offset, p.file_name
             FROM files f LEFT JOIN packs p ON p.id = f.pack_id
             WHERE f.source = ?1"
        } else {
            "SELECT f.source, f.relpath, f.size, f.mtime_ns, f.storage, f.hot_path, f.pack_id, f.pack_offset, p.file_name
             FROM files f LEFT JOIN packs p ON p.id = f.pack_id"
        };
        let mut stmt = self.conn.prepare(sql).map_err(|e| e.to_string())?;
        let mapper = |r: &rusqlite::Row<'_>| -> rusqlite::Result<(String, String, i64, i64, String, Option<String>, Option<i64>, Option<i64>, Option<String>)> {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
            ))
        };
        let rows: Vec<_> = if let Some(src) = source_filter {
            stmt.query_map(params![src], mapper).map_err(|e| e.to_string())?.collect()
        } else {
            stmt.query_map([], mapper).map_err(|e| e.to_string())?.collect()
        };
        let packs_dir = self.sessions.join(PACKS_DIR);
        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let (source, relpath, size, mtime_ns, storage, hot_path, pack_id, pack_offset, file_name) =
                row.map_err(|e| e.to_string())?;
            let size = size.max(0) as u64;
            let location = if storage == "pack" {
                let Some(pack_id) = pack_id else { continue };
                let Some(file_name) = file_name else { continue };
                FileLocation::Pack {
                    pack_path: packs_dir.join(file_name),
                    pack_id,
                    offset: pack_offset.unwrap_or(0).max(0) as u64,
                    size,
                }
            } else {
                let hp = hot_path.unwrap_or_else(|| format!("{relpath}.zst"));
                FileLocation::HotZst(self.sessions.join(&source).join(hp))
            };
            out.push(CollectedFile { source, relpath, size, mtime_ns: mtime_ns as i128, location });
        }
        Ok(out)
    }

    /// Look up one file by `(source, relpath)` in the index.
    pub fn find_one(&self, source: &str, relpath: &str) -> Result<Option<CollectedFile>, String> {
        let row: Option<(i64, i64, String, Option<String>, Option<i64>, Option<i64>, Option<String>)> = self
            .conn
            .query_row(
                "SELECT f.size, f.mtime_ns, f.storage, f.hot_path, f.pack_id, f.pack_offset, p.file_name
                 FROM files f LEFT JOIN packs p ON p.id = f.pack_id
                 WHERE f.source = ?1 AND f.relpath = ?2",
                params![source, relpath],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((size, mtime_ns, storage, hot_path, pack_id, pack_offset, file_name)) = row else {
            return Ok(None);
        };
        let size = size.max(0) as u64;
        let location = if storage == "pack" {
            let (Some(pack_id), Some(file_name)) = (pack_id, file_name) else { return Ok(None) };
            FileLocation::Pack {
                pack_path: self.sessions.join(PACKS_DIR).join(file_name),
                pack_id,
                offset: pack_offset.unwrap_or(0).max(0) as u64,
                size,
            }
        } else {
            let hp = hot_path.unwrap_or_else(|| format!("{relpath}.zst"));
            FileLocation::HotZst(self.sessions.join(source).join(hp))
        };
        Ok(Some(CollectedFile {
            source: source.to_string(),
            relpath: relpath.to_string(),
            size,
            mtime_ns: mtime_ns as i128,
            location,
        }))
    }

    /// Find indexed files in `source` whose relative path contains `needle`.
    pub fn find_matching(&self, source: &str, needle: &str) -> Result<Vec<(String, u64)>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT relpath, size FROM files WHERE source = ?1 AND instr(relpath, ?2) > 0")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![source, needle], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?.max(0) as u64)))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }
}

fn split_into_packs<T>(source: &str, group: &str, items: Vec<T>, out: &mut Vec<(String, String, Vec<T>)>)
where
    T: HasSize,
{
    let mut current: Vec<T> = Vec::new();
    let mut bytes: u64 = 0;
    for item in items {
        let sz = item.item_size();
        if !current.is_empty() && bytes + sz > PACK_TARGET_UNCOMPRESSED {
            out.push((source.to_string(), group.to_string(), std::mem::take(&mut current)));
            bytes = 0;
        }
        bytes += sz;
        current.push(item);
    }
    if !current.is_empty() {
        out.push((source.to_string(), group.to_string(), current));
    }
}

trait HasSize {
    fn item_size(&self) -> u64;
}

impl HasSize for CollectedFile {
    fn item_size(&self) -> u64 {
        self.size
    }
}

// Local helper trait impl for Candidate inside compact is not allowed across scopes;
// let's make Candidate module-private instead.
#[derive(Clone)]
struct PackCandidate {
    source: String,
    relpath: String,
    size: u64,
    location: FileLocation,
}

impl HasSize for PackCandidate {
    fn item_size(&self) -> u64 {
        self.size
    }
}

fn walk_files(folder: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_symlink() {
            continue;
        }
        let path = entry.path();
        if kind.is_dir() {
            walk_files(&path, out);
        } else if kind.is_file() {
            out.push(path);
        }
    }
}

/// Find loose files on disk under `sessions/<source>/` that are not already tracked in `archive`.
fn discover_loose_files(sessions: &Path, archive: Option<&Archive>, source_filter: Option<&str>) -> Vec<CollectedFile> {
    let mut indexed_keys: HashSet<(String, String)> = HashSet::new();
    if let Some(arch) = archive {
        if let Ok(indexed) = arch.all_indexed_files(source_filter) {
            for item in indexed {
                indexed_keys.insert((item.source, item.relpath));
            }
        }
    }

    let mut folders: Vec<PathBuf> = match std::fs::read_dir(sessions) {
        Ok(entries) => entries.filter_map(|e| e.ok()).map(|e| e.path()).collect(),
        Err(_) => Vec::new(),
    };
    folders.sort();

    let mut found_map: BTreeMap<(String, String), CollectedFile> = BTreeMap::new();
    for folder in folders {
        let Some(name) = folder.file_name().map(|n| n.to_string_lossy().into_owned()) else { continue };
        if name.starts_with('.') {
            continue;
        }
        if source_filter.is_some_and(|f| f != name) {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&folder) else { continue };
        if !meta.is_dir() {
            continue;
        }
        let mut paths = Vec::new();
        walk_files(&folder, &mut paths);
        for path in paths {
            let rel_raw = path.strip_prefix(&folder).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            let Some((logical, is_zst)) = logical_relpath(&rel_raw) else { continue };
            let key = (name.clone(), logical.clone());
            if indexed_keys.contains(&key) {
                continue;
            }
            let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            let mtime_ns = file_mtime_ns(&path);
            let location = if is_zst { FileLocation::HotZst(path) } else { FileLocation::Raw(path) };
            // Prefer `.zst` over raw if both exist unindexed.
            let replace = match found_map.get(&key) {
                None => true,
                Some(prev) => matches!(prev.location, FileLocation::Raw(_)) && is_zst,
            };
            if replace {
                found_map.insert(key, CollectedFile { source: name.clone(), relpath: logical, size, mtime_ns, location });
            }
        }
    }
    found_map.into_values().collect()
}

/// Every collected session file (indexed hot/packed + any loose legacy files), sorted in
/// component-wise `PathBuf` order to match Python `sorted(folder.rglob("*"))`.
pub fn list_collected_files(sessions: &Path) -> Vec<CollectedFile> {
    let archive = Archive::open_readonly(sessions).ok().flatten();
    let mut files = match &archive {
        Some(arch) => arch.all_indexed_files(None).unwrap_or_default(),
        None => Vec::new(),
    };
    files.extend(discover_loose_files(sessions, archive.as_ref(), None));
    files.sort_by(|a, b| a.source.cmp(&b.source).then_with(|| Path::new(&a.relpath).cmp(Path::new(&b.relpath))));
    files
}

/// Reader with a single-pack decompression cache so sequential scans across a pack
/// decompress each packfile only once.
pub struct ArchiveReader {
    cached_pack: Option<(i64, Vec<u8>)>,
}

impl Default for ArchiveReader {
    fn default() -> Self {
        Self::new()
    }
}

impl ArchiveReader {
    pub fn new() -> Self {
        Self { cached_pack: None }
    }

    pub fn read_bytes(&mut self, file: &CollectedFile) -> Result<Vec<u8>, String> {
        self.read_location(&file.location)
    }

    pub fn read_location(&mut self, location: &FileLocation) -> Result<Vec<u8>, String> {
        match location {
            FileLocation::Raw(path) => std::fs::read(path).map_err(|e| format!("{}: {e}", path.display())),
            FileLocation::HotZst(path) => zstd_decompress_file(path),
            FileLocation::Pack { pack_path, pack_id, offset, size } => {
                let hit = self.cached_pack.as_ref().is_some_and(|(id, _)| id == pack_id);
                if !hit {
                    let decompressed = zstd_decompress_file(pack_path)?;
                    self.cached_pack = Some((*pack_id, decompressed));
                }
                let (_, buf) = self.cached_pack.as_ref().unwrap();
                let start = *offset as usize;
                let end = start.saturating_add(*size as usize);
                if end > buf.len() {
                    return Err(format!("{}: slice {start}..{end} out of bounds ({})", pack_path.display(), buf.len()));
                }
                Ok(buf[start..end].to_vec())
            }
        }
    }
}

/// Reimport an existing sessions folder into a compressed archive (either in-place or into a
/// fresh target folder), then pack eligible cold files into solid zstd packs.
pub fn migrate_sessions(
    from: &Path,
    to: &Path,
    cold_before_ns: i128,
    cancel: &AtomicBool,
    on_log: &mut dyn FnMut(String),
) -> Result<MigrateStats, String> {
    std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
    let in_place = from.canonicalize().ok() == to.canonicalize().ok();

    let mut archive = Archive::open(to)?;
    let mut stats = MigrateStats::default();

    if in_place {
        let (count, raw) = archive.ingest_loose_files(None, cancel)?;
        stats.files_imported = count;
        stats.raw_bytes = raw;
    } else {
        // Copy top-level metadata files (limits.jsonl, pricing/benchmarks caches) without touching `from`.
        let limits = from.join("limits.jsonl");
        if limits.is_file() {
            let _ = std::fs::copy(&limits, to.join("limits.jsonl"));
        }
        for cache_name in ["pricing.json", "benchmarks.json"] {
            let src_cache = from.join(".tokpull").join(cache_name);
            if src_cache.is_file() {
                let _ = std::fs::copy(&src_cache, to.join(".tokpull").join(cache_name));
            }
        }
        // Import source origins from `from/.tokpull/<source>.json` and `from/.tokpull/archive.db`.
        let src_meta = from.join(".tokpull");
        if let Ok(entries) = std::fs::read_dir(&src_meta) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) != Some("json") {
                    continue;
                }
                let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { continue };
                if stem == "pricing" || stem == "benchmarks" {
                    continue;
                }
                if let Ok(text) = std::fs::read_to_string(&path) {
                    if let Ok(val) = serde_json::from_str::<Value>(&text) {
                        if let Some(origin) = val.get("origin") {
                            let _ = archive.set_origin_if_missing(stem, origin);
                        }
                    }
                }
            }
        }
        if let Ok(Some(src_arch)) = Archive::open_readonly(from) {
            let mut stmt = src_arch.conn.prepare("SELECT name, origin FROM sources").map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (name, origin_text) = row.map_err(|e| e.to_string())?;
                if let Ok(origin) = serde_json::from_str::<Value>(&origin_text) {
                    let _ = archive.set_origin_if_missing(&name, &origin);
                }
            }
        }

        let files = list_collected_files(from);
        let mut reader = ArchiveReader::new();
        for file in files {
            if cancel.load(Ordering::Relaxed) {
                return Err("cancelled".into());
            }
            let bytes = reader.read_bytes(&file)?;
            stats.raw_bytes += bytes.len() as u64;
            archive.put_hot(&file.source, &file.relpath, &bytes, file.mtime_ns)?;
            stats.files_imported += 1;
            if stats.files_imported % 200 == 0 {
                on_log(format!("imported {} files ({:.1} MB raw)...", stats.files_imported, stats.raw_bytes as f64 / 1e6));
            }
        }
    }

    stats.compact = archive.compact(None, cold_before_ns, cancel, on_log)?;
    stats.hot_bytes = archive
        .conn
        .query_row("SELECT COALESCE(SUM(compressed_bytes), 0) FROM files WHERE storage = 'hot'", [], |r| r.get::<_, i64>(0))
        .unwrap_or(0)
        .max(0) as u64;
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hot_and_cold_pack_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = dir.path();
        let mut archive = Archive::open(sessions).unwrap();

        let old_mtime: i128 = 1_700_000_000_123_456_789;
        let new_mtime: i128 = cutoff_mtime_ns(0);
        let payload_a = format!("{{\"msg\":\"{}\"}}\n", "hello world ".repeat(500));
        let payload_b = format!("{{\"msg\":\"{}\"}}\n", "hello world ".repeat(600));
        let payload_c = "{\"fresh\":true}\n";

        assert_eq!(archive.put_hot("local-claude", "proj/a.jsonl", payload_a.as_bytes(), old_mtime).unwrap(), PutOutcome::Updated);
        assert_eq!(archive.put_hot("local-claude", "proj/a.jsonl", payload_a.as_bytes(), old_mtime).unwrap(), PutOutcome::Unchanged);
        assert_eq!(archive.put_hot("local-claude", "proj/b.jsonl", payload_b.as_bytes(), old_mtime).unwrap(), PutOutcome::Updated);
        assert_eq!(archive.put_hot("local-claude", "proj/c.jsonl", payload_c.as_bytes(), new_mtime).unwrap(), PutOutcome::Updated);

        // Hot files exist on disk with preserved mtime.
        let hot_a = sessions.join("local-claude/proj/a.jsonl.zst");
        assert!(hot_a.is_file());
        assert_eq!(file_mtime_ns(&hot_a), old_mtime);

        // Compact files older than 7 days: a and b pack, c stays hot.
        let cancel = AtomicBool::new(false);
        let stats = archive.compact(None, cutoff_mtime_ns(7), &cancel, &mut |_| {}).unwrap();
        assert_eq!(stats.packs_created, 1);
        assert_eq!(stats.files_packed, 2);
        assert!(!hot_a.exists());
        assert!(sessions.join("local-claude/proj/c.jsonl.zst").is_file());

        // Read back through list_collected_files + ArchiveReader in logical order.
        let listed = list_collected_files(sessions);
        let names: Vec<_> = listed.iter().map(|f| f.relpath.as_str()).collect();
        assert_eq!(names, ["proj/a.jsonl", "proj/b.jsonl", "proj/c.jsonl"]);
        assert_eq!(listed[0].mtime_ns, old_mtime);
        assert!(matches!(listed[0].location, FileLocation::Pack { .. }));
        assert!(matches!(listed[2].location, FileLocation::HotZst(_)));

        let mut reader = ArchiveReader::new();
        assert_eq!(reader.read_bytes(&listed[0]).unwrap(), payload_a.as_bytes());
        assert_eq!(reader.read_bytes(&listed[1]).unwrap(), payload_b.as_bytes());
        assert_eq!(reader.read_bytes(&listed[2]).unwrap(), payload_c.as_bytes());

        // Slice read matches too.
        if let FileLocation::Pack { pack_path, offset, size, .. } = &listed[1].location {
            assert_eq!(zstd_decompress_slice(pack_path, *offset, *size).unwrap(), payload_b.as_bytes());
        } else {
            panic!("expected packed file");
        }

        // Updating a packed file moves it back to hot; repacking collects dead pack.
        let updated_a = "{\"updated\":1}\n";
        assert_eq!(archive.put_hot("local-claude", "proj/a.jsonl", updated_a.as_bytes(), new_mtime).unwrap(), PutOutcome::Updated);
        let found = archive.find_one("local-claude", "proj/a.jsonl").unwrap().unwrap();
        assert!(matches!(found.location, FileLocation::HotZst(_)));
        assert_eq!(reader.read_bytes(&found).unwrap(), updated_a.as_bytes());

        let stats2 = archive.compact(None, cutoff_mtime_ns(-1), &cancel, &mut |_| {}).unwrap();
        assert_eq!(stats2.packs_removed, 1);
        assert_eq!(stats2.packs_created, 1);
        let listed2 = list_collected_files(sessions);
        assert_eq!(reader.read_bytes(&listed2[0]).unwrap(), updated_a.as_bytes());
        assert_eq!(reader.read_bytes(&listed2[1]).unwrap(), payload_b.as_bytes());
        assert_eq!(reader.read_bytes(&listed2[2]).unwrap(), payload_c.as_bytes());
    }

    #[test]
    fn mixed_legacy_and_archive_files_sort_in_path_order() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = dir.path();
        let proj = sessions.join("local-claude/proj");
        std::fs::create_dir_all(&proj).unwrap();
        std::fs::write(proj.join("legacy.jsonl"), "{\"x\":1}\n").unwrap();

        let archive = Archive::open(sessions).unwrap();
        archive.put_hot("local-claude", "proj/archived.jsonl", b"{\"x\":2}\n", 1_700_000_000_000_000_000).unwrap();

        let listed = list_collected_files(sessions);
        let names: Vec<_> = listed.iter().map(|f| f.relpath.as_str()).collect();
        assert_eq!(names, ["proj/archived.jsonl", "proj/legacy.jsonl"]);
    }
}
