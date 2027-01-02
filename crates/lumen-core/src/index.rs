//! The on-disk index: one SQLite file (WAL), a row per file, and an FTS5
//! trigram table over names, pinyin and folders so substring search in any
//! language is instant.

use crate::kind::Kind;
use anyhow::{bail, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

pub const SCHEMA_VERSION: i64 = 3;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS files (
    id          INTEGER PRIMARY KEY,
    path        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    name_py     TEXT NOT NULL DEFAULT '',
    parent      TEXT NOT NULL,
    ext         TEXT NOT NULL,
    kind        INTEGER NOT NULL,
    size        INTEGER NOT NULL,
    mtime       INTEGER NOT NULL,
    ctime       INTEGER NOT NULL,
    first_gen   INTEGER NOT NULL,
    seen_gen    INTEGER NOT NULL,
    changed_gen INTEGER NOT NULL,
    hash        TEXT,
    stamp       BLOB,
    cloud       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS files_kind_mtime ON files(kind, mtime DESC);
CREATE INDEX IF NOT EXISTS files_mtime ON files(mtime DESC);
CREATE INDEX IF NOT EXISTS files_size ON files(size DESC);
CREATE INDEX IF NOT EXISTS files_parent ON files(parent);
CREATE INDEX IF NOT EXISTS files_seen ON files(seen_gen);
-- CV is too short for trigrams. Keep this predicate in sync with Rule::name_sources.
CREATE INDEX IF NOT EXISTS files_cv ON files(id) WHERE name GLOB '[Cc][Vv]*';

CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
    name, name_py, parent,
    content='files', content_rowid='id',
    tokenize='trigram'
);

-- Name and folder never change for a given path, so rescans that only touch
-- size/mtime/seen_gen leave the full-text index alone.
CREATE TRIGGER IF NOT EXISTS files_ad AFTER DELETE ON files BEGIN
    INSERT INTO files_fts(files_fts, rowid, name, name_py, parent)
    VALUES ('delete', old.id, old.name, old.name_py, old.parent);
END;
CREATE TRIGGER IF NOT EXISTS files_au AFTER UPDATE OF name, name_py, parent ON files BEGIN
    INSERT INTO files_fts(files_fts, rowid, name, name_py, parent)
    VALUES ('delete', old.id, old.name, old.name_py, old.parent);
    INSERT INTO files_fts(rowid, name, name_py, parent)
    VALUES (new.id, new.name, new.name_py, new.parent);
END;

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Trigrams cannot look up a single character or a pair. Rust supplies
-- space-separated CJK tokens. The ascii tokenizer preserves every non-ASCII
-- codepoint verbatim, including kana marks. Only field membership matters.
CREATE VIRTUAL TABLE IF NOT EXISTS files_cjk USING fts5(
    name, parent, content='', contentless_delete=1, detail=column, tokenize='ascii'
);
-- Collect only actual inserts/name changes, not every UPSERT on a rescan.
-- An older writer can leave work queued. Readers then use literal matching.
CREATE TABLE IF NOT EXISTS cjk_pending (id INTEGER PRIMARY KEY);
CREATE TRIGGER IF NOT EXISTS files_cjk_au AFTER UPDATE OF name, parent ON files BEGIN
    DELETE FROM files_cjk WHERE rowid = old.id;
    INSERT OR IGNORE INTO cjk_pending VALUES (new.id);
END;
CREATE TRIGGER IF NOT EXISTS files_cjk_ad AFTER DELETE ON files BEGIN
    DELETE FROM files_cjk WHERE rowid = old.id;
    DELETE FROM cjk_pending WHERE id = old.id;
END;

-- v2: the words inside documents. One row per readable file, keyed by the
-- file's id. files_version drops the row on a version change.
CREATE TABLE IF NOT EXISTS content (
    id    INTEGER PRIMARY KEY,
    mtime INTEGER NOT NULL,
    size  INTEGER NOT NULL,
    body  TEXT NOT NULL DEFAULT '',
    ocr   INTEGER NOT NULL DEFAULT 0
);
-- v3: the index holds the text split by cjk::index_text (CJK runs as
-- overlapping two-character pieces), written from Rust; the stored body above
-- is only for snippets.
CREATE VIRTUAL TABLE IF NOT EXISTS content_fts USING fts5(
    toks, content='', contentless_delete=1,
    tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS content_ad3 AFTER DELETE ON content BEGIN
    DELETE FROM content_fts WHERE rowid = old.id;
END;
CREATE TRIGGER IF NOT EXISTS files_ad_content AFTER DELETE ON files BEGIN
    DELETE FROM content WHERE id = old.id;
END;

-- v0.6: one sentence vector per file for semantic search (see semantic.rs).
-- files_version also drops stale vectors. An empty vec means
-- the model had nothing for it.
CREATE TABLE IF NOT EXISTS vectors (
    id    INTEGER PRIMARY KEY,
    mtime INTEGER NOT NULL,
    size  INTEGER NOT NULL,
    model INTEGER NOT NULL,
    vec   BLOB NOT NULL
);
CREATE TRIGGER IF NOT EXISTS files_ad_vectors AFTER DELETE ON files BEGIN
    DELETE FROM vectors WHERE id = old.id;
END;

-- A distinct cache for descriptions made strictly from names and folders.
-- A previously indexed body may still be on disk while search is disabled.
CREATE TABLE IF NOT EXISTS name_vectors (
    id    INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    mtime INTEGER NOT NULL,
    size  INTEGER NOT NULL,
    model INTEGER NOT NULL,
    vec   BLOB NOT NULL
);

-- v0.8: files the user opened from Lumen, so search puts them first.
CREATE TABLE IF NOT EXISTS opens (
    id    INTEGER PRIMARY KEY,
    count INTEGER NOT NULL,
    last  INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS files_ad_opens AFTER DELETE ON files BEGIN
    DELETE FROM opens WHERE id = old.id;
END;

-- Only the most recent interaction per file. Never store search text.
CREATE TABLE IF NOT EXISTS file_activity (
    seq     INTEGER PRIMARY KEY,
    file_id INTEGER NOT NULL UNIQUE,
    opened  INTEGER NOT NULL,
    at      INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS files_ad_activity AFTER DELETE ON files BEGIN
    DELETE FROM file_activity WHERE file_id = old.id;
END;
"#;

// Scans can use separate version checks and inserts even when too few
// rows remain to offset the cost of rebuilding both insert triggers.
const BULK_INSERT_MIN: usize = 4;
const DEFER_INDEXES_MIN: usize = 6;
const PROBE_MISS_LIMIT: usize = 8;
// A lone new path is common even in a mostly unchanged folder.
const APPEND_RUN: u8 = 2;

// Shared by schema creation and bulk writes. Update and delete triggers stay
// installed throughout the bulk transaction.
const INSERT_TRIGGERS: &str = r#"
CREATE TRIGGER IF NOT EXISTS files_ai AFTER INSERT ON files BEGIN
    INSERT INTO files_fts(rowid, name, name_py, parent)
    VALUES (new.id, new.name, new.name_py, new.parent);
END;
CREATE TRIGGER IF NOT EXISTS files_cjk_ai AFTER INSERT ON files BEGIN
    INSERT INTO cjk_pending VALUES (new.id);
END;
"#;

// NULL means a legacy or invalidated row awaiting the next observation.
// Offline rows keep their last complete snapshot until they are seen again.
const VERSION_TRIGGER: &str = r#"
CREATE TRIGGER IF NOT EXISTS files_version AFTER UPDATE OF stamp, size, mtime, cloud ON files
WHEN old.stamp IS NOT new.stamp OR old.size <> new.size OR old.mtime <> new.mtime OR old.cloud <> new.cloud
BEGIN
    UPDATE files SET hash = NULL WHERE id = new.id AND hash IS NOT NULL;
    DELETE FROM content WHERE id = new.id;
    DELETE FROM vectors WHERE id = new.id;
END;
CREATE TRIGGER IF NOT EXISTS files_version_names AFTER UPDATE OF stamp, size, mtime, cloud ON files
WHEN old.stamp IS NOT new.stamp OR old.size <> new.size OR old.mtime <> new.mtime OR old.cloud <> new.cloud
BEGIN
    DELETE FROM name_vectors WHERE id = new.id;
END;
"#;

// Bulk writes can resolve a path conflict with the cached updates below.
// Keep their insert free of the update program and its version triggers.
macro_rules! insert_file {
    ($conflict:literal) => {
        concat!(
            r#"
INSERT INTO files (path, name, name_py, parent, ext, kind, size, mtime, ctime,
                   first_gen, seen_gen, changed_gen, cloud, stamp)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?10, ?11, ?12)
ON CONFLICT(path) "#,
            $conflict
        )
    };
}

const APPEND: &str = insert_file!("DO NOTHING");
const UPSERT: &str = insert_file!(
    r#"DO UPDATE SET
    seen_gen    = excluded.seen_gen,
    changed_gen = CASE WHEN files.size <> excluded.size OR files.mtime <> excluded.mtime
                         OR files.stamp IS NOT excluded.stamp OR files.cloud <> excluded.cloud
                       THEN excluded.seen_gen ELSE files.changed_gen END,
    stamp       = excluded.stamp,
    ctime       = excluded.ctime,
    size        = excluded.size,
    mtime       = excluded.mtime,
    kind        = excluded.kind,
    cloud       = excluded.cloud
"#
);

// Replayed watcher events still count as observations, but need not rewrite
// the row and its secondary indexes. Compare every mutable UPSERT field.
static LIVE_UPSERT: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
    format!(
        "{UPSERT}
         WHERE files.seen_gen <> excluded.seen_gen OR files.size <> excluded.size
            OR files.mtime <> excluded.mtime OR files.ctime <> excluded.ctime
            OR files.kind <> excluded.kind OR files.cloud <> excluded.cloud
            OR files.stamp IS NOT excluded.stamp"
    )
});

/// A file as the index knows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileRecord {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub parent: String,
    pub ext: String,
    pub kind: Kind,
    pub size: i64,
    pub mtime: i64,
    /// On an external drive that is not plugged in right now.
    pub offline: bool,
    /// In iCloud Drive or a cloud sync folder and not downloaded to this Mac.
    pub cloud: bool,
    /// The cloud service that syncs it, from where it lies (v0.9): iCloud
    /// Drive, Dropbox, OneDrive, Google Drive …, downloaded or not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<crate::config::Provider>,
    /// Where the query matched inside the file, when it matched the words
    /// rather than the name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
    /// Left and right clip boundaries for literal snippets. Each side is
    /// None at the document end, otherwise true if the omitted neighbor is
    /// a word character. No additional document text crosses the bridge.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet_edges: Option<[Option<bool>; 2]>,
    /// The snippet's text was read by OCR (a scanned PDF, an image).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ocr: bool,
}

impl FileRecord {
    pub(crate) const COLS: &'static str =
        "f.id, f.path, f.name, f.parent, f.ext, f.kind, f.size, f.mtime, f.cloud";

    pub(crate) fn from_row(r: &rusqlite::Row) -> rusqlite::Result<FileRecord> {
        Self::from_row_with_offline(r, |path| crate::config::volume_offline(Path::new(path)))
    }

    pub(crate) fn from_row_with_offline(
        r: &rusqlite::Row,
        offline: impl FnOnce(&str) -> bool,
    ) -> rusqlite::Result<FileRecord> {
        let path: String = r.get(1)?;
        Ok(FileRecord {
            id: r.get(0)?,
            offline: offline(&path),
            provider: crate::config::provider_of(&path, home()),
            snippet: None,
            snippet_edges: None,
            ocr: false,
            path,
            name: r.get(2)?,
            parent: r.get(3)?,
            ext: r.get(4)?,
            kind: Kind::from_i64(r.get(5)?).unwrap_or(Kind::Document),
            size: r.get(6)?,
            mtime: r.get(7)?,
            cloud: r.get::<_, i64>(8)? != 0,
        })
    }
}

/// Everything the writer needs to store one file.
#[derive(Debug, Clone)]
pub struct NewFile {
    pub path: String,
    pub name: String,
    pub name_py: String,
    pub parent: String,
    pub ext: String,
    pub kind: Kind,
    pub size: i64,
    pub mtime: i64,
    pub ctime: i64,
    pub cloud: bool,
}

impl NewFile {
    pub fn from_path(path: &Path, kind: Kind, meta: &std::fs::Metadata) -> Option<NewFile> {
        let file_name = path.file_name()?.to_string_lossy().into_owned();
        let placeholder = crate::config::icloud_placeholder(&file_name).map(str::to_string);
        // Shown and searched precomposed; `path` keeps the disk's spelling.
        let name = crate::nfc(&placeholder.unwrap_or(file_name)).into_owned();
        let parent = path
            .parent()
            .map(|p| crate::nfc(&p.to_string_lossy()).into_owned())
            .unwrap_or_default();
        let ext = Path::new(&name)
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let mut file = NewFile {
            path: path.to_string_lossy().into_owned(),
            name_py: crate::name_key(&name),
            name,
            parent,
            ext,
            kind,
            size: 0,
            mtime: 0,
            ctime: 0,
            cloud: false,
        };
        file.refresh(meta);
        Some(file)
    }

    pub(crate) fn refresh(&mut self, meta: &std::fs::Metadata) {
        self.cloud = is_cloud(Path::new(&self.path), meta);
        // A placeholder's own size is a few hundred bytes of plist, not the file's.
        self.size = if self.cloud && !is_dataless(meta) {
            0
        } else {
            meta.len() as i64
        };
        self.mtime = meta.modified().ok().map(unix).unwrap_or(0);
        self.ctime = meta.created().ok().map(unix).unwrap_or(self.mtime);
    }

    fn upsert(
        &self,
        stmt: &mut rusqlite::CachedStatement,
        gen: i64,
        stamp: Option<&[u8]>,
    ) -> rusqlite::Result<usize> {
        stmt.execute(params![
            self.path,
            self.name,
            self.name_py,
            self.parent,
            self.ext,
            self.kind.as_i64(),
            self.size,
            self.mtime,
            self.ctime,
            gen,
            self.cloud as i64,
            stamp
        ])
    }
}

/// The home folder, looked up once (labels every result's provider).
pub(crate) fn home() -> Option<&'static Path> {
    static HOME: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    HOME.get_or_init(dirs::home_dir).as_deref()
}

/// The file's bytes are on this Mac right now: it exists and is neither an
/// iCloud placeholder nor a dataless cloud file. Every path that opens a
/// file's contents in the background (text, OCR, duplicate hashes) asks this
/// first, at the moment of reading: the index's `cloud` flag can be older
/// than an eviction ("Remove Download", Optimize Storage, a File Provider
/// freeing space), and opening a dataless file makes macOS download it.
/// Looking at the metadata never does.
pub fn is_local(path: &Path) -> bool {
    local_file_size(path).is_some()
}

/// Return a size hint from the same check that rejects cloud placeholders.
pub(crate) fn local_file_size(path: &Path) -> Option<u64> {
    let meta = std::fs::metadata(path).ok()?;
    (meta.is_file() && !is_cloud(path, &meta)).then_some(meta.len())
}

/// Not downloaded from iCloud: a ".name.icloud" placeholder (macOS 13 and
/// earlier) or a dataless file (macOS 14+, SF_DATALESS; also every File
/// Provider sync folder in ~/Library/CloudStorage: Dropbox, OneDrive,
/// Google Drive …). Reading one would
/// make macOS download it, so Lumen never opens these.
pub fn is_cloud(path: &Path, meta: &std::fs::Metadata) -> bool {
    is_dataless(meta)
        || path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(crate::config::icloud_placeholder)
            .is_some()
}

#[cfg(target_os = "macos")]
fn is_dataless(meta: &std::fs::Metadata) -> bool {
    use std::os::macos::fs::MetadataExt;
    const SF_DATALESS: u32 = 0x4000_0000;
    meta.st_flags() & SF_DATALESS != 0
}

#[cfg(not(target_os = "macos"))]
fn is_dataless(_meta: &std::fs::Metadata) -> bool {
    false
}

pub(crate) fn unix(t: std::time::SystemTime) -> i64 {
    match t.duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => d.as_secs() as i64,
        Err(e) => -(e.duration().as_secs() as i64),
    }
}

/// A count or offset for SQL: clamped, since `usize as i64` wraps to -1.
pub(crate) fn sql_int(n: usize) -> i64 {
    i64::try_from(n).unwrap_or(i64::MAX)
}

pub(crate) fn now() -> i64 {
    unix(std::time::SystemTime::now())
}

pub struct Index {
    path: PathBuf,
    // Fields drop in declaration order. Close the read-only handles first
    // so the writable connection can checkpoint the WAL on clean shutdown.
    snapshot_reader: Mutex<Option<SnapshotReader>>,
    summary_reader: Mutex<Option<SummaryReader>>,
    pub(crate) semantic_reader: Mutex<Option<crate::semantic::Reader>>,
    // Only a completed full OCR pass can leave a writer here. Drop it
    // before the main connection so the last close can checkpoint the WAL.
    ocr_writer: Mutex<Option<crate::content::OcrWriter>>,
    conn: Mutex<Connection>,
    pub(crate) search_cache: Mutex<crate::search::SearchCache>,
    pub(crate) content_search: Arc<AtomicBool>,
    /// OCR has its own preference because it changes which content jobs are
    /// eligible while full-text search may stay enabled.
    pub(crate) ocr_enabled: Arc<AtomicBool>,
}

/// Keep the long-lived reader and writer connections bounded.
/// SQLite interprets a negative cache size as a target in KiB.
pub(crate) const READER_CACHE_KIB: i64 = 32_768;
pub(crate) const WRITER_CACHE_KIB: i64 = 8_192;
// Sequential checks and counts have little page reuse. Keep them out of
// the search connection's page cache and off its mutex.
pub(crate) const BULK_READ_CACHE_KIB: i64 = 256;
// The semantic reader stays open between queries. Leave room for result
// lookups without retaining as many pages from the initial vector scan.
const SEMANTIC_PAGE_CACHE_KIB: i64 = 192;
// Counts walk one tree at a time. SQLite pins the active cursor's pages
// even when a large page or a deep tree exceeds this soft target.
const SNAPSHOT_CACHE_KIB: i64 = 16;
// Summaries retain their connection between refreshes. Keep a smaller
// cache here without changing short-lived bulk reads or search.
pub(crate) const SUMMARY_CACHE_KIB: i64 = 128;

/// Why the on-disk cache was moved aside before a fresh index was created.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RecoveryReason {
    Corrupt,
    VersionMismatch,
}

/// The old database remains available under a timestamped damaged name. The
/// index is a cache, so rebuilding it never touches the user's files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexRecovery {
    pub reason: RecoveryReason,
    pub backup_created: bool,
}

// Keep the versioned entries with the connection that produced them.
// Long summary scans must not evict search pages or block status snapshots.
struct SummaryReader {
    conn: Connection,
    memo: std::collections::HashMap<&'static str, Memo>,
}

struct Memo {
    version: i64,
    since: i64,
    until: i64,
    value: Box<dyn std::any::Any + Send>,
}

// PRAGMA data_version is only comparable on the same connection. This
// reader never writes, so even commits on Index::conn invalidate the counts.
struct SnapshotReader {
    conn: Connection,
    cached: Option<SnapshotCounts>,
}

impl SnapshotReader {
    fn open(path: &Path) -> Result<Self> {
        let conn = open_private_reader(path)?;
        // With a shared SQLite page pool, a tiny per-reader limit can
        // recycle interactive pages first. Keep the previous target for
        // databases with sub-4 KiB pages.
        let page_size: i64 = conn.query_row("PRAGMA page_size", [], |r| r.get(0))?;
        let cache_kib = if page_size < 4096 {
            64
        } else {
            SNAPSHOT_CACHE_KIB
        };
        conn.pragma_update(None, "cache_size", -cache_kib)?;
        Ok(Self { conn, cached: None })
    }

    /// Resetting the cache can advance data_version even without a write.
    /// Read the private pager's counter directly after the reset. A second
    /// PRAGMA would start a new read and could tag old counts with a newer
    /// commit. The next transaction will observe any intervening WAL writes.
    fn release_pages(&mut self) -> Option<i64> {
        use rusqlite::ffi;

        let mut version = 0u32;
        // SAFETY: the reader is exclusively borrowed and the connection
        // stays open throughout both calls. RESET_CACHE takes no argument.
        // DATA_VERSION writes one unsigned 32-bit value to a live local.
        unsafe {
            let db = self.conn.handle();
            let main = c"main".as_ptr();
            if ffi::sqlite3_file_control(
                db,
                main,
                ffi::SQLITE_FCNTL_RESET_CACHE,
                std::ptr::null_mut(),
            ) != ffi::SQLITE_OK
            {
                return None;
            }
            let rc = ffi::sqlite3_file_control(
                db,
                main,
                ffi::SQLITE_FCNTL_DATA_VERSION,
                std::ptr::addr_of_mut!(version).cast(),
            );
            // PRAGMA data_version returns the same bits as a signed SQLite
            // cookie. Keep cache hits working past the counter's high bit.
            (rc == ffi::SQLITE_OK).then_some(i64::from(version as i32))
        }
    }
}

#[derive(Clone)]
struct SnapshotCounts {
    version: i64,
    content: bool,
    status: IndexStatus,
    // Diagnostics skip this scan. A failed count also stays retryable.
    vectors: Option<i64>,
}

impl Index {
    /// Open the index, or, when the file is damaged (a crash mid-write, a
    /// bad disk sector), set it aside and start a fresh one. The index is a
    /// cache of the disk, so a rescan rebuilds everything. `true` means it
    /// was rebuilt.
    pub fn open_or_reset(path: impl AsRef<Path>) -> Result<(Index, bool)> {
        let (index, recovery) = Self::open_or_recover(path)?;
        Ok((index, recovery.is_some()))
    }

    /// Open an index after checking its schema version and full SQLite
    /// integrity. Damaged or unsupported databases are isolated first, then a
    /// clean cache is created. Permission, busy and disk-full errors are
    /// returned unchanged, so they can never trigger a destructive fallback.
    pub fn open_or_recover(path: impl AsRef<Path>) -> Result<(Index, Option<IndexRecovery>)> {
        let path = path.as_ref();
        let probe = if path.is_file() {
            // This is the one synchronous safety gate before migrations can
            // touch the existing cache. Keep the validated connection for the
            // normal open so a cold file is not opened and replayed twice.
            match check_startup(path) {
                Ok(StartupCheck::Valid(probe)) => Some(probe),
                Ok(StartupCheck::Recover(reason)) => return Self::recover(path, reason),
                Err(e) if is_corrupt(&e) => return Self::recover(path, RecoveryReason::Corrupt),
                Err(e) => return Err(e),
            }
        } else {
            None
        };

        let index = match Self::open_with_probe(path, probe) {
            Ok(index) => index,
            Err(e) if is_corrupt(&e) && path.is_file() => {
                return Self::recover(path, RecoveryReason::Corrupt)
            }
            Err(e) => return Err(e),
        };
        Ok((index, None))
    }

    fn recover(path: &Path, reason: RecoveryReason) -> Result<(Index, Option<IndexRecovery>)> {
        let backup_created = path.try_exists()?;
        if backup_created {
            let publication = Self::isolate(path)?;
            seed_replacement(path, publication)?;
        }
        let index = Index::open(path)?;
        Ok((
            index,
            Some(IndexRecovery {
                reason,
                backup_created,
            }),
        ))
    }

    /// Move the database and its SQLite sidecars. On failure try to restore
    /// earlier moves in reverse order without clobbering a new arrival.
    fn isolate(path: &Path) -> Result<Publication> {
        let (aside, targets) = unique_backup_paths(path, now())?;
        let sources = sqlite_sidecars(path);
        let mut moved = [false; 2];
        let result = (|| -> std::io::Result<Publication> {
            for (i, source) in sources.iter().enumerate() {
                match move_aside(source, &targets[i]) {
                    Ok(_) => moved[i] = true,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e),
                }
            }
            move_aside(path, &aside)
        })();
        if result.is_err() {
            for (i, source) in sources.iter().enumerate().rev() {
                if moved[i] {
                    let _ = move_aside(&targets[i], source);
                }
            }
        } else {
            log::warn!("isolated index backup at {}", aside.display());
        }
        result.with_context(|| format!("isolating {}", path.display()))
    }

    /// The full integrity check used by startup recovery and diagnostics.
    /// `Ok(false)` means the index is damaged and should be rebuilt; a busy
    /// or locked database is an error, never "damaged".
    pub fn check_integrity(&self) -> Result<bool> {
        // A damaged header can fail while configuring the new reader,
        // before SQLite has a chance to execute quick_check.
        match open_bulk_reader(&self.path) {
            Ok(conn) => check_integrity_conn(&conn),
            Err(e) if is_corrupt(&e) => Ok(false),
            Err(e) => Err(e),
        }
    }

    /// Write files straight into the index as one scan generation. For load
    /// tests and tools; the app always goes through `scan`.
    #[doc(hidden)]
    pub fn insert_files(&self, files: &[NewFile]) -> Result<()> {
        let mut conn = self.writer()?;
        backfill_cjk(&mut conn, &AtomicBool::new(false))?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let gen = reserve_generation(&tx)?;
        let mut batch = FileBatch::new(&tx, Some(files.len()))?;
        for f in files {
            // Tools can supply synthetic rows. Only a matching disk
            // observation qualifies for background reads.
            let path = Path::new(&f.path);
            let stamp = std::fs::symlink_metadata(path)
                .ok()
                .filter(|m| {
                    m.is_file()
                        && m.len() as i64 == f.size
                        && is_cloud(path, m) == f.cloud
                        && m.modified().ok().map(unix) == Some(f.mtime)
                })
                .map(|m| crate::version::stamp(&m));
            batch.upsert(f, gen, stamp.as_deref())?;
        }
        batch.finish()?;
        set_meta(&tx, "generation", gen)?;
        tx.commit()?;
        Ok(())
    }

    /// Forget everything; the next scan is a first scan again.
    pub fn reset(&self) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        // Keep both clocks monotonic across a reset. In-flight scans must
        // not regain ownership, and the vector cache must not reuse old ids.
        // The OCR preference still applies to the rebuilt index.
        let vec_rev = get_meta_i64(&tx, "vec_rev")?.unwrap_or(0);
        let generation = reserve_generation(&tx)?;
        tx.execute_batch(
            "DELETE FROM file_activity; DELETE FROM opens; DELETE FROM vectors; DELETE FROM name_vectors; DELETE FROM content;
             DELETE FROM files; DELETE FROM meta WHERE key <> 'ocr_enabled';",
        )?;
        set_meta(&tx, "vec_rev", vec_rev + 1)?;
        set_meta(&tx, "scan_generation", generation)?;
        set_meta(&tx, "cjk_v1", 1)?;
        tx.commit()?;
        conn.execute_batch("VACUUM;")?;
        drop(conn);
        self.take_ocr_writer();
        self.clear_semantic_cache();
        self.forget_memos();
        Ok(())
    }

    /// Files opened from Lumen, most recent first.
    pub fn recently_opened(&self, limit: usize) -> Result<Vec<FileRecord>> {
        let sql = format!(
            "SELECT {} FROM opens o JOIN files f ON f.id = o.id ORDER BY o.last DESC LIMIT ?1",
            FileRecord::COLS
        );
        let conn = self.conn();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([limit as i64], FileRecord::from_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Searches worth trying right after the first scan, drawn from the
    /// user's own files: pinyin initials of a recent Chinese-named document
    /// ("nzzj" → 年终总结.key), and a recent English name fragment.
    pub fn suggestions(&self, limit: usize) -> Result<Vec<Suggestion>> {
        let conn = self.conn();
        let mut out: Vec<Suggestion> = Vec::new();
        let mut stmt = conn.prepare(
            "SELECT name, name_py FROM files WHERE name_py <> '' AND cloud = 0
               AND kind IN (0, 1, 2, 3, 6)
             ORDER BY mtime DESC LIMIT 400",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for (name, py) in rows.flatten() {
            let stem = name.rsplit_once('.').map(|x| x.0).unwrap_or(&name);
            let n = stem.chars().count();
            // (After the folded name of an accented one, see `crate::name_key`.)
            let py = py.rsplit_once('\t').map(|(_, p)| p).unwrap_or(&py);
            let initials = py.rsplit(' ').next().unwrap_or("");
            if !(3..=8).contains(&n)
                || !(3..=6).contains(&initials.len())
                || !initials.chars().all(|c| c.is_ascii_lowercase())
            {
                continue;
            }
            if out.iter().any(|s| s.query == initials) {
                continue;
            }
            out.push(Suggestion {
                query: initials.to_string(),
                name,
            });
            if out.len() >= limit {
                break;
            }
        }
        Ok(out)
    }

    pub fn open(path: impl AsRef<Path>) -> Result<Index> {
        Self::open_with_probe(path.as_ref(), None)
    }

    fn open_with_probe(path: &Path, probe: Option<StartupProbe>) -> Result<Index> {
        let path = path.to_path_buf();
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        // Read the version before applying WAL and other connection PRAGMAs.
        // A direct open of a future cache must refuse it without changing the
        // cache or its journal mode.
        let (mut conn, version) = match probe {
            Some(probe) => (probe.conn, probe.version),
            None => {
                let (conn, version, _) = open_startup_probe(&path)?;
                (conn, version)
            }
        };
        if !matches!(version, 0..=SCHEMA_VERSION) {
            bail!("unsupported index schema version {version}");
        }
        // Switching an empty file to WAL first writes a database header
        // through the rollback journal. Use our normal sync policy for
        // that write too, without changing how a legacy file is converted.
        if version == 0 && conn.query_row("PRAGMA page_count", [], |r| r.get::<_, i64>(0))? == 0 {
            conn.pragma_update(None, "synchronous", "NORMAL")?;
        }
        configure_conn(&conn)?;
        crate::search::register_text_match(&conn)?;
        // Keep the long-lived reader useful for common hits while bounding
        // its page cache. SQLite grows the cache on demand up to 32 MiB.
        conn.pragma_update(None, "cache_size", -READER_CACHE_KIB)?;
        // A replacement cache otherwise commits every table, FTS index and
        // trigger separately. Version zero can also be an unversioned legacy
        // database, so keep the same migrations and publish the version last.
        let ocr_enabled = if version == 0 {
            let tx = conn.transaction()?;
            let enabled = Self::init_schema(&tx, version)?;
            tx.commit()?;
            enabled
        } else {
            Self::init_schema(&conn, version)?
        };
        // The validated probe is now the regular reader. Restore normal
        // last-close checkpointing only after initialization succeeds.
        conn.set_db_config(
            rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
            false,
        )?;
        Ok(Index {
            path,
            snapshot_reader: Default::default(),
            summary_reader: Default::default(),
            semantic_reader: Default::default(),
            ocr_writer: Default::default(),
            conn: Mutex::new(conn),
            search_cache: Default::default(),
            content_search: Arc::new(AtomicBool::new(true)),
            ocr_enabled: Arc::new(AtomicBool::new(ocr_enabled)),
        })
    }

    fn init_schema(conn: &Connection, version: i64) -> Result<bool> {
        // v1 → v2 only added tables, which SCHEMA creates below.
        if version == 2 {
            // v2 kept a trigram index of document text. Drop it and forget the
            // text so the next pass re-reads documents into the v3 index.
            // An interrupted upgrade may already have installed content_ad3.
            conn.execute_batch(
                "DROP TRIGGER IF EXISTS content_ai; DROP TRIGGER IF EXISTS content_ad;
                 DROP TRIGGER IF EXISTS content_au; DROP TRIGGER IF EXISTS content_ad3;
                 DROP TABLE IF EXISTS content_fts;
                 DELETE FROM content;",
            )?;
        }
        // A zero version can also mean a legacy database. Inspect the schema
        // inside the initialization transaction, after any WAL replay.
        let fresh = version == 0
            && !conn
                .prepare("SELECT 1 FROM sqlite_schema LIMIT 1")?
                .exists([])?;
        // Invalidate progress *before* recreating either auxiliary table.
        // Even a crash between these steps must leave literal search enabled.
        if !fresh
            && conn
                .prepare(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'
                     AND (SELECT count(*) FROM sqlite_master
                          WHERE type='table' AND name IN ('files_cjk','cjk_pending')) < 2",
                )?
                .exists([])?
        {
            conn.execute("DELETE FROM meta WHERE key IN ('cjk_v1','cjk_at')", [])?;
        }
        // Seed once on upgrade. Existing opens also drive personalized ranking.
        let seed_activity = !fresh
            && !conn
                .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='file_activity'")?
                .exists([])?;
        conn.execute_batch(SCHEMA).context("creating schema")?;
        if seed_activity {
            conn.execute(
                "INSERT INTO file_activity(file_id, opened, at)
                 SELECT id, 1, last FROM
                    (SELECT id, last FROM opens ORDER BY last DESC, id DESC LIMIT 60)
                 ORDER BY last, id",
                [],
            )?;
        }
        conn.execute_batch(INSERT_TRIGGERS)?;
        // v0.7: files.cloud (iCloud files not on this Mac).
        if !fresh
            && !conn
                .prepare("SELECT 1 FROM pragma_table_info('files') WHERE name = 'cloud'")?
                .exists([])?
        {
            conn.execute_batch("ALTER TABLE files ADD COLUMN cloud INTEGER NOT NULL DEFAULT 0;")?;
        }
        // Additive migration, like cloud and ocr. No destructive version
        // reset: even the files on currently detached disks must survive.
        if !fresh
            && !conn
                .prepare("SELECT 1 FROM pragma_table_info('files') WHERE name = 'stamp'")?
                .exists([])?
        {
            conn.execute_batch("ALTER TABLE files ADD COLUMN stamp BLOB;")?;
        }
        conn.execute_batch(VERSION_TRIGGER)?;
        // v0.8.3: content.ocr (text read by OCR, labelled "in image").
        if !fresh
            && !conn
                .prepare("SELECT 1 FROM pragma_table_info('content') WHERE name = 'ocr'")?
                .exists([])?
        {
            conn.execute_batch("ALTER TABLE content ADD COLUMN ocr INTEGER NOT NULL DEFAULT 0;")?;
        }
        // A fresh index is complete even if a watcher or partial scan
        // writes first. An existing database is backfilled by the scanner.
        if version == 0 && (fresh || !conn.prepare("SELECT 1 FROM files LIMIT 1")?.exists([])?) {
            set_meta(conn, "cjk_v1", 1)?;
        }
        let ocr_enabled = fresh || read_ocr_enabled(conn)?;
        // Only write when something changed: a write waits for any other
        // connection's transaction (a scan still finishing in a Lumen that is
        // quitting), and launch must not.
        if version != SCHEMA_VERSION {
            conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        }
        Ok(ocr_enabled)
    }

    /// Apply the saved preference when opening the index and after each
    /// successful settings change. Old scans must never restore an old
    /// preference from their configuration snapshot.
    pub fn set_content_search(&self, enabled: bool) {
        if self.content_search.swap(enabled, Ordering::AcqRel) != enabled {
            if !enabled {
                self.take_ocr_writer();
            }
            self.clear_search_cache();
            self.clear_semantic_cache();
        }
    }

    pub fn content_search_enabled(&self) -> bool {
        self.content_search.load(Ordering::Acquire)
    }

    /// Apply the OCR preference and invalidate cached OCR-derived text when
    /// the preference changes. Short PDF text-layer rows are also cleared on
    /// enable so a scanned PDF can be tried again after OCR was off.
    pub fn set_ocr_enabled(&self, enabled: bool) -> Result<()> {
        // Another Index may have changed the persisted setting. Check the
        // committed value without waiting for a writer or dirtying the WAL.
        if self.ocr_enabled() == enabled {
            let stored = match self.conn.try_lock() {
                Ok(conn) if conn.is_autocommit() => read_ocr_enabled(&conn)?,
                _ => read_ocr_enabled(&open_bulk_reader(&self.path)?)?,
            };
            if stored == enabled {
                return Ok(());
            }
        }
        let mut conn = self.writer()?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let was_enabled = read_ocr_enabled(&tx)?;
        let previous = self.ocr_enabled.swap(enabled, Ordering::AcqRel);
        let result = (|| {
            set_meta(&tx, "ocr_enabled", if enabled { 1 } else { 0 })?;
            if enabled != was_enabled {
                tx.execute("DELETE FROM meta WHERE key='repair_epoch'", [])?;
            }
            if enabled && !was_enabled {
                tx.execute(
                    "DELETE FROM vectors WHERE id IN (
                        SELECT c.id FROM content c JOIN files f ON f.id = c.id
                        WHERE c.ocr = 1 OR (f.ext = 'pdf' AND length(c.body) < 40)
                    )",
                    [],
                )?;
                tx.execute(
                    "DELETE FROM content WHERE ocr = 1 OR id IN (
                        SELECT c.id FROM content c JOIN files f ON f.id = c.id
                        WHERE f.ext = 'pdf' AND length(c.body) < 40
                    )",
                    [],
                )?;
            } else if !enabled && was_enabled {
                tx.execute(
                    "DELETE FROM vectors WHERE id IN (SELECT id FROM content WHERE ocr = 1)",
                    [],
                )?;
                tx.execute("DELETE FROM content WHERE ocr = 1", [])?;
            }
            tx.commit()?;
            Ok::<_, anyhow::Error>(())
        })();
        if result.is_err() {
            self.ocr_enabled.store(previous, Ordering::Release);
        }
        result?;
        if !enabled {
            self.take_ocr_writer();
        }
        self.forget_memos();
        Ok(())
    }

    pub fn ocr_enabled(&self) -> bool {
        self.ocr_enabled.load(Ordering::Acquire)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The shared read connection. Writers (scanner, watcher) open their own,
    /// so searching never waits behind a scan.
    pub fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `compute` once per change of the index, shared by every caller.
    /// The summary reader sees commits from both the shared connection
    /// and background writers through SQLite's data_version.
    pub(crate) fn memo<T: Clone + Send + 'static>(
        &self,
        key: &'static str,
        compute: impl FnOnce(&Connection) -> Result<T>,
    ) -> Result<T> {
        self.memo_until(key, 0, |conn| Ok((compute(conn)?, i64::MAX)))
    }

    /// A rolling window can change even without a write. Cache until the
    /// first timestamp that changes the result, or until the clock goes back.
    pub(crate) fn memo_until<T: Clone + Send + 'static>(
        &self,
        key: &'static str,
        at: i64,
        compute: impl FnOnce(&Connection) -> Result<(T, i64)>,
    ) -> Result<T> {
        let mut slot = self
            .summary_reader
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let reader = match slot.as_mut() {
            Some(reader) => reader,
            None => {
                let conn = open_private_reader(&self.path)?;
                conn.pragma_update(None, "cache_size", -SUMMARY_CACHE_KIB)?;
                // Keep temporary grouping data in memory as on the main connection.
                conn.pragma_update(None, "temp_store", "MEMORY")?;
                slot.insert(SummaryReader {
                    conn,
                    memo: Default::default(),
                })
            }
        };
        // The revision and all queries for this summary share a WAL snapshot.
        let tx = reader.conn.transaction()?;
        let version: i64 = tx.query_row("PRAGMA data_version", [], |r| r.get(0))?;
        if let Some(m) = reader.memo.get(key) {
            if m.version == version && (m.since..m.until).contains(&at) {
                if let Some(v) = m.value.downcast_ref::<T>() {
                    tx.commit()?;
                    return Ok(v.clone());
                }
            }
        }
        let result = compute(&tx).and_then(|summary| {
            tx.commit()?;
            Ok(summary)
        });
        // Once the snapshot is closed (including rollback on error), keep
        // the memo and connection but release idle scan pages. This hint
        // must never mask the query result or run on a cache hit.
        let _ = reader.conn.execute_batch("PRAGMA shrink_memory");
        let (value, until) = result?;
        reader.memo.insert(
            key,
            Memo {
                version,
                since: at,
                until,
                value: Box::new(value.clone()),
            },
        );
        Ok(value)
    }

    pub(crate) fn forget_memos(&self) {
        self.summary_reader
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        self.clear_search_cache();
    }

    pub(crate) fn writer(&self) -> Result<Connection> {
        open_conn(&self.path)
    }

    // Never hold the slot lock across SQLite calls, extraction or progress
    // callbacks. An overlapping pass can still open its own connection.
    pub(crate) fn take_ocr_writer(&self) -> Option<crate::content::OcrWriter> {
        self.ocr_writer
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
    }

    pub(crate) fn keep_ocr_writer(&self, writer: crate::content::OcrWriter) {
        if !writer.conn.is_autocommit() {
            return;
        }
        let mut slot = self.ocr_writer.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_none() && self.ocr_enabled() && self.content_search_enabled() {
            *slot = Some(writer);
        }
    }

    pub fn meta(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
            .optional()?)
    }

    pub fn file_count(&self) -> Result<i64> {
        Ok(self
            .conn()
            .query_row("SELECT count(*) FROM files", [], |r| r.get(0))?)
    }

    /// Estimate coverage of existing rows only. New files require a scan.
    /// Resolve the target roots before taking the database reader lock.
    pub fn scope_impact(&self, cfg: &crate::Config) -> Result<crate::config::ScopeImpact> {
        let roots = cfg.effective_roots();
        let filter = cfg.filter_for(&roots);
        let unavailable = cfg.roots.iter().filter(|r| !r.is_dir()).cloned().collect();
        let mut impact = crate::config::ScopeImpact { total: 0, outside: 0, unavailable };
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT path FROM files")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let path: String = row.get(0)?;
            let path = Path::new(&path);
            impact.total += 1;
            if !filter.allow_path_chain(path, &roots) || filter.classify_file(path).is_none() {
                impact.outside += 1;
            }
        }
        Ok(impact)
    }

    /// Count each stored path once, without opening the underlying files.
    pub fn exclusion_impact(&self, rules: &[crate::config::IndexExclusion]) -> Result<u64> {
        if rules.is_empty() {
            return Ok(0);
        }
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT path FROM files")?;
        let mut rows = stmt.query([])?;
        let mut count = 0;
        while let Some(row) = rows.next()? {
            let path: String = row.get(0)?;
            if crate::config::IndexExclusion::excludes(rules, Path::new(&path), false) {
                count += 1;
            }
        }
        Ok(count)
    }

    /// A reserved generation may belong to a cancelled first scan.
    pub fn has_completed_scan(&self) -> Result<bool> {
        Ok(get_meta_i64(&self.conn(), "generation")?.unwrap_or(0) > 0)
    }

    /// Both webviews request these counts at launch. Read one consistent
    /// snapshot without filling the interactive reader with document pages.
    pub fn snapshot_status(&self) -> Result<(IndexStatus, i64)> {
        let counts = self.snapshot_counts(true)?;
        Ok((counts.status, counts.vectors.unwrap_or(0)))
    }

    fn snapshot_counts(&self, with_vectors: bool) -> Result<SnapshotCounts> {
        let mut slot = self
            .snapshot_reader
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let reader = match slot.as_mut() {
            Some(reader) => reader,
            None => slot.insert(SnapshotReader::open(&self.path)?),
        };
        let content = self.content_search_enabled();
        let tx = reader.conn.transaction()?;
        let version = tx.query_row("PRAGMA data_version", [], |r| r.get(0))?;
        let cached = reader
            .cached
            .as_ref()
            .filter(|c| c.version == version && c.content == content);
        if let Some(hit) = cached.filter(|c| !with_vectors || c.vectors.is_some()) {
            tx.commit()?;
            return Ok(hit.clone());
        }
        let result: Result<_> = (|| {
            let status = match cached {
                Some(c) => c.status.clone(),
                None => Self::read_status(&tx, content)?,
            };
            let vectors = if with_vectors {
                crate::semantic::vector_count(&tx, content).ok()
            } else {
                None
            };
            tx.commit()?;
            Ok(SnapshotCounts {
                version,
                content,
                status,
                vectors,
            })
        })();
        // After commit or rollback, discard only this scan's pages. With
        // SQLITE_ENABLE_MEMORY_MANAGEMENT, PRAGMA shrink_memory can also
        // empty the interactive reader's cache. Hits return before this point.
        let after_reset = reader.release_pages();
        let mut counts = result?;
        if let Some(version) = after_reset {
            counts.version = version;
        }
        reader.cached = Some(counts.clone());
        Ok(counts)
    }

    pub fn status(&self) -> Result<IndexStatus> {
        Self::read_status(&self.conn(), self.content_search_enabled())
    }

    fn read_status(conn: &Connection, content: bool) -> Result<IndexStatus> {
        let (files, bytes): (i64, i64) = conn.query_row(
            "SELECT count(*), coalesce(sum(size), 0) FROM files",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(IndexStatus {
            files,
            bytes,
            last_scan_at: get_meta_i64(conn, "last_scan_at")?,
            last_scan_ms: get_meta_i64(conn, "last_scan_ms")?,
            generation: get_meta_i64(conn, "generation")?.unwrap_or(0),
            content_files: if content {
                // For a TEXT column SQLite can read the byte length from
                // the record header without fetching the overflow pages.
                conn.query_row(
                    "SELECT count(*) FROM content WHERE octet_length(body) > 0",
                    [],
                    |r| r.get(0),
                )?
            } else {
                0
            },
        })
    }

    pub fn get(&self, id: i64) -> Result<Option<FileRecord>> {
        let sql = format!("SELECT {} FROM files f WHERE f.id = ?1", FileRecord::COLS);
        Ok(self
            .conn()
            .query_row(&sql, [id], FileRecord::from_row)
            .optional()?)
    }

    /// Only a current, downloaded search hit can enter a rename review.
    pub fn current_local_file(&self, id: i64, path: &str) -> Result<bool> {
        let version = self.conn().query_row(
            "SELECT id, path, size, mtime, cloud, stamp FROM files
             WHERE id = ?1 AND path = ?2 AND cloud = 0 AND stamp IS NOT NULL",
            params![id, path],
            crate::version::Version::from_row,
        ).optional()?;
        Ok(version.is_some_and(|v| v.on_disk() == Some(true)))
    }

    /// Forget a file Lumen found missing when the user tried to open it.
    pub fn remove_path(&self, path: &str) -> Result<usize> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let p = Path::new(path);
        // Finder actions may race a replacement, a revoked grant or a
        // disconnected drive reached through a symlink.
        let n = if p
            .symlink_metadata()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
            && !p.ancestors().skip(1).any(|a| a.is_symlink() && !a.is_dir())
        {
            remove_tree(&tx, path)?
        } else {
            0
        };
        tx.commit()?;
        drop(conn);
        if n > 0 {
            self.forget_memos();
        }
        Ok(n)
    }

    /// The stored text of a file, if Lumen has read it.
    pub fn content(&self, id: i64) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT body FROM content WHERE id = ?1 AND body <> ''",
                [id],
                |r| r.get(0),
            )
            .optional()?)
    }
}

/// A search to try, and the file it finds.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Suggestion {
    pub query: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct IndexStatus {
    pub files: i64,
    pub bytes: i64,
    pub last_scan_at: Option<i64>,
    pub last_scan_ms: Option<i64>,
    pub generation: i64,
    /// Documents whose words are searchable.
    pub content_files: i64,
}

/// Safe-to-share index facts. This intentionally contains no database path,
/// file names, file contents or user-configured scan roots.
#[derive(Debug, Clone, Serialize)]
pub struct IndexDiagnostics {
    pub schema_version: i64,
    pub files: i64,
    pub bytes: i64,
    pub content_files: i64,
    pub generation: i64,
    pub database_bytes: u64,
}

impl Index {
    pub fn diagnostics(&self) -> Result<IndexDiagnostics> {
        // Only the counts follow data_version. A checkpoint can resize the
        // database and its sidecars without changing the logical contents.
        let status = if self.path.is_file() {
            self.snapshot_counts(false)?.status
        } else {
            // Temporary and in-memory databases are private to their connection.
            self.status()?
        };
        let sidecars = sqlite_sidecars(&self.path);
        let database_bytes = std::iter::once(&self.path)
            .chain(&sidecars)
            .filter_map(|path| std::fs::metadata(path).ok().map(|m| m.len()))
            .fold(0u64, u64::saturating_add);
        Ok(IndexDiagnostics {
            schema_version: SCHEMA_VERSION,
            files: status.files,
            bytes: status.bytes,
            content_files: status.content_files,
            generation: status.generation,
            database_bytes,
        })
    }
}

fn open_startup_probe(path: &Path) -> Result<(Connection, i64, Duration)> {
    // SQLite reads the file header on open. Exclude the version query,
    // which can wait for a lock or replay the WAL even on a warm file.
    let start = std::time::Instant::now();
    let conn =
        Connection::open(path).with_context(|| format!("checking index ({})", path.display()))?;
    let open_time = start.elapsed();
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    // Closing the last handle normally checkpoints and removes WAL sidecars.
    // Leave that work to the regular connection after validation, or keep
    // the sidecars available to isolate alongside a damaged database.
    conn.set_db_config(
        rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
        true,
    )?;
    let version = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    Ok((conn, version, open_time))
}

struct StartupProbe {
    conn: Connection,
    version: i64,
}

enum StartupCheck {
    Valid(StartupProbe),
    Recover(RecoveryReason),
}

fn check_startup(path: &Path) -> Result<StartupCheck> {
    // Reopening between these reads can force SQLite to replay a large WAL
    // twice. Check the version first, even if the schema is unreadable.
    let (mut conn, version, open_time) = open_startup_probe(path)?;
    if !matches!(version, 0..=SCHEMA_VERSION) {
        return Ok(StartupCheck::Recover(RecoveryReason::VersionMismatch));
    }
    prefetch_for_check(&mut conn, open_time)?;
    if !check_integrity_conn(&conn)? {
        return Ok(StartupCheck::Recover(RecoveryReason::Corrupt));
    }
    Ok(StartupCheck::Valid(StartupProbe { conn, version }))
}

/// Setting cache_size can itself load the schema. Give the OS a head start
/// on the scattered pages quick_check will need while SQLite does that work.
fn prefetch_for_check(conn: &mut Connection, open_time: Duration) -> Result<()> {
    let plan = with_prefetch_file(conn, |file| {
        let mut resident = [false; PREFETCH_BLOCKS];
        let end = cold_prefetch_end(
            file.len,
            open_time,
            &mut resident,
            |end, flags| {
                let Some(snapshot) = file.residency(end) else {
                    return false;
                };
                for (flag, pages) in flags.iter_mut().zip(snapshot.blocks()) {
                    *flag = pages.iter().all(|p| p & 1 != 0);
                }
                true
            },
            |offset, buf| {
                let start = std::time::Instant::now();
                (file.read)(offset, buf).then(|| start.elapsed())
            },
        )?;
        let refresh = should_refresh_prefetch(end, &resident);
        // Only trim hints when the sweep will take a fresh snapshot.
        let cached = if refresh {
            &resident
        } else {
            &[false; PREFETCH_BLOCKS]
        };
        let hinted = (file.map)(end, PrefetchOp::Hint(cached));
        Some((end, hinted && refresh))
    });

    // No borrowed VFS file or temporary mapping survives a SQLite statement.
    conn.pragma_update(None, "cache_size", -BULK_READ_CACHE_KIB)?;
    if let Some((end, refresh)) = plan {
        let _ = with_prefetch_file(conn, |file| {
            // Reacquire main and abandon the optional sweep if it shrank.
            if file.len < end as i64 {
                return None;
            }
            // Only a fresh snapshot may narrow reads. A failed refresh
            // leaves the entire sweep intact.
            let snapshot = if refresh { file.residency(end) } else { None };
            sweep_cold_pages(end, snapshot.as_ref(), file.read);
            Some(())
        });
    }
    Ok(())
}

const PREFETCH_BLOCK: usize = 128 * 1024;
const PREFETCH_LIMIT: usize = 32 * 1024 * 1024;
const PREFETCH_BLOCKS: usize = PREFETCH_LIMIT / PREFETCH_BLOCK;
const PREFETCH_PADDING: usize = 4096;
const PREFETCH_REFRESH_MIN: usize = 4 * 1024 * 1024;

fn should_refresh_prefetch(end: usize, resident: &[bool; PREFETCH_BLOCKS]) -> bool {
    // On small files the header alone rarely saves enough work to pay
    // for another mapping. Require at least two complete cached blocks.
    let covered = (end - PREFETCH_PADDING) / PREFETCH_BLOCK;
    end >= PREFETCH_REFRESH_MIN || resident[..covered].iter().filter(|&&warm| warm).count() >= 2
}

enum PrefetchOp<'a> {
    Hint(&'a [bool; PREFETCH_BLOCKS]),
    Residency(&'a mut Option<PageResidency>),
}

struct PrefetchFile<'a> {
    len: i64,
    read: &'a dyn Fn(i64, &mut [u8]) -> bool,
    map: &'a dyn Fn(usize, PrefetchOp<'_>) -> bool,
}

impl PrefetchFile<'_> {
    fn residency(&self, end: usize) -> Option<PageResidency> {
        let mut snapshot = None;
        if (self.map)(end, PrefetchOp::Residency(&mut snapshot)) {
            snapshot
        } else {
            None
        }
    }
}

// Only the mincore output survives the temporary VFS mapping.
struct PageResidency {
    pages: Vec<u8>,
    pages_per_block: usize,
}

impl PageResidency {
    fn blocks(&self) -> impl Iterator<Item = &[u8]> {
        self.pages.chunks_exact(self.pages_per_block)
    }
}

// Keep the VFS pointers local to one synchronous phase. On Unix, closing
// another descriptor for the same file can release this process's locks.
fn with_prefetch_file<T>(
    conn: &mut Connection,
    run: impl FnOnce(PrefetchFile<'_>) -> Option<T>,
) -> Option<T> {
    use rusqlite::ffi;

    let mut file: *mut ffi::sqlite3_file = std::ptr::null_mut();
    // SAFETY: the private startup connection stays exclusively borrowed
    // throughout. FILE_POINTER writes a borrowed sqlite3_file* for main.
    // Its VFS methods and file remain live until the connection closes.
    let (len, read) = unsafe {
        if ffi::sqlite3_file_control(
            conn.handle(),
            c"main".as_ptr(),
            ffi::SQLITE_FCNTL_FILE_POINTER,
            std::ptr::addr_of_mut!(file).cast(),
        ) != ffi::SQLITE_OK
            || file.is_null()
            || (*file).pMethods.is_null()
        {
            return None;
        }
        let methods = &*(*file).pMethods;
        let (Some(size), Some(read)) = (methods.xFileSize, methods.xRead) else {
            return None;
        };
        let mut len = 0;
        if size(file, &mut len) != ffi::SQLITE_OK {
            return None;
        }
        (len, read)
    };
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let map = |end, op: PrefetchOp<'_>| {
        // SAFETY: main's file is still borrowed from the private probe.
        // No SQLite calls or reads run concurrently with the mapping.
        unsafe { map_cold_pages(conn.handle(), file, end, op) }
    };
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let map = |_, _: PrefetchOp<'_>| false;
    let read_block = |offset, buf: &mut [u8]| {
        assert!(buf.len() <= PREFETCH_BLOCK);
        // SAFETY: same exclusive connection and VFS file. xRead receives a
        // live writable slice of exactly the requested length (<= 128 KiB).
        let rc = unsafe { read(file, buf.as_mut_ptr().cast(), buf.len() as i32, offset) };
        rc == ffi::SQLITE_OK
    };
    run(PrefetchFile {
        len,
        read: &read_block,
        map: &map,
    })
}

/// # Safety
/// `file` must be main's live VFS file with a valid methods table on the
/// exclusively held probe `db`. The range is bounded to 260 KiB..=32 MiB.
#[cfg(any(target_os = "macos", target_os = "linux"))]
unsafe fn map_cold_pages(
    db: *mut rusqlite::ffi::sqlite3,
    file: *mut rusqlite::ffi::sqlite3_file,
    end: usize,
    op: PrefetchOp<'_>,
) -> bool {
    use rusqlite::ffi;
    use std::ptr::{addr_of_mut, null_mut};

    // Only use the built-in Unix VFS. An arbitrary xFetch implementation
    // could return a pointer into a heap allocation instead of a mapping.
    let mut vfs: *mut ffi::sqlite3_vfs = null_mut();
    let rc = unsafe {
        ffi::sqlite3_file_control(
            db,
            c"main".as_ptr(),
            ffi::SQLITE_FCNTL_VFS_POINTER,
            addr_of_mut!(vfs).cast(),
        )
    };
    if rc != ffi::SQLITE_OK
        || vfs.is_null()
        || vfs != unsafe { ffi::sqlite3_vfs_find(c"unix".as_ptr()) }
    {
        return false;
    }
    let methods = unsafe { &*(*file).pMethods };
    if methods.iVersion < 3 {
        return false;
    }
    let (Some(control), Some(fetch), Some(unfetch)) =
        (methods.xFileControl, methods.xFetch, methods.xUnfetch)
    else {
        return false;
    };

    // Leave any existing mapping policy alone. The temporary limit applies
    // to this handle only and does not enable mmap reads in SQLite's pager.
    let limit = |mut bytes: i64| unsafe {
        (control(
            file,
            ffi::SQLITE_FCNTL_MMAP_SIZE,
            addr_of_mut!(bytes).cast(),
        ) == ffi::SQLITE_OK)
            .then_some(bytes)
    };
    if limit(-1) != Some(0) {
        return false;
    }

    // The sweep covers 260 KiB..=32 MiB. Leave room at the end for the
    // Unix VFS's fetch padding. The sweep still reads the entire tail.
    debug_assert!((260 * 1024..=PREFETCH_LIMIT).contains(&end));
    let len = end - PREFETCH_PADDING;
    let mut base = null_mut();
    let mut success = false;
    if limit(end as i64).is_some()
        && unsafe { fetch(file, 0, len as i32, &mut base) } == ffi::SQLITE_OK
        && !base.is_null()
    {
        // Never dereference the mapping, even if the file is truncated.
        match op {
            PrefetchOp::Hint(resident) => {
                success = hint_cold_pages(end, resident, |offset, size| {
                    let addr = base.wrapping_add(offset);
                    unsafe { libc::madvise(addr, size, libc::MADV_WILLNEED) == 0 }
                });
            }
            PrefetchOp::Residency(snapshot) => {
                // Exclude the VFS padding and any incomplete block.
                let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) } as usize;
                if (4096..=PREFETCH_BLOCK).contains(&page) && page.is_power_of_two() {
                    let covered = len / PREFETCH_BLOCK * PREFETCH_BLOCK;
                    let mut pages = vec![0u8; covered / page];
                    // SAFETY: covered is page-aligned and within the live fetch.
                    // The output buffer has one byte per page (<= 8192).
                    if unsafe { libc::mincore(base, covered, pages.as_mut_ptr().cast()) } == 0 {
                        *snapshot = Some(PageResidency {
                            pages,
                            pages_per_block: PREFETCH_BLOCK / page,
                        });
                        success = true;
                    }
                }
            }
        }
        unsafe { unfetch(file, 0, base) };
    }
    // Unmap before SQLite loads the schema or the sweep uses xRead.
    let _ = limit(0);
    success
}

// Keep each hint within its original 256 KiB window. Trim cached halves
// only for complete windows where the sweep will check residency again.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn hint_cold_pages(
    end: usize,
    resident: &[bool; PREFETCH_BLOCKS],
    mut hint: impl FnMut(usize, usize) -> bool,
) -> bool {
    const CHUNK: usize = 2 * PREFETCH_BLOCK;
    let len = end - PREFETCH_PADDING;
    (0..len).step_by(CHUNK).all(|pos| {
        let size = CHUNK.min(len - pos);
        if size < CHUNK {
            return hint(pos, size);
        }
        let block = pos / PREFETCH_BLOCK;
        match (resident[block], resident[block + 1]) {
            (true, true) => true,
            (true, false) => hint(pos + PREFETCH_BLOCK, PREFETCH_BLOCK),
            (false, true) => hint(pos, PREFETCH_BLOCK),
            (false, false) => hint(pos, CHUNK),
        }
    })
}

// A slow open already suggests a cold header. With a warm header, check
// residency before risking a blocking random read. Neither signal replaces
// SQLite's check of the database and any committed WAL.
fn cold_prefetch_end(
    len: i64,
    open_time: Duration,
    resident: &mut [bool; PREFETCH_BLOCKS],
    check_residency: impl FnOnce(usize, &mut [bool]) -> bool,
    mut probe: impl FnMut(i64, &mut [u8]) -> Option<Duration>,
) -> Option<usize> {
    const MIB: usize = 1024 * 1024;
    const FIRST_PROBE: usize = MIB / 4;
    const SAMPLE: usize = 4096;
    let end = len.clamp(0, PREFETCH_LIMIT as i64) as usize;
    if end < FIRST_PROBE + SAMPLE {
        return None;
    }
    // Opening includes connection setup, so use a higher threshold
    // than for a single VFS read.
    if open_time >= Duration::from_millis(2) {
        return Some(end);
    }

    // Only complete blocks are reported. A missing page is enough to
    // start read-ahead, even if it falls between the sample offsets.
    let covered = &mut resident[..(end - PREFETCH_PADDING) / PREFETCH_BLOCK];
    if check_residency(end, covered) && covered.contains(&false) {
        return Some(end);
    }
    // A later slow probe can contradict a warm snapshot. Discard it
    // along with any incomplete results from a failed snapshot.
    covered.fill(false);

    // Keep sampling when the snapshot fails or shows no gaps. It may
    // omit the final sample or report pages that have since been evicted.
    let mut sample = [0u8; SAMPLE];
    for offset in (FIRST_PROBE..=end - SAMPLE).step_by(MIB) {
        if probe(offset as i64, &mut sample)? >= Duration::from_micros(100) {
            return Some(end);
        }
    }

    None
}

fn sweep_cold_pages(
    end: usize,
    snapshot: Option<&PageResidency>,
    mut read_block: impl FnMut(i64, &mut [u8]) -> bool,
) {
    let mut blocks = snapshot.into_iter().flat_map(PageResidency::blocks);
    let mut buf = vec![0u8; PREFETCH_BLOCK];
    for pos in (0..end).step_by(PREFETCH_BLOCK) {
        // Read through gaps between missing pages in one VFS call. Only
        // bit zero indicates residency. Uncovered tails need a full read.
        let range = if let Some(pages) = blocks.next() {
            let mut missing = (0..pages.len()).filter(|&i| pages[i] & 1 == 0);
            let Some(first) = missing.next() else {
                continue;
            };
            let last = missing.next_back().unwrap_or(first);
            let page = PREFETCH_BLOCK / pages.len();
            first * page..(last + 1) * page
        } else {
            0..PREFETCH_BLOCK.min(end - pos)
        };
        if !read_block((pos + range.start) as i64, &mut buf[..range.len()]) {
            return;
        }
    }
}

pub(crate) fn open_bulk_reader(path: &Path) -> Result<Connection> {
    open_read_only(path, BULK_READ_CACHE_KIB)
}

pub(crate) fn open_semantic_reader(path: &Path) -> Result<Connection> {
    open_read_only(path, SEMANTIC_PAGE_CACHE_KIB)
}

fn open_read_only(path: &Path, cache_kib: i64) -> Result<Connection> {
    let conn = open_private_reader(path)?;
    conn.pragma_update(None, "cache_size", -cache_kib)?;
    Ok(conn)
}

fn open_private_reader(path: &Path) -> Result<Connection> {
    use rusqlite::{ffi, OpenFlags};

    // Each reader tracks its own pager revision, even if another library
    // has enabled SQLite shared-cache mode for the process.
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_PRIVATE_CACHE;
    let conn = Connection::open_with_flags(path, flags)
        .with_context(|| format!("reading index ({})", path.display()))?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;

    // Give private readers a smaller lookaside pool
    // before cache_size can load the schema. SQLite can fall back to the
    // heap if it fills, or keep its default if the request fails.
    // SAFETY: this fresh connection is exclusively owned. The arguments
    // are a null void* (SQLite owns the buffer) and two C ints giving
    // the aligned slot size and count.
    unsafe {
        ffi::sqlite3_db_config(
            conn.handle(),
            ffi::SQLITE_DBCONFIG_LOOKASIDE,
            std::ptr::null_mut::<std::ffi::c_void>(),
            1_200_i32,
            10_i32,
        );
    }
    Ok(conn)
}

fn check_integrity_conn(conn: &Connection) -> Result<bool> {
    // Limit errors, not pages. SQLite can stop its B-tree walk on the first
    // defect instead of collecting up to 100 before returning the first row.
    let r: rusqlite::Result<String> = conn.query_row("PRAGMA quick_check(1)", [], |r| r.get(0));
    match r {
        Ok(ok) => Ok(ok == "ok"),
        Err(e)
            if matches!(
                e.sqlite_error_code(),
                Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
            ) =>
        {
            Ok(false)
        }
        Err(e) => Err(e.into()),
    }
}

/// Move a backup or publish the closed header without replacing an existing file.
/// An exclusive rename also works on volumes that do not allow hard links.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn rename_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: both NUL-terminated paths outlive the call. The kernel checks
    // the destination and moves the source in one operation.
    #[cfg(target_os = "linux")]
    let rc = unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    #[cfg(target_os = "macos")]
    let rc = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    if rc == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

/// Retry with another publication method only if the operation is not
/// available. A collision or a disk error must reach the caller.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn publication_unavailable(error: &std::io::Error) -> bool {
    error.raw_os_error().is_some_and(|code| {
        // ENOTSUP and EOPNOTSUPP differ on macOS.
        [
            libc::ENOSYS,
            libc::EINVAL,
            libc::ENOTSUP,
            libc::EOPNOTSUPP,
            libc::EPERM,
            libc::EXDEV,
            libc::EMLINK,
        ]
        .contains(&code)
    })
}

// Even a dangling symlink occupies a name. Propagate I/O errors
// instead of treating an inaccessible entry as missing.
fn vacant(path: &Path) -> std::io::Result<bool> {
    match path.symlink_metadata() {
        Ok(_) => Ok(false),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(e) => Err(e),
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Publication {
    Rename,
    HardLink,
}

/// Protect the backup even when another process takes a checked name
/// between selecting the three paths and moving a file. The main move
/// also tells us which publication method to try on this volume.
fn move_aside(from: &Path, to: &Path) -> std::io::Result<Publication> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    match rename_exclusive(from, to) {
        Ok(()) => return Ok(Publication::Rename),
        Err(e) if publication_unavailable(&e) => {}
        Err(e) => return Err(e),
    }
    // The portable fallback cannot check and move atomically. Recheck
    // as late as possible, including for rollback.
    if !vacant(to)? {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    std::fs::rename(from, to)?;
    Ok(Publication::HardLink)
}

/// Claim a name without following a link or truncating an existing file.
fn reserve_empty(path: &Path) -> std::io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)?;
    Ok(())
}

fn write_empty_header(conn: Connection) -> Result<()> {
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    // A journal_mode PRAGMA returns its mode before the header commit
    // finishes. Step through SQLITE_DONE to surface a late sync error.
    for sql in ["PRAGMA journal_mode=MEMORY", "PRAGMA journal_mode=WAL"] {
        let mut stmt = conn.prepare(sql)?;
        let mut rows = stmt.query([])?;
        while rows.next()?.is_some() {}
    }
    conn.close().map_err(|(_, e)| e)?;
    Ok(())
}

/// A volume may allow creating files but not publishing a staged header.
fn seed_in_place(path: &Path) -> Result<()> {
    reserve_empty(path)?;
    seed_reserved(path)
}

/// Another opener could have populated the file after reservation.
/// EXCLUSIVE locking mode retains the read lock from page_count until
/// SQLite upgrades it to write the header. Close this connection before
/// opening the regular WAL reader so it does not inherit exclusive locking.
fn seed_reserved(path: &Path) -> Result<()> {
    use rusqlite::OpenFlags;

    // SQLite's NOFOLLOW also rejects symlinks in parent directories.
    // Resolve the directory only. Never resolve a swapped leaf.
    #[cfg(unix)]
    let path = match (path.parent(), path.file_name()) {
        (Some(dir), Some(name)) if !dir.as_os_str().is_empty() => dir.canonicalize()?.join(name),
        _ => path.to_owned(),
    };
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    conn.set_db_config(
        rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
        true,
    )?;
    let mode: String = conn.query_row("PRAGMA locking_mode=EXCLUSIVE", [], |r| r.get(0))?;
    if mode != "exclusive" {
        // Without a retained lock, leave initialization to ordinary open.
        return Ok(());
    }
    if conn.query_row("PRAGMA page_count", [], |r| r.get::<_, i64>(0))? != 0 {
        return Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists).into());
    }
    write_empty_header(conn)
}

/// Return false only when links are unavailable.
fn try_link(seed: &Path, to: &Path) -> std::io::Result<bool> {
    match std::fs::hard_link(seed, to) {
        Ok(()) => Ok(true),
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        Err(e) if publication_unavailable(&e) => Ok(false),
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e),
    }
}

fn staging_directory(path: &Path) -> Option<PathBuf> {
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    let pid = std::process::id();
    let mut dir = path.with_extension(format!("building-{pid}"));
    if let Err(e) = builder.create(&dir) {
        // A reused PID can have several stale directories. Vary the retry
        // name across launches. Only create() decides whether we own it.
        if e.kind() != std::io::ErrorKind::AlreadyExists {
            return None;
        }
        let nonce = std::time::UNIX_EPOCH
            .elapsed()
            .unwrap_or_default()
            .as_nanos();
        dir = path.with_extension(format!("building-{pid}-{nonce}"));
        builder.create(&dir).ok()?;
    }
    Some(dir)
}

/// Prefer a closed WAL-mode header prepared in a private directory.
/// If staging or publication is unavailable, reserve the name first.
fn seed_replacement(path: &Path, publication: Publication) -> Result<()> {
    use std::io::ErrorKind;

    // A competing opener may have claimed the name since isolation.
    // Reject it before syncing a disposable header. Publication below
    // still has to be exclusive in case the name is taken later.
    if !vacant(path)? {
        return Err(std::io::Error::from(ErrorKind::AlreadyExists).into());
    }
    let Some(dir) = staging_directory(path) else {
        return seed_in_place(path);
    };
    let seed = dir.join("empty.db");
    let moved = (|| -> Result<bool> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        if publication == Publication::HardLink {
            // Isolation already ruled out exclusive rename. Probe links
            // privately before syncing a header we may not be able to use.
            reserve_empty(&seed)?;
            let probe = dir.join("probe");
            if !try_link(&seed, &probe)? {
                seed_in_place(path)?;
                return Ok(false);
            }
            std::fs::remove_file(probe)?;
        }
        write_empty_header(Connection::open(&seed)?)?;
        if publication == Publication::Rename {
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            match rename_exclusive(&seed, path) {
                Ok(()) => return Ok(true),
                Err(e) if publication_unavailable(&e) => {}
                Err(e) => return Err(e.into()),
            }
        }
        if !try_link(&seed, path)? {
            seed_in_place(path)?;
        }
        Ok(false)
    })();
    if !matches!(moved, Ok(true)) {
        let _ = std::fs::remove_file(seed);
    }
    let _ = std::fs::remove_dir(dir);
    moved.map(|_| ())
}

fn sqlite_sidecars(path: &Path) -> [PathBuf; 2] {
    let mut paths = Default::default();
    set_sqlite_sidecars(path, &mut paths);
    paths
}

fn set_sqlite_sidecars(path: &Path, paths: &mut [PathBuf; 2]) {
    for (target, suffix) in paths.iter_mut().zip(["-wal", "-shm"]) {
        let name = target.as_mut_os_string();
        name.clear();
        name.reserve(path.as_os_str().len() + suffix.len());
        name.push(path);
        name.push(suffix);
    }
}

const BACKUP_SLOTS: usize = 1000;
const SMALL_DIR_RESUME_AFTER: usize = 2;

fn backup_directory(path: &Path) -> &Path {
    path.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

// A directory entry can rule out a slot, never prove that one is free.
struct BackupListing<I> {
    prefix: std::ffi::OsString,
    names: Option<std::iter::Take<I>>,
    occupied: [bool; BACKUP_SLOTS],
    probes_left: usize,
    resume_after: usize,
}

fn backup_listing(
    path: &Path,
    prefix: &Path,
    resume_after: usize,
) -> Option<BackupListing<impl Iterator<Item = std::io::Result<std::ffi::OsString>>>> {
    let stem = prefix.file_name()?;
    let mut numbered = std::ffi::OsString::with_capacity(stem.len() + 1);
    numbered.push(stem);
    numbered.push("-");
    let names = std::fs::read_dir(backup_directory(path))
        .ok()?
        .map(|entry| entry.map(|e| e.file_name()));
    Some(BackupListing::new(numbered, names, resume_after))
}

// Only canonical numbered backups can rule out a candidate. The stem may
// contain arbitrary OS bytes, so inspect just the ASCII suffix.
fn backup_slot(suffix: &[u8]) -> Option<usize> {
    let dot = suffix.iter().take(4).position(|&b| b == b'.')?;
    let (digits, ext) = suffix.split_at(dot);
    if !matches!(ext, b".db" | b".db-wal" | b".db-shm") || digits.first() == Some(&b'0') {
        return None;
    }
    let mut n = 0;
    for &digit in digits {
        if !digit.is_ascii_digit() {
            return None;
        }
        n = n * 10 + usize::from(digit - b'0');
    }
    (1..BACKUP_SLOTS).contains(&n).then_some(n)
}

impl<I: Iterator<Item = std::io::Result<std::ffi::OsString>>> BackupListing<I> {
    fn new(prefix: std::ffi::OsString, names: I, resume_after: usize) -> Self {
        Self {
            prefix,
            // One limit across all pauses, even when every entry matches.
            names: Some(names.take(3 * BACKUP_SLOTS)),
            occupied: [false; BACKUP_SLOTS],
            probes_left: 0,
            resume_after,
        }
    }

    fn contains(&mut self, n: usize) -> bool {
        if self.names.is_some() && self.probes_left == 0 {
            self.scan();
        }
        if self.occupied[n] {
            return true;
        }
        // Only actual probes pay for reading more unrelated entries.
        self.probes_left = self.probes_left.saturating_sub(1);
        false
    }

    fn scan(&mut self) {
        const UNRELATED_LIMIT: usize = 32;
        let mut remaining = UNRELATED_LIMIT;
        let mut unrelated = 0;
        let Some(names) = &mut self.names else {
            return;
        };
        for name in names {
            let Ok(name) = name else {
                self.occupied.fill(false);
                break;
            };
            let slot = name
                .as_encoded_bytes()
                .strip_prefix(self.prefix.as_encoded_bytes())
                .and_then(backup_slot);
            if let Some(n) = slot {
                if !self.occupied[n] {
                    self.occupied[n] = true;
                    remaining = (remaining + 12).min(UNRELATED_LIMIT);
                }
            } else {
                unrelated += 1;
                remaining -= 1;
                if remaining == 0 {
                    // A run of older files may precede this second's backups.
                    // If sparse matches extended this batch, wait one more
                    // probe per extra unrelated entry before reading again.
                    self.probes_left = self.resume_after + (unrelated - UNRELATED_LIMIT);
                    return;
                }
            }
        }
        self.names = None;
    }
}

fn unique_backup_paths(path: &Path, stamp: i64) -> Result<(PathBuf, [PathBuf; 2])> {
    use std::fmt::Write;

    // Try the plain name and four low/high pairs before paying for a listing.
    const FIRST_SCAN: usize = 9;
    let mut scan_after = FIRST_SCAN;
    let mut listing = None;
    let mut checked = 0;

    // Reserve once for the longest signed timestamp and three-digit slot.
    let capacity = path.as_os_str().len() + ".damaged-".len() + 20 + "-999.db".len();
    let mut prefix = PathBuf::with_capacity(capacity);
    path.clone_into(&mut prefix);
    let has_name = prefix.set_extension("damaged-");
    if has_name {
        write!(prefix.as_mut_os_string(), "{stamp}").unwrap();
    }
    let mut main = PathBuf::with_capacity(capacity);
    let mut sidecars = std::array::from_fn(|_| PathBuf::with_capacity(capacity + "-wal".len()));
    let mut candidate = |n: usize| -> std::io::Result<bool> {
        if checked == scan_after {
            // A large first directory read can cost dozens of probes. The
            // directory size is only a hint and varies by filesystem.
            if checked == FIRST_SCAN
                && backup_directory(path)
                    .metadata()
                    .is_ok_and(|m| m.len() >= 64 * 1024)
            {
                scan_after = 33; // Plain name and sixteen low/high pairs.
            } else {
                // A short run of older files can hide a dense set of backups.
                // Resume after one low/high pair, but keep large reads spaced out.
                let resume_after = if scan_after == FIRST_SCAN {
                    SMALL_DIR_RESUME_AFTER
                } else {
                    scan_after - 1
                };
                listing = backup_listing(path, &prefix, resume_after);
            }
        }
        checked += 1;
        if listing.as_mut().is_some_and(|entries| entries.contains(n)) {
            return Ok(false);
        }
        // Copy the raw prefix, including the timestamp, without finding the
        // original extension again. Paths without a file name stay unchanged.
        prefix.clone_into(&mut main);
        if has_name {
            let name = main.as_mut_os_string();
            if n != 0 {
                write!(name, "-{n}").unwrap();
            }
            name.push(".db");
        }
        if !vacant(&main)? {
            return Ok(false);
        }
        set_sqlite_sidecars(&main, &mut sidecars);
        Ok(vacant(&sidecars[0])? && vacant(&sidecars[1])?)
    };

    // Keep the usual unsuffixed and -1 names. Older backups fill the low
    // numbers first, so alternate ends of the remaining range. A hole at
    // either end is cheap to find and each number is checked at most once.
    let mut slots = 0..BACKUP_SLOTS;
    let mut probe_high = true;
    while let Some(low) = slots.next() {
        if candidate(low)? {
            return Ok((main, sidecars));
        }
        if low == 0 || !probe_high {
            continue;
        }
        let Some(high) = slots.next_back() else {
            break;
        };
        match candidate(high) {
            Ok(true) => return Ok((main, sidecars)),
            Ok(false) => {}
            // A three-digit suffix or its sidecar may exceed NAME_MAX
            // even when the next one-digit suffix fits.
            Err(e) if e.kind() == std::io::ErrorKind::InvalidFilename => probe_high = false,
            Err(e) => return Err(e.into()),
        }
    }
    Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists))
        .with_context(|| format!("isolating {}", path.display()))
}

/// SQLite says the file is not a database, or is corrupt. Busy, locked,
/// permission and disk-full errors are not damage.
fn is_corrupt(e: &anyhow::Error) -> bool {
    e.chain().any(|c| {
        matches!(
            c.downcast_ref::<rusqlite::Error>()
                .and_then(|e| e.sqlite_error_code()),
            Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
        )
    })
}

pub(crate) fn open_conn(path: &Path) -> Result<Connection> {
    let conn = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    configure_conn(&conn)?;
    Ok(conn)
}

fn configure_conn(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -8192;
         PRAGMA foreign_keys = ON;",
    )?;
    Ok(())
}

// Later chunks of a first scan also have a nonzero watermark. Bound the
// cost of unsuccessful path lookups separately for each kind of rescan.
struct RescanProbe<'a> {
    sql: &'static str,
    stmt: Option<rusqlite::CachedStatement<'a>>,
    misses: usize,
    skip: usize,
}

impl<'a> RescanProbe<'a> {
    fn new(sql: &'static str) -> Self {
        Self {
            sql,
            stmt: None,
            misses: 0,
            skip: 0,
        }
    }

    fn update(
        &mut self,
        conn: &'a Connection,
        metadata: &[&dyn rusqlite::ToSql],
    ) -> rusqlite::Result<bool> {
        if self.skip > 0 {
            self.skip -= 1;
            return Ok(false);
        }
        if self.try_now(conn, metadata)? {
            Ok(true)
        } else {
            // A run of new paths can precede a whole unchanged folder.
            // Space retries out on long appends, then resume on the first hit.
            self.misses += 1;
            if self.misses >= PROBE_MISS_LIMIT {
                let interval = match self.misses - PROBE_MISS_LIMIT {
                    0 => 64,
                    1 => 128,
                    _ => 256,
                };
                self.skip = interval - 1;
            }
            Ok(false)
        }
    }

    // An early retry can end backoff, but a missing path shouldn't extend it.
    fn try_now(
        &mut self,
        conn: &'a Connection,
        metadata: &[&dyn rusqlite::ToSql],
    ) -> rusqlite::Result<bool> {
        let stmt = match &mut self.stmt {
            Some(stmt) => stmt,
            None => self.stmt.insert(conn.prepare_cached(self.sql)?),
        };
        if stmt.execute(metadata)? == 0 {
            return Ok(false);
        }
        self.misses = 0;
        self.skip = 0;
        Ok(true)
    }
}

/// Track what follows inserts and updates separately. Rows handled by
/// the lightweight seen probe leave both histories intact.
#[derive(Default)]
struct InsertOrder {
    last_insert: Option<bool>,
    // Positive runs count inserts, negative runs count updates.
    runs: [i8; 2],
}

impl InsertOrder {
    fn record(&mut self, inserted: bool) {
        if let Some(previous) = self.last_insert.replace(inserted) {
            let run = &mut self.runs[previous as usize];
            *run = if inserted {
                (*run).max(0).saturating_add(1)
            } else {
                (*run).min(0).saturating_sub(1)
            };
        }
    }

    fn prefer_insert(&self) -> Option<bool> {
        let run = self.runs[self.last_insert? as usize];
        // One contrary result resets the run for that predecessor.
        (run.unsigned_abs() >= 4).then_some(run > 0)
    }
}

/// Shared by full scans and tool imports. Watcher batches can delete rows
/// and reuse their ids, so they always use the ordinary insert triggers.
pub(crate) struct FileBatch<'a> {
    conn: &'a Connection,
    bulk_after: Option<i64>,
    rows_left: usize,
    deferred_indexes: bool,
    bulk_cjk: Option<CjkWriter<'a>>,
    append_run: u8,
    order: InsertOrder,
    seen: RescanProbe<'a>,
    revision: RescanProbe<'a>,
    resized: RescanProbe<'a>,
    retimed: RescanProbe<'a>,
    refresh: RescanProbe<'a>,
    reclassified: RescanProbe<'a>,
    insert: Option<rusqlite::CachedStatement<'a>>,
}

impl<'a> FileBatch<'a> {
    pub(crate) fn new(tx: &'a rusqlite::Transaction<'_>, scan_len: Option<usize>) -> Result<Self> {
        // Only the immediate writer can allocate ids above this watermark.
        // At i64::MAX SQLite may fill gaps instead, so retain the triggers.
        let mut bulk_after = None;
        if let Some(len) = scan_len.filter(|&n| n >= BULK_INSERT_MIN) {
            let last: i64 =
                tx.query_row("SELECT coalesce(max(id), 0) FROM files", [], |r| r.get(0))?;
            if last.checked_add(sql_int(len)).is_some() {
                bulk_after = Some(last);
            }
        }
        Ok(Self {
            conn: tx,
            bulk_after,
            rows_left: scan_len.unwrap_or(0),
            deferred_indexes: false,
            bulk_cjk: None,
            append_run: 0,
            order: InsertOrder::default(),
            // Creation time is neither indexed nor part of the version test.
            seen: RescanProbe::new(
                "UPDATE files SET seen_gen = ?1, ctime = ?5 WHERE path = ?2
                 AND size = ?3 AND mtime = ?4 AND kind = ?6
                 AND cloud = ?7 AND stamp IS ?8",
            ),
            // Even with the seen probe disabled, only a version change may
            // clear the hash and advance changed_gen. Both version triggers
            // still run, but no second row update is needed to clear a hash.
            revision: RescanProbe::new(
                "UPDATE files SET seen_gen = ?1, changed_gen = ?1, ctime = ?5,
                 cloud = ?7, stamp = ?8, hash = NULL
                 WHERE path = ?2 AND size = ?3 AND mtime = ?4 AND kind = ?6
                 AND (cloud <> ?7 OR stamp IS NOT ?8)",
            ),
            // With a preserved mtime, avoid rewriting both time indexes.
            resized: RescanProbe::new(
                "UPDATE files SET seen_gen = ?1, changed_gen = ?1, ctime = ?5,
                 size = ?3, cloud = ?7, stamp = ?8, hash = NULL
                 WHERE path = ?2 AND size <> ?3 AND mtime = ?4 AND kind = ?6",
            ),
            // A timestamp change can leave the size index untouched.
            retimed: RescanProbe::new(
                "UPDATE files SET seen_gen = ?1, changed_gen = ?1, ctime = ?5,
                 mtime = ?4, cloud = ?7, stamp = ?8, hash = NULL
                 WHERE path = ?2 AND size = ?3 AND mtime <> ?4 AND kind = ?6",
            ),
            // These two fallbacks never back off. Only changed versions
            // clear the hash and fire the version triggers. Leave matching
            // rows for the lightweight retry even during its backoff.
            refresh: RescanProbe::new(
                "UPDATE files SET seen_gen = ?1, changed_gen = ?1, hash = NULL,
                 size = ?3, mtime = ?4, ctime = ?5, kind = ?6, cloud = ?7, stamp = ?8
                 WHERE path = ?2 AND (size <> ?3 OR mtime <> ?4
                     OR cloud <> ?7 OR stamp IS NOT ?8)",
            ),
            reclassified: RescanProbe::new(
                "UPDATE files SET seen_gen = ?1, ctime = ?5, kind = ?6
                 WHERE path = ?2 AND kind <> ?6 AND size = ?3 AND mtime = ?4
                 AND cloud = ?7 AND stamp IS ?8",
            ),
            insert: if scan_len.is_none() {
                Some(tx.prepare_cached(&LIVE_UPSERT)?)
            } else {
                None
            },
        })
    }

    /// Returns rows written. An unchanged live observation can return zero.
    pub(crate) fn upsert(
        &mut self,
        file: &NewFile,
        gen: i64,
        stamp: Option<&[u8]>,
    ) -> Result<usize> {
        let metadata = params![
            gen,
            file.path,
            file.size,
            file.mtime,
            file.ctime,
            file.kind.as_i64(),
            file.cloud as i64,
            stamp
        ];
        let Some(last) = self.bulk_after else {
            // A tiny rescan can avoid rewriting the size and time indexes.
            // After the first miss, reuse the UPSERT for the rest of the batch.
            // Keep live events and the rowid overflow fallback on their own path.
            if (1..BULK_INSERT_MIN).contains(&self.rows_left)
                && self.insert.is_none()
                && self.seen.try_now(self.conn, metadata)?
            {
                return Ok(1);
            }
            return self.insert_row(file, gen, stamp);
        };
        // The scanner may skip files, so this is an upper bound.
        self.rows_left -= 1;

        // Long appends bypass all the probes. A conflict, even in the
        // first batch, still has to check the existing version.
        let insert_first = last <= 0 || self.append_run >= APPEND_RUN;
        if insert_first {
            let inserted = self.insert_row(file, gen, stamp)?;
            if inserted != 0 {
                return Ok(inserted);
            }
        }

        let skipped_seen = self.seen.skip != 0;
        if self.seen.update(self.conn, metadata)? {
            self.append_run = 0;
            return Ok(1);
        }

        // On the first miss in a nonempty index, a single unique-key lookup
        // can spare an append the cost of preparing all the version updates
        // and their triggers. The immediate transaction keeps the path absent.
        if self.insert.is_none() && self.order.last_insert.is_none() {
            let exists = self
                .conn
                .prepare_cached("SELECT 1 FROM files WHERE path = ?1")?
                .exists([&file.path])?;
            if !exists {
                return self.insert_row(file, gen, stamp);
            }
        }

        // Only reuse a prepared insert, so update-only rescans keep their
        // triggers. Without a consistent pattern, follow the seen probe's
        // backoff. A conflict still needs the ordinary version checks.
        let reuse_insert = !insert_first && self.insert.is_some();
        let insert_next = reuse_insert
            && self
                .order
                .prefer_insert()
                .unwrap_or(self.seen.misses < PROBE_MISS_LIMIT);
        if insert_next && self.insert_row(file, gen, stamp)? != 0 {
            return Ok(1);
        }

        if self.update_version(metadata, stamp.is_some())? {
            self.order.record(false);
            self.append_run = 0;
            return Ok(1);
        }

        // After a version miss, an already prepared insert can rule out
        // new paths before we retry the unchanged-version updates.
        if reuse_insert && !insert_next && self.insert_row(file, gen, stamp)? != 0 {
            return Ok(1);
        }
        // The run of changes may have ended during backoff. Resume lightweight
        // updates without counting a matching row as a metadata change.
        if skipped_seen && self.seen.try_now(self.conn, metadata)? {
            self.append_run = 0;
            return Ok(1);
        }
        if self.reclassified.try_now(self.conn, metadata)? {
            self.order.record(false);
            self.append_run = 0;
            return Ok(1);
        }
        if insert_first || reuse_insert {
            self.append_run = 0;
            return Ok(0);
        }

        // The immediate transaction excludes other writers between the
        // failed path update and the insert.
        self.insert_row(file, gen, stamp)
    }

    fn update_version(
        &mut self,
        metadata: &[&dyn rusqlite::ToSql],
        has_stamp: bool,
    ) -> rusqlite::Result<bool> {
        Ok((has_stamp && self.revision.update(self.conn, metadata)?)
            || self.resized.update(self.conn, metadata)?
            || self.retimed.update(self.conn, metadata)?
            || self.refresh.try_now(self.conn, metadata)?)
    }

    fn insert_row(&mut self, file: &NewFile, gen: i64, stamp: Option<&[u8]>) -> Result<usize> {
        let stmt = match &mut self.insert {
            Some(stmt) => stmt,
            None => {
                let sql = if self.bulk_after.is_some() {
                    // Decide once, at the first insert attempt. A short tail
                    // can use the triggers without changing the schema.
                    if self.rows_left + 1 >= DEFER_INDEXES_MIN {
                        self.conn.execute_batch(
                            "DROP TRIGGER IF EXISTS files_ai; DROP TRIGGER IF EXISTS files_cjk_ai;",
                        )?;
                        self.deferred_indexes = true;
                    }
                    APPEND
                } else {
                    UPSERT
                };
                self.insert.insert(self.conn.prepare_cached(sql)?)
            }
        };
        let written = file.upsert(stmt, gen, stamp)?;
        if written != 0 && self.bulk_after.is_some() {
            // APPEND inserted a fresh row on this transaction's connection.
            // Capture its id before writing to FTS5. A path conflict leaves
            // the stored name and parent intact and must never reuse this id.
            if self.deferred_indexes && (!file.name.is_ascii() || !file.parent.is_ascii()) {
                let id = self.conn.last_insert_rowid();
                let writer = match &mut self.bulk_cjk {
                    Some(writer) => writer,
                    None => self.bulk_cjk.insert(CjkWriter::new(
                        self.conn,
                        "INSERT INTO files_cjk(rowid, name, parent) VALUES (?1, ?2, ?3)",
                    )?),
                };
                writer.insert(id, &file.name, &file.parent)?;
            }
            self.order.record(true);
            self.append_run = self.append_run.saturating_add(1);
        }
        Ok(written)
    }

    pub(crate) fn finish(self) -> Result<()> {
        if let Some(last) = self.bulk_after.filter(|_| self.insert.is_some()) {
            // A 4,000-file batch can spill the default 1 MiB trigram buffer
            // several times. Keep more of a batch together and merge eight
            // segments at a time to avoid rewriting the same postings.
            // FTS5 persists these settings. Only set the pair on a real
            // append, inside its transaction, and respect existing tuning.
            if self
                .conn
                .prepare_cached(
                    "SELECT 1 WHERE NOT EXISTS (
                         SELECT 1 FROM files_fts_config
                         WHERE k IN ('hashsize', 'automerge', 'crisismerge')
                     ) AND EXISTS (SELECT 1 FROM files WHERE id > ?1)",
                )?
                .exists([last])?
            {
                self.conn.execute_batch(
                    "INSERT INTO files_fts(files_fts, rank) VALUES
                     ('hashsize', 2097152), ('automerge', 8);",
                )?;
            }
            if self.deferred_indexes {
                // Feed FTS5 increasing rowids so a query plan change cannot
                // force extra segment flushes for out-of-order inserts.
                self.conn.execute(
                    "INSERT INTO files_fts(rowid, name, name_py, parent)
                     SELECT id, name, name_py, parent FROM files WHERE id > ?1 ORDER BY id",
                    [last],
                )?;
                self.conn.execute_batch(INSERT_TRIGGERS)?;
            }
        }
        flush_cjk(self.conn)
    }
}

/// Runs inside the file writer's transaction. The trigram and short-token
/// indexes become visible together, including to readers on other connections.
fn flush_cjk(conn: &Connection) -> Result<()> {
    // Clearing even an empty table can dirty the database on a replay.
    if !conn
        .prepare_cached("SELECT 1 FROM cjk_pending LIMIT 1")?
        .exists([])?
    {
        return Ok(());
    }
    flush_cjk_through(conn, i64::MAX)
}

struct CjkWriter<'a> {
    put: rusqlite::CachedStatement<'a>,
    name: String,
    parent: String,
}

impl<'a> CjkWriter<'a> {
    fn new(conn: &'a Connection, sql: &str) -> rusqlite::Result<Self> {
        Ok(Self {
            put: conn.prepare_cached(sql)?,
            name: String::new(),
            parent: String::new(),
        })
    }

    fn insert(&mut self, id: i64, name: &str, parent: &str) -> rusqlite::Result<()> {
        crate::cjk::short_tokens(name, &mut self.name);
        crate::cjk::short_tokens(parent, &mut self.parent);
        if !self.name.is_empty() || !self.parent.is_empty() {
            self.put.execute(params![id, self.name, self.parent])?;
        }
        Ok(())
    }
}

fn flush_cjk_through(conn: &Connection, through: i64) -> Result<()> {
    {
        let mut read = conn.prepare_cached(
            "SELECT f.id, f.name, f.parent FROM cjk_pending p CROSS JOIN files f ON f.id = p.id
             WHERE p.id <= ?1 ORDER BY p.id",
        )?;
        // Unlike fresh ids, pending rows may already have been indexed.
        let mut writer = CjkWriter::new(
            conn,
            "INSERT OR REPLACE INTO files_cjk(rowid, name, parent) VALUES (?1, ?2, ?3)",
        )?;
        let mut rows = read.query([through])?;
        while let Some(row) = rows.next()? {
            writer.insert(
                row.get(0)?,
                row.get_ref(1)?.as_str()?,
                row.get_ref(2)?.as_str()?,
            )?;
        }
    }
    if through == i64::MAX {
        conn.execute("DELETE FROM cjk_pending", [])?;
    } else {
        conn.execute("DELETE FROM cjk_pending WHERE id <= ?1", [through])?;
    }
    Ok(())
}

/// Additive migration for existing indexes. Never walk the database at
/// launch. A cancelled full scan resumes from the last committed id.
pub(crate) fn backfill_cjk(conn: &mut Connection, cancel: &AtomicBool) -> Result<()> {
    if cjk_ready(conn)? {
        return Ok(());
    }
    while !cancel.load(Ordering::Relaxed) {
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        // Check each batch inside the write transaction. A legacy writer can
        // leave pending work even when all original rows have been visited.
        if !tx
            .prepare_cached("SELECT 1 FROM meta WHERE key='cjk_v1' AND value='1'")?
            .exists([])?
        {
            let at = get_meta_i64(&tx, "cjk_at")?.unwrap_or(0);
            let last: Option<i64> = tx.query_row(
                "SELECT max(id) FROM (SELECT id FROM files WHERE id > ?1 ORDER BY id LIMIT 2000)",
                [at],
                |r| r.get(0),
            )?;
            if let Some(last) = last {
                tx.execute(
                    "INSERT OR IGNORE INTO cjk_pending SELECT id FROM files WHERE id > ?1 AND id <= ?2",
                    [at, last],
                )?;
                set_meta(&tx, "cjk_at", last)?;
            } else {
                tx.execute("DELETE FROM meta WHERE key='cjk_at'", [])?;
                set_meta(&tx, "cjk_v1", 1)?;
            }
        }
        // Bound actual work as well as the number of legacy rows enqueued.
        let through: Option<i64> = tx.query_row(
            "SELECT max(id) FROM (SELECT id FROM cjk_pending ORDER BY id LIMIT 2000)",
            [],
            |r| r.get(0),
        )?;
        if let Some(id) = through {
            flush_cjk_through(&tx, id)?;
        }
        let done = cjk_ready(&tx)?;
        tx.commit()?;
        if done {
            break;
        }
    }
    Ok(())
}

pub(crate) fn cjk_ready(conn: &Connection) -> Result<bool> {
    Ok(conn
        .prepare_cached(
            "SELECT 1 FROM meta WHERE key='cjk_v1' AND value='1' AND NOT EXISTS (SELECT 1 FROM cjk_pending)",
        )?
        .exists([])?)
}

pub(crate) fn set_meta(conn: &Connection, key: &str, value: impl ToString) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO meta(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value.to_string()],
    )?;
    Ok(())
}

fn read_ocr_enabled(conn: &Connection) -> rusqlite::Result<bool> {
    Ok(get_meta_i64(conn, "ocr_enabled")?.unwrap_or(1) != 0)
}

pub(crate) fn get_meta_i64(conn: &Connection, key: &str) -> rusqlite::Result<Option<i64>> {
    let v: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
        .optional()?;
    Ok(v.and_then(|s| s.parse().ok()))
}

/// Reserve before walking. Watcher writes use this value even while the
/// scan is running. Cancelled and interrupted generations are never reused.
pub(crate) fn reserve_generation(tx: &rusqlite::Transaction<'_>) -> rusqlite::Result<i64> {
    let last = get_meta_i64(tx, "generation")?.unwrap_or(0);
    let next = get_meta_i64(tx, "scan_generation")?
        .unwrap_or(last)
        .max(last)
        + 1;
    set_meta(tx, "scan_generation", next)?;
    Ok(next)
}

/// Delete a path and, when it was a folder, everything under it.
pub(crate) fn remove_tree(conn: &Connection, path: &str) -> Result<usize> {
    if path.trim_end_matches('/').is_empty()
        || Path::new(path) == Path::new(crate::config::VOLUMES)
        || crate::config::volume_offline(Path::new(path))
    {
        return Ok(0);
    }
    let trimmed = path.trim_end_matches('/');
    let prefix = format!("{}/", trimmed);
    // '0' is the byte after '/'. A single watcher batch can remove many paths.
    Ok(conn
        .prepare_cached("DELETE FROM files WHERE path = ?1 OR (path >= ?2 AND path < ?3)")?
        .execute(params![trimmed, prefix, format!("{}0", trimmed)])?)
}

#[cfg(test)]
mod startup_tests {
    use super::*;

    #[test]
    fn interrupted_replacement_has_a_standalone_retryable_header() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        seed_replacement(&path, Publication::Rename).unwrap();
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        let header = std::fs::read(&path).unwrap();
        assert!(!header.is_empty());
        // A competing opener has already claimed this path.
        assert!(seed_replacement(&path, Publication::Rename).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), header);
        {
            let conn = Connection::open(&path).unwrap();
            let mode: String = conn
                .pragma_query_value(None, "journal_mode", |r| r.get(0))
                .unwrap();
            assert_eq!(mode, "wal");
            assert_eq!(
                conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
            assert!(!conn
                .prepare("SELECT 1 FROM sqlite_schema")
                .unwrap()
                .exists([])
                .unwrap());
        }
        let (index, recovery) = Index::open_or_recover(&path).unwrap();
        assert!(recovery.is_none());
        assert!(index.ocr_enabled());
        assert_eq!(index.meta("cjk_v1").unwrap().as_deref(), Some("1"));
        assert!(index.check_integrity().unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn replacement_never_follows_a_dangling_destination() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        let target = dir.path().join("unrelated.db");
        symlink(&target, &path).unwrap();
        assert_eq!(
            reserve_empty(&path).unwrap_err().kind(),
            std::io::ErrorKind::AlreadyExists
        );
        assert!(seed_replacement(&path, Publication::Rename).is_err());
        assert_eq!(std::fs::read_link(&path).unwrap(), target);
        assert!(!target.exists());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn replacement_retries_an_occupied_staging_name() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        let occupied = path.with_extension(format!("building-{}", std::process::id()));
        let stale = path.with_extension(format!("building-{}-1", std::process::id()));
        std::fs::write(&occupied, b"unrelated").unwrap();
        std::fs::write(&stale, b"previous launch").unwrap();
        seed_replacement(&path, Publication::Rename).unwrap();
        assert!(path.metadata().unwrap().len() > 0);
        assert_eq!(std::fs::read(&occupied).unwrap(), b"unrelated");
        assert_eq!(std::fs::read(&stale).unwrap(), b"previous launch");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
    }

    #[test]
    fn link_fallback_leaves_only_a_retryable_database() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        seed_replacement(&path, Publication::HardLink).unwrap();
        assert!(path.is_file());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        let (index, recovery) = Index::open_or_recover(&path).unwrap();
        assert!(recovery.is_none());
        assert_eq!(index.file_count().unwrap(), 0);
        assert!(index.check_integrity().unwrap());
    }

    #[test]
    fn late_backup_collision_keeps_both_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        let (backup, targets) = unique_backup_paths(&path, 42).unwrap();
        for (from, to) in sqlite_sidecars(&path)
            .iter()
            .zip(&targets)
            .chain([(&path, &backup)])
        {
            std::fs::write(from, b"source").unwrap();
            std::fs::write(to, b"competitor").unwrap();
            let err = move_aside(from, to).unwrap_err();
            assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
            assert_eq!(std::fs::read(from).unwrap(), b"source");
            assert_eq!(std::fs::read(to).unwrap(), b"competitor");
        }
    }

    fn backup_slot_path(path: &Path, n: usize) -> PathBuf {
        if n == 0 {
            path.with_extension("damaged-42.db")
        } else {
            path.with_extension(format!("damaged-42-{n}.db"))
        }
    }

    fn occupy_backup_slot(path: &Path, n: usize) -> PathBuf {
        let main = backup_slot_path(path, n);
        // Even an orphan WAL or SHM alone must reserve the whole slot.
        let taken = match n % 3 {
            0 => main,
            1 => sqlite_sidecars(&main)[0].clone(),
            _ => sqlite_sidecars(&main)[1].clone(),
        };
        std::fs::write(&taken, b"keep").unwrap();
        taken
    }

    #[test]
    fn backup_skips_a_busy_prefix_but_respects_high_sidecars() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        occupy_backup_slot(&path, 0);
        occupy_backup_slot(&path, 1);
        let high = path.with_extension("damaged-42-999.db");
        assert_eq!(unique_backup_paths(&path, 42).unwrap().0, high);
        for sidecar in sqlite_sidecars(&high) {
            std::fs::write(&sidecar, b"keep").unwrap();
            assert_eq!(
                unique_backup_paths(&path, 42).unwrap().0,
                path.with_extension("damaged-42-2.db")
            );
            std::fs::remove_file(sidecar).unwrap();
        }
    }

    #[test]
    fn backup_search_preserves_order_with_both_ends_busy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("part.one.db");
        for n in (0..32).chain(969..1000) {
            occupy_backup_slot(&path, n);
        }
        // Similar names must not hide the first free slot.
        for ext in [
            "damaged-42-032.db",
            "damaged-42-+32.db-wal",
            "damaged-42-32.db-shm.old",
            "damaged-420-32.db",
            "damaged-42-1000.db",
        ] {
            std::fs::write(path.with_extension(ext), b"unrelated").unwrap();
        }
        let mut listing = backup_listing(&path, &path.with_extension("damaged-42"), 8).unwrap();
        listing.scan();
        let taken = listing.occupied;
        for (n, &busy) in taken.iter().enumerate().skip(1) {
            assert_eq!(busy, !(32..969).contains(&n), "slot {n}");
        }
        let low = path.with_extension("damaged-42-32.db");
        let high = path.with_extension("damaged-42-968.db");
        assert_eq!(unique_backup_paths(&path, 42).unwrap().0, low);
        for sidecar in sqlite_sidecars(&low) {
            std::fs::write(&sidecar, b"keep").unwrap();
            assert_eq!(unique_backup_paths(&path, 42).unwrap().0, high);
            std::fs::remove_file(sidecar).unwrap();
        }
    }

    #[test]
    fn backup_slots_require_canonical_ascii_names() {
        for n in 1..BACKUP_SLOTS {
            for ext in [".db", ".db-wal", ".db-shm"] {
                assert_eq!(backup_slot(format!("{n}{ext}").as_bytes()), Some(n));
            }
        }
        for suffix in [
            &b""[..],
            b".db",
            b"0.db",
            b"01.db-wal",
            b"1000.db",
            b"+1.db",
            b"-1.db-shm",
            b"1a.db",
            b"2\xff.db",
            b"3",
            b"4.",
            b"5.db-shm.old",
            b"6.db-WAL",
            b"7.db\xff",
            b"8.db-wal-shm",
            b"9..db",
        ] {
            assert_eq!(backup_slot(suffix), None, "{suffix:?}");
        }
    }

    #[test]
    fn backup_listing_extends_the_search_only_for_new_slots() {
        let prefix = "index.damaged-42-";
        let stale = |n| std::iter::repeat_with(|| Ok("index.damaged-41-1.db".into())).take(n);
        let names = stale(31)
            .chain([Ok("index.damaged-42-19.db-wal".into())])
            .chain(stale(12))
            .chain([Ok("index.damaged-42-20.db-shm".into())])
            .chain([Ok("index.damaged-42-20.db".into())])
            .chain(stale(13))
            .chain([Ok("index.damaged-42-21.db".into())]);
        let mut listing = BackupListing::new(prefix.into(), names, 8);
        listing.scan();
        let taken = listing.occupied;
        assert!(taken[19] && taken[20] && !taken[21]);
    }

    #[test]
    fn backup_listing_caps_unrelated_and_total_entries() {
        let prefix = "index.damaged-42-";
        let names = [Ok("index.damaged-42-1.db".into())]
            .into_iter()
            .chain(std::iter::repeat_with(|| Ok("old.db".into())).take(32))
            .chain([Ok("index.damaged-42-2.db".into())]);
        let mut listing = BackupListing::new(prefix.into(), names, 8);
        listing.scan();
        let taken = listing.occupied;
        assert!(taken[1] && !taken[2]);

        let names = std::iter::repeat_with(|| Ok("index.damaged-42-1.db".into()))
            .take(3 * BACKUP_SLOTS)
            .chain([Ok("index.damaged-42-2.db".into())]);
        let mut listing = BackupListing::new(prefix.into(), names, 8);
        listing.scan();
        let taken = listing.occupied;
        assert!(taken[1] && !taken[2]);
    }

    #[test]
    fn backup_listing_resumes_after_one_unlisted_pair_in_small_directories() {
        let stale = std::iter::repeat_with(|| Ok("old.db".into())).take(32);
        let names = [Ok("index.damaged-42-17.db".into())]
            .into_iter()
            .chain(stale)
            .chain([Ok("index.damaged-42-18.db-wal".into())])
            .chain([Ok("index.damaged-42-19.db-shm".into())]);
        let mut listing =
            BackupListing::new("index.damaged-42-".into(), names, SMALL_DIR_RESUME_AFTER);
        assert!(listing.contains(17));
        for n in [1, 999] {
            assert!(!listing.contains(n));
            assert!(!listing.occupied[18]);
        }
        assert!(listing.contains(18));
        assert!(listing.contains(19));
        assert!(listing.occupied[17]);
        assert!(listing.names.is_none());
    }

    #[test]
    fn backup_listing_does_not_replenish_for_a_sidecar_from_an_earlier_batch() {
        let stale = |n| std::iter::repeat_with(|| Ok("old.db".into())).take(n);
        let names = [Ok("index.damaged-42-19.db".into())]
            .into_iter()
            .chain(stale(32))
            .chain(stale(31))
            .chain([Ok("index.damaged-42-19.db-wal".into())])
            .chain(stale(1))
            .chain([Ok("index.damaged-42-20.db-shm".into())]);
        let mut listing = BackupListing::new("index.damaged-42-".into(), names, 8);
        for n in 1..=8 {
            assert!(!listing.contains(n));
        }
        // The WAL belongs to a known slot. The next stale entry must pause
        // the scan again, and skipping slot 19 must not count as a probe.
        assert!(listing.contains(19));
        for n in 9..=16 {
            assert!(!listing.contains(n));
            assert!(!listing.occupied[20]);
        }
        assert!(listing.contains(20));
    }

    #[test]
    fn backup_listing_spaces_out_sparse_and_large_batches() {
        for (interval, expected) in [(SMALL_DIR_RESUME_AFTER, 14), (32, 44)] {
            let stale = |n| std::iter::repeat_with(|| Ok("old.db".into())).take(n);
            let names = stale(31)
                .chain([Ok("index.damaged-42-99.db".into())])
                .chain(stale(13))
                .chain([Ok("index.damaged-42-100.db-wal".into())]);
            let mut listing = BackupListing::new("index.damaged-42-".into(), names, interval);
            for n in 1..=expected {
                assert!(!listing.contains(n));
                assert!(!listing.occupied[100]);
            }
            assert!(listing.contains(100));
        }
    }

    #[test]
    fn backup_listing_shares_one_limit_across_pauses() {
        let names = std::iter::repeat_with(|| Ok("old.db".into()))
            .take(64)
            .chain(
                std::iter::repeat_with(|| Ok("index.damaged-42-30.db".into()))
                    .take(3 * BACKUP_SLOTS - 65),
            )
            .chain([
                Ok("index.damaged-42-31.db".into()),
                Ok("index.damaged-42-32.db".into()),
            ]);
        let mut listing = BackupListing::new("index.damaged-42-".into(), names, 8);
        for n in 1..=16 {
            assert!(!listing.contains(n));
        }
        assert!(listing.contains(31));
        assert!(!listing.contains(32));
        assert!(listing.names.is_none());
    }

    #[test]
    fn backup_listing_discards_earlier_batches_on_late_error() {
        let names = [Ok("index.damaged-42-20.db".into())]
            .into_iter()
            .chain(std::iter::repeat_with(|| Ok("old.db".into())).take(32))
            .chain([
                Ok("index.damaged-42-21.db".into()),
                Err(std::io::ErrorKind::PermissionDenied.into()),
            ])
            .chain(std::iter::once_with(|| panic!("read past error")));
        let mut listing = BackupListing::new("index.damaged-42-".into(), names, 8);
        for n in 1..=8 {
            assert!(!listing.contains(n));
        }
        assert!(listing.occupied[20]);
        assert!(!listing.contains(20));
        assert!(!listing.contains(21));
        assert!(listing.names.is_none());
    }

    #[test]
    fn backup_listing_discards_partial_results_on_error() {
        let names = [
            Ok("index.damaged-42-1.db".into()),
            Err(std::io::ErrorKind::PermissionDenied.into()),
        ];
        let mut listing = BackupListing::new("index.damaged-42-".into(), names.into_iter(), 8);
        assert!(!listing.contains(1));
        assert!(!listing.contains(2));
        assert!(listing.names.is_none());
    }

    #[test]
    fn backup_search_covers_all_slots_and_finds_the_last_hole() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        let occupied: Vec<_> = (0..999).map(|n| occupy_backup_slot(&path, n)).collect();
        let (last, sidecars) = unique_backup_paths(&path, 42).unwrap();
        assert_eq!(last, path.with_extension("damaged-42-999.db"));
        assert_eq!(sidecars, sqlite_sidecars(&last));
        occupy_backup_slot(&path, 999);
        let err = unique_backup_paths(&path, 42).unwrap_err();
        assert_eq!(
            err.downcast_ref::<std::io::Error>().unwrap().kind(),
            std::io::ErrorKind::AlreadyExists
        );
        std::fs::remove_file(&occupied[500]).unwrap();
        let (hole, _) = unique_backup_paths(&path, 42).unwrap();
        assert_eq!(hole, path.with_extension("damaged-42-500.db"));
        assert_eq!(std::fs::read(last).unwrap(), b"keep");
    }

    #[test]
    fn backup_paths_reset_after_longer_names_and_sidecar_collisions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.archive.sqlite");
        for (number, part) in [("", ".db-wal"), ("-1", ".db"), ("-999", ".db-shm")] {
            let name = format!("notes.archive.damaged--42{number}{part}");
            std::fs::write(dir.path().join(name), b"keep").unwrap();
        }
        let (main, [wal, shm]) = unique_backup_paths(&path, -42).unwrap();
        assert_eq!(main, dir.path().join("notes.archive.damaged--42-2.db"));
        assert_eq!(wal, dir.path().join("notes.archive.damaged--42-2.db-wal"));
        assert_eq!(shm, dir.path().join("notes.archive.damaged--42-2.db-shm"));
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn backup_retries_short_suffix_when_long_sidecar_does_not_fit() {
        let dir = tempfile::tempdir().unwrap();
        let stem = "x".repeat(255 - ".damaged-42-2.db-shm".len());
        let path = dir.path().join(format!("{stem}.db"));
        occupy_backup_slot(&path, 0);
        occupy_backup_slot(&path, 1);
        let long = path.with_extension("damaged-42-999.db");
        let (free, _) = unique_backup_paths(&path, 42).unwrap();
        // Filesystems with larger name limits can use the long suffix.
        if vacant(&sqlite_sidecars(&long)[1]).is_err() {
            assert_eq!(free, path.with_extension("damaged-42-2.db"));
        } else {
            assert_eq!(free, long);
        }
    }

    #[test]
    #[ignore = "short backup name selection benchmark"]
    fn backup_selection_latency() {
        let counts = [0, 1, 2, 8, 9, 16, 256, 999];
        measure_backup_selection("prefix", &counts);
        measure_backup_selection("both", &counts);
        measure_backup_selection("shared", &[8, 16, 31, 32, 33, 64, 65, 256, 999]);
        measure_backup_selection("shared_wal", &[25, 256, 999]);
        measure_backup_selection("shared_shm", &[25, 256, 999]);
        measure_backup_selection("older_first", &[9, 16, 17, 24, 25, 64, 256, 999]);
        measure_backup_selection("mixed", &[256, 999]);
    }

    fn measure_backup_selection(layout: &str, counts: &[usize]) {
        let both_ends = layout != "prefix";
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        let unrelated = match layout {
            "shared" | "shared_wal" | "shared_shm" => 3000,
            "older_first" => 64,
            _ => 0,
        };
        for i in 0..unrelated {
            std::fs::write(path.with_extension(format!("unrelated-{i}")), b"old").unwrap();
        }
        let mut filled: usize = 0;
        for &occupied in counts {
            while filled < occupied {
                let slot = if !both_ends || filled == 0 {
                    filled
                } else if filled % 2 == 0 {
                    BACKUP_SLOTS - filled / 2
                } else {
                    filled.div_ceil(2)
                };
                if matches!(layout, "shared_wal" | "shared_shm") {
                    let [wal, shm] = sqlite_sidecars(&backup_slot_path(&path, slot));
                    std::fs::write(if layout == "shared_wal" { wal } else { shm }, b"keep")
                        .unwrap();
                } else {
                    occupy_backup_slot(&path, slot);
                }
                if layout == "mixed" {
                    let old = path.with_extension(format!("damaged-41-{slot}.db"));
                    std::fs::write(old, b"old").unwrap();
                }
                filled += 1;
            }
            let (main, sidecars) = unique_backup_paths(&path, 42).unwrap();
            let next = if !both_ends && occupied >= 2 {
                BACKUP_SLOTS - 1
            } else if occupied == 0 || occupied % 2 == 1 {
                occupied.div_ceil(2)
            } else {
                BACKUP_SLOTS - occupied / 2
            };
            let suffix = if next == 0 {
                "damaged-42.db".to_owned()
            } else {
                format!("damaged-42-{next}.db")
            };
            assert_eq!(main, path.with_extension(suffix));
            assert_eq!(sidecars, sqlite_sidecars(&main));
            assert!(vacant(&main).unwrap() && sidecars.iter().all(|p| vacant(p).unwrap()));
            let batch = if both_ends && occupied >= 256 { 2 } else { 16 };
            let mut samples = [Duration::ZERO; 9];
            for sample in &mut samples {
                let start = std::time::Instant::now();
                for _ in 0..batch {
                    std::hint::black_box(unique_backup_paths(&path, 42).unwrap());
                }
                *sample = start.elapsed() / batch;
            }
            samples.sort_unstable();
            println!(
                "backup selection layout={layout} occupied={occupied} p50_ns={}",
                samples[4].as_nanos()
            );
        }
    }

    #[test]
    fn ordinary_creation_claim_is_exclusive_and_retryable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        reserve_empty(&path).unwrap();
        assert_eq!(path.metadata().unwrap().len(), 0);
        let (index, recovery) = Index::open_or_recover(&path).unwrap();
        assert!(recovery.is_none());
        assert!(index.check_integrity().unwrap());
        drop(index);
        let bytes = std::fs::read(&path).unwrap();
        let err = reserve_empty(&path).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        assert!(std::fs::read(&path).unwrap() == bytes);
    }

    #[test]
    fn rejected_header_commit_is_reported_and_retryable() {
        unsafe extern "C" fn reject(_: *mut std::ffi::c_void) -> std::ffi::c_int {
            1
        }

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        let conn = Connection::open(&path).unwrap();
        // SAFETY: the callback has no state, outlives the connection and
        // neither accesses SQLite nor unwinds through C.
        unsafe {
            rusqlite::ffi::sqlite3_commit_hook(conn.handle(), Some(reject), std::ptr::null_mut());
        }
        let err = write_empty_header(conn).unwrap_err();
        assert_eq!(
            err.downcast_ref::<rusqlite::Error>()
                .unwrap()
                .sqlite_error_code(),
            Some(rusqlite::ErrorCode::ConstraintViolation)
        );
        let (index, recovery) = Index::open_or_recover(&path).unwrap();
        assert!(recovery.is_none());
        assert!(index.check_integrity().unwrap());
    }

    #[test]
    fn in_place_header_is_retryable_and_releases_exclusive_locking() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        seed_in_place(&path).unwrap();
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        let conn = Connection::open(&path).unwrap();
        let mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
        assert!(!conn
            .prepare("SELECT 1 FROM sqlite_schema")
            .unwrap()
            .exists([])
            .unwrap());
        let (index, recovery) = Index::open_or_recover(&path).unwrap();
        assert!(recovery.is_none());
        assert!(index.check_integrity().unwrap());
        conn.busy_timeout(Duration::ZERO).unwrap();
        conn.execute_batch("BEGIN IMMEDIATE; ROLLBACK;").unwrap();
        assert_eq!(index.file_count().unwrap(), 0);
    }

    #[test]
    fn reserved_header_refuses_a_database_populated_by_another_opener() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        reserve_empty(&path).unwrap();
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE existing(x); INSERT INTO existing VALUES(42);")
            .unwrap();
        let bytes = std::fs::read(&path).unwrap();
        let err = seed_reserved(&path).unwrap_err();
        assert_eq!(
            err.downcast_ref::<std::io::Error>().unwrap().kind(),
            std::io::ErrorKind::AlreadyExists
        );
        assert!(std::fs::read(&path).unwrap() == bytes);
        assert_eq!(
            conn.query_row("SELECT x FROM existing", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            42
        );
    }

    #[test]
    fn reserved_header_leaves_an_uncheckpointed_wal_intact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        reserve_empty(&path).unwrap();
        let conn = Connection::open(&path).unwrap();
        conn.set_db_config(
            rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
            true,
        )
        .unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE existing(x);")
            .unwrap();
        drop(conn);
        let [wal, _] = sqlite_sidecars(&path);
        let bytes = std::fs::read(&path).unwrap();
        let pending = std::fs::read(&wal).unwrap();
        assert!(!pending.is_empty());
        assert!(seed_reserved(&path).is_err());
        assert!(std::fs::read(&path).unwrap() == bytes);
        assert!(std::fs::read(&wal).unwrap() == pending);
    }

    #[cfg(unix)]
    #[test]
    fn in_place_header_accepts_a_linked_parent_but_never_a_linked_file() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let alias = dir.path().join("alias");
        symlink(".", &alias).unwrap();
        seed_in_place(&alias.join("index.db")).unwrap();
        let target = dir.path().join("target.db");
        reserve_empty(&target).unwrap();
        let path = dir.path().join("swapped.db");
        symlink(&target, &path).unwrap();
        assert!(seed_in_place(&path).is_err());
        assert!(seed_reserved(&path).is_err());
        assert_eq!(target.metadata().unwrap().len(), 0);
    }

    #[test]
    fn failed_main_move_restores_both_sidecars() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("missing.db");
        let [wal, shm] = sqlite_sidecars(&path);
        std::fs::write(&wal, b"pending data").unwrap();
        std::fs::write(&shm, b"shared").unwrap();
        assert!(Index::isolate(&path).is_err());
        assert_eq!(std::fs::read(wal).unwrap(), b"pending data");
        assert_eq!(std::fs::read(shm).unwrap(), b"shared");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn backup_avoids_dangling_links_and_keeps_raw_path_bytes() {
        use std::os::unix::{ffi::OsStrExt, fs::symlink};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(std::ffi::OsStr::from_bytes(b"raw-\xff.db"));
        let taken = path.with_extension("damaged-42.db");
        symlink("missing", sqlite_sidecars(&taken)[1].as_path()).unwrap();
        let (free, _) = unique_backup_paths(&path, 42).unwrap();
        assert_eq!(free, path.with_extension("damaged-42-1.db"));
        let high = path.with_extension("damaged-42-999.db-wal");
        symlink("missing", &high).unwrap();
        assert!(backup_listing(&path, &path.with_extension("damaged-42"), 8)
            .unwrap()
            .contains(999));
        let wal = dir
            .path()
            .join(std::ffi::OsStr::from_bytes(b"raw-\xff.db-wal"));
        std::fs::write(&path, b"broken").unwrap();
        std::fs::write(&wal, b"pending").unwrap();
        Index::isolate(&path).unwrap();
        let backup = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|f| f.unwrap().path())
            .find(|f| f.extension().is_some_and(|e| e == "db"))
            .unwrap();
        assert!(!wal.exists());
        assert_eq!(std::fs::read(&backup).unwrap(), b"broken");
        assert_eq!(
            std::fs::read(&sqlite_sidecars(&backup)[0]).unwrap(),
            b"pending"
        );
    }

    fn unexpected_residency(_: usize, _: &mut [bool]) -> bool {
        panic!("a short file or slow open should skip the snapshot")
    }

    #[test]
    fn prefetch_skips_small_files_and_limits_warm_samples() {
        for len in [-1, 0, 256 * 1024, 260 * 1024 - 1] {
            for open in [Duration::ZERO, Duration::from_millis(2)] {
                assert_eq!(
                    cold_prefetch_end(
                        len,
                        open,
                        &mut [false; PREFETCH_BLOCKS],
                        unexpected_residency,
                        |_, _| panic!("unexpected probe")
                    ),
                    None
                );
            }
        }
        let mut probes = 0;
        let end = cold_prefetch_end(
            i64::MAX,
            Duration::from_micros(1999),
            &mut [false; PREFETCH_BLOCKS],
            |end, flags| {
                assert_eq!(end, PREFETCH_LIMIT);
                flags.fill(true);
                true
            },
            |offset, buf| {
                assert_eq!(buf.len(), 4096);
                assert_eq!(offset, 256 * 1024 + probes * 1024 * 1024);
                probes += 1;
                Some(Duration::from_micros(1))
            },
        );
        assert_eq!(probes, 32);
        assert_eq!(end, None);
    }

    #[test]
    fn a_cold_block_after_a_fast_open_skips_random_reads() {
        for (len, missing) in [(260 * 1024, 1), (3 * 1024 * 1024, 5), (i64::MAX, 254)] {
            let mut resident = [false; PREFETCH_BLOCKS];
            let end = cold_prefetch_end(
                len,
                Duration::ZERO,
                &mut resident,
                |end, flags| {
                    assert_eq!(end as i64, len.min(PREFETCH_LIMIT as i64));
                    flags.fill(true);
                    flags[missing] = false;
                    true
                },
                |_, _| panic!("a known cold block should trigger read-ahead immediately"),
            );
            let end = end.unwrap();
            assert_eq!(end as i64, len.min(PREFETCH_LIMIT as i64));
            for (block, &cached) in resident.iter().enumerate() {
                let covered = (block + 1) * PREFETCH_BLOCK <= end - PREFETCH_PADDING;
                assert_eq!(cached, covered && block != missing);
            }
        }
    }

    #[test]
    fn warm_or_failed_snapshots_keep_the_timed_probes() {
        let len = 3 * 1024 * 1024;
        for success in [true, false] {
            let mut offsets = Vec::new();
            let mut resident = [false; PREFETCH_BLOCKS];
            let end = cold_prefetch_end(
                len as i64,
                Duration::ZERO,
                &mut resident,
                |end, flags| {
                    assert_eq!(end, len);
                    // The VFS padding excludes the last block. A failed
                    // snapshot must not turn partial results into a sweep.
                    flags[..len / PREFETCH_BLOCK - 1].fill(true);
                    flags[5] = success;
                    success
                },
                |offset, _| {
                    offsets.push(offset);
                    Some(Duration::from_micros(1))
                },
            );
            assert_eq!(offsets, [256 * 1024, 1280 * 1024, 2304 * 1024]);
            assert!(!resident.contains(&true));
            assert_eq!(end, None);
        }
    }

    #[test]
    fn prefetch_bounds_sequential_reads_and_stops_on_io_errors() {
        for len in [1_500_000, i64::MAX] {
            let mut sampled = false;
            let end = cold_prefetch_end(
                len,
                Duration::ZERO,
                &mut [false; PREFETCH_BLOCKS],
                |_, _| false,
                |offset, buf| {
                    assert!(!sampled);
                    assert_eq!((offset, buf.len()), (256 * 1024, 4096));
                    sampled = true;
                    Some(Duration::from_millis(1))
                },
            )
            .unwrap();
            assert!(sampled);
            assert_eq!(end as i64, len.min(32 * 1024 * 1024));
            let mut next = 0;
            sweep_cold_pages(end, None, |offset, buf| {
                assert_eq!(offset, next);
                assert!((1..=128 * 1024).contains(&buf.len()));
                next += buf.len() as i64;
                true
            });
            assert_eq!(next, end as i64);
        }
        assert_eq!(
            cold_prefetch_end(
                i64::MAX,
                Duration::ZERO,
                &mut [false; PREFETCH_BLOCKS],
                |_, _| false,
                |_, _| None
            ),
            None
        );
        let mut reads = 0;
        sweep_cold_pages(PREFETCH_LIMIT, None, |_, _| {
            reads += 1;
            reads != 2
        });
        assert_eq!(reads, 2);
    }

    #[test]
    fn small_prefetch_refresh_needs_two_complete_cached_blocks() {
        let mut resident = [false; PREFETCH_BLOCKS];
        let end = 4 * PREFETCH_BLOCK + PREFETCH_PADDING;
        assert!(!should_refresh_prefetch(end, &resident));
        assert!(should_refresh_prefetch(PREFETCH_REFRESH_MIN, &resident));
        resident[0] = true;
        assert!(!should_refresh_prefetch(
            PREFETCH_REFRESH_MIN - 4096,
            &resident
        ));
        resident[3] = true;
        assert!(!should_refresh_prefetch(end - 1, &resident));
        assert!(should_refresh_prefetch(end, &resident));
        resident[0] = false;
        resident[2] = true;
        assert!(should_refresh_prefetch(end, &resident));
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn hints_trim_cached_halves_only_in_complete_windows_before_a_fresh_snapshot() {
        let chunk = 2 * PREFETCH_BLOCK;
        let mut resident = [true; PREFETCH_BLOCKS];
        resident[2] = false;
        resident[5] = false;
        for end in [
            PREFETCH_REFRESH_MIN - 4096,
            PREFETCH_REFRESH_MIN,
            PREFETCH_LIMIT,
        ] {
            let mut calls = Vec::new();
            assert!(hint_cold_pages(end, &resident, |pos, n| {
                calls.push((pos, n));
                true
            }));
            let len = end - PREFETCH_PADDING;
            let tail = len / chunk * chunk;
            assert!(should_refresh_prefetch(end, &resident));
            assert_eq!(
                calls,
                [
                    (chunk, PREFETCH_BLOCK),
                    (5 * PREFETCH_BLOCK, PREFETCH_BLOCK),
                    (tail, len - tail)
                ]
            );
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn hints_stop_on_a_failed_half_and_leave_short_tails_intact() {
        let block = PREFETCH_BLOCK;
        let mut resident = [true; PREFETCH_BLOCKS];
        resident[1] = false;
        resident[2] = false;
        let mut calls = Vec::new();
        assert!(!hint_cold_pages(
            PREFETCH_REFRESH_MIN,
            &resident,
            |pos, n| {
                calls.push((pos, n));
                calls.len() < 2
            }
        ));
        assert_eq!(calls, [(block, block), (2 * block, block)]);

        let start = PREFETCH_REFRESH_MIN;
        for tail in [0, 4096, block, block + 4096, 2 * block - 4096] {
            calls.clear();
            let end = start + tail + PREFETCH_PADDING;
            assert!(hint_cold_pages(end, &resident, |pos, n| {
                calls.push((pos, n));
                true
            }));
            let mut expected = vec![(block, block), (2 * block, block)];
            if tail != 0 {
                expected.push((start, tail));
            }
            assert_eq!(calls, expected);
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn hints_preserve_cold_chunk_boundaries_and_stop_on_error() {
        let len = PREFETCH_LIMIT - PREFETCH_PADDING;
        let mut calls = Vec::new();
        let resident = [false; PREFETCH_BLOCKS];
        assert!(hint_cold_pages(PREFETCH_LIMIT, &resident, |pos, n| {
            calls.push((pos, n));
            true
        }));
        let chunk = 256 * 1024;
        let expected: Vec<_> = (0..len)
            .step_by(chunk)
            .map(|pos| (pos, chunk.min(len - pos)))
            .collect();
        assert_eq!(calls, expected);
        calls.clear();
        assert!(!hint_cold_pages(PREFETCH_LIMIT, &resident, |pos, n| {
            calls.push((pos, n));
            calls.len() < 2
        }));
        assert_eq!(calls, expected[..2]);
    }

    #[test]
    fn prefetch_trims_resident_edges_but_keeps_one_read_per_block() {
        for page in [4096, 16384, 65536, PREFETCH_BLOCK] {
            let n = PREFETCH_BLOCK / page;
            let mut pages = vec![0x03; 4 * n];
            pages[n] = 0x02;
            pages[3 * n - 1] = 0;
            pages[3 * n..].fill(0);
            let snapshot = PageResidency {
                pages,
                pages_per_block: n,
            };
            let end = 4 * PREFETCH_BLOCK + PREFETCH_PADDING;
            let mut reads = Vec::new();
            sweep_cold_pages(end, Some(&snapshot), |offset, buf| {
                reads.push((offset as usize, buf.len()));
                true
            });
            assert_eq!(
                reads,
                [
                    (PREFETCH_BLOCK, page),
                    (3 * PREFETCH_BLOCK - page, page),
                    (3 * PREFETCH_BLOCK, PREFETCH_BLOCK),
                    (4 * PREFETCH_BLOCK, PREFETCH_PADDING),
                ]
            );
        }
    }

    #[test]
    fn prefetch_spans_separated_missing_pages_and_stops_on_error() {
        let page = 16384;
        let snapshot = PageResidency {
            pages: vec![1, 0, 1, 1, 1, 2, 1, 1],
            pages_per_block: PREFETCH_BLOCK / page,
        };
        for success in [false, true] {
            let mut reads = Vec::new();
            sweep_cold_pages(2 * PREFETCH_BLOCK, Some(&snapshot), |offset, buf| {
                reads.push((offset as usize, buf.len()));
                success
            });
            let expected = [(page, 5 * page), (PREFETCH_BLOCK, PREFETCH_BLOCK)];
            assert_eq!(reads, expected[..if success { 2 } else { 1 }]);
        }
    }

    #[test]
    fn prefetch_reads_the_last_uncovered_block_at_the_limit() {
        let mut reads = Vec::new();
        let snapshot = PageResidency {
            pages: vec![1; (PREFETCH_LIMIT - PREFETCH_PADDING) / PREFETCH_BLOCK],
            pages_per_block: 1,
        };
        sweep_cold_pages(PREFETCH_LIMIT, Some(&snapshot), |offset, buf| {
            reads.push((offset as usize, buf.len()));
            true
        });
        assert_eq!(reads, [(PREFETCH_LIMIT - PREFETCH_BLOCK, PREFETCH_BLOCK)]);
    }

    #[test]
    fn slow_open_starts_sequentially_and_honors_the_same_limits() {
        for len in [260 * 1024, 1_500_000, i64::MAX] {
            let end = cold_prefetch_end(
                len,
                Duration::from_millis(2),
                &mut [false; PREFETCH_BLOCKS],
                unexpected_residency,
                |_, _| panic!("unexpected probe on slow open"),
            )
            .unwrap();
            assert_eq!(end as i64, len.min(32 * 1024 * 1024));
            let mut next = 0;
            sweep_cold_pages(end, None, |offset, buf| {
                assert_eq!(offset, next);
                assert_eq!(buf.len() as i64, (end as i64 - next).min(128 * 1024));
                next += buf.len() as i64;
                true
            });
            assert_eq!(next, end as i64);
        }
    }

    #[test]
    fn timed_probe_still_detects_a_cold_uncovered_tail() {
        let mut offsets = Vec::new();
        let len = 1280 * 1024 + 4096;
        let mut resident = [false; PREFETCH_BLOCKS];
        let end = cold_prefetch_end(
            len,
            Duration::ZERO,
            &mut resident,
            |_, flags| {
                flags[..10].fill(true);
                true
            },
            |offset, _| {
                offsets.push(offset);
                match offsets.len() {
                    1 => Some(Duration::from_micros(99)),
                    2 => Some(Duration::from_micros(100)),
                    _ => panic!("unexpected probe after cold sample"),
                }
            },
        );
        assert_eq!(end, Some(len as usize));
        assert_eq!(offsets, [256 * 1024, 1280 * 1024]);
        assert!(!resident.contains(&true));
    }

    #[test]
    fn startup_configures_the_check_cache_without_a_prefetch_plan() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "cache_size", -READER_CACHE_KIB)
            .unwrap();
        prefetch_for_check(&mut conn, Duration::ZERO).unwrap();
        let cache: i64 = conn
            .query_row("PRAGMA cache_size", [], |r| r.get(0))
            .unwrap();
        assert_eq!(cache, -BULK_READ_CACHE_KIB);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn cold_sweep_preserves_the_probe_mapping_limit_and_contents() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("prefetch.db");
        {
            let index = Index::open(&path).unwrap();
            index
                .conn()
                .execute_batch(
                    "CREATE TABLE payload(data BLOB);
                 INSERT INTO payload VALUES(zeroblob(4194304));",
                )
                .unwrap();
        }
        let (mut conn, _, _) = open_startup_probe(&path).unwrap();
        // Some SQLite builds disable mmap and return no row for this pragma.
        let mapping_limit = |db: &Connection| {
            db.query_row("PRAGMA mmap_size", [], |r| r.get::<_, i64>(0))
                .optional()
                .unwrap()
        };
        for bytes in [0, 524288] {
            conn.pragma_update(None, "mmap_size", bytes).unwrap();
            let before = mapping_limit(&conn);
            for elapsed in [Duration::ZERO, Duration::from_millis(2)] {
                prefetch_for_check(&mut conn, elapsed).unwrap();
                assert_eq!(mapping_limit(&conn), before);
            }
            let cache: i64 = conn
                .query_row("PRAGMA cache_size", [], |r| r.get(0))
                .unwrap();
            assert_eq!(cache, -BULK_READ_CACHE_KIB);
            assert!(check_integrity_conn(&conn).unwrap());
            let len: i64 = conn
                .query_row("SELECT length(data) FROM payload", [], |r| r.get(0))
                .unwrap();
            assert_eq!(len, 4194304);
        }
    }

    #[test]
    fn startup_still_detects_damage_beyond_a_valid_header() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("damaged.db");
        {
            let index = Index::open(&path).unwrap();
            index
                .conn()
                .execute_batch(
                    "CREATE TABLE broken(data BLOB CHECK(length(data) < 10));
                 PRAGMA ignore_check_constraints=ON;
                 INSERT INTO broken VALUES(zeroblob(524288));",
                )
                .unwrap();
        }
        assert_eq!(open_startup_probe(&path).unwrap().1, SCHEMA_VERSION);
        assert!(matches!(
            check_startup(&path).unwrap(),
            StartupCheck::Recover(RecoveryReason::Corrupt)
        ));
        let (fresh, recovery) = Index::open_or_recover(&path).unwrap();
        let recovery = recovery.unwrap();
        assert_eq!(recovery.reason, RecoveryReason::Corrupt);
        assert!(recovery.backup_created);
        assert!(fresh.check_integrity().unwrap());
    }

    #[test]
    fn overview_restores_the_summary_cache_after_success_and_error() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("overview.db")).unwrap();
        let check_cache = || {
            let slot = index.summary_reader.lock().unwrap();
            let conn = &slot.as_ref().unwrap().conn;
            let kib: i64 = conn
                .query_row("PRAGMA cache_size", [], |row| row.get(0))
                .unwrap();
            assert_eq!(kib, -SUMMARY_CACHE_KIB);
        };
        index.overview().unwrap();
        check_cache();
        index.conn().execute_batch(
            "INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
             VALUES ('/a','a','/','',-1,7,1,1,1,1,1)",
        ).unwrap();
        assert!(index.overview().is_err());
        check_cache();
        index
            .conn()
            .execute_batch("UPDATE files SET kind=0")
            .unwrap();
        assert_eq!(index.overview().unwrap().kinds[0].bytes, 7);
        check_cache();
    }

    fn db_status(conn: &Connection, op: i32) -> i32 {
        use rusqlite::ffi;
        let (mut used, mut high) = (0, 0);
        // SAFETY: The connection is borrowed for this call and both
        // outputs point to live integers.
        let rc = unsafe { ffi::sqlite3_db_status(conn.handle(), op, &mut used, &mut high, 0) };
        assert_eq!(rc, ffi::SQLITE_OK);
        used
    }

    fn cache_bytes(conn: &Connection) -> i32 {
        db_status(conn, rusqlite::ffi::SQLITE_DBSTATUS_CACHE_USED)
    }

    #[test]
    fn summary_scans_release_idle_pages_after_success_and_error() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("scan.db")).unwrap();
        index
            .conn()
            .execute_batch(
                "CREATE TABLE pages(data BLOB);
             WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<128)
             INSERT INTO pages SELECT zeroblob(2048) FROM ids",
            )
            .unwrap();
        let mut idle_slots = None;
        for fail in [true, true, false] {
            let mut during = 0;
            let result = index.memo("scan", |conn| {
                let count: i64 =
                    conn.query_row("SELECT count(data) FROM pages", [], |r| r.get(0))?;
                during = cache_bytes(conn);
                if fail {
                    bail!("failed scan");
                }
                Ok(count)
            });
            if fail {
                assert_eq!(result.unwrap_err().to_string(), "failed scan");
            } else {
                assert_eq!(result.unwrap(), 128);
            }
            let slot = index.summary_reader.lock().unwrap();
            let reader = slot.as_ref().unwrap();
            assert!(reader.conn.is_autocommit());
            assert!(cache_bytes(&reader.conn) < during);
            assert_eq!(reader.memo.contains_key("scan"), !fail);
            // Repeated rollbacks must release the statement's lookaside slots.
            let used = db_status(&reader.conn, rusqlite::ffi::SQLITE_DBSTATUS_LOOKASIDE_USED);
            assert_eq!(used, *idle_slots.get_or_insert(used));
        }
    }

    #[test]
    fn summaries_pin_the_revision_and_observe_commits_from_either_writer() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("summaries.db")).unwrap();
        assert!(index.summary_reader.lock().unwrap().is_none());
        let writer = index.writer().unwrap();
        let read = |conn: &Connection| -> Result<_> { Ok(get_meta_i64(conn, "probe")?) };
        let value = index
            .memo("probe", |conn| {
                let cache: i64 = conn.query_row("PRAGMA cache_size", [], |r| r.get(0))?;
                assert_eq!(cache, -SUMMARY_CACHE_KIB);
                assert!(conn.is_readonly(rusqlite::DatabaseName::Main)?);
                set_meta(&writer, "probe", 1)?;
                read(conn)
            })
            .unwrap();
        assert_eq!(value, None);
        assert_eq!(index.memo("probe", read).unwrap(), Some(1));
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
        set_meta(&writer, "probe", 2).unwrap();
        let cached = |_: &Connection| -> Result<Option<i64>> { panic!("unexpected cache miss") };
        assert_eq!(index.memo("probe", cached).unwrap(), Some(1));
        writer.execute_batch("ROLLBACK").unwrap();
        assert_eq!(index.memo("probe", cached).unwrap(), Some(1));
        set_meta(&index.conn(), "probe", 3).unwrap();
        assert_eq!(index.memo("probe", read).unwrap(), Some(3));
        index.reset().unwrap();
        assert_eq!(index.memo("probe", read).unwrap(), None);
    }

    #[test]
    fn snapshots_follow_commits_preferences_and_reset() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("status.db")).unwrap();
        let counts = || {
            let (s, vectors) = index.snapshot_status().unwrap();
            (s.generation, s.files, s.bytes, s.content_files, vectors)
        };
        assert_eq!(counts(), (0, 0, 0, 0, 0));
        let writer = index.writer().unwrap();
        set_meta(&writer, "scan_generation", 4).unwrap();
        assert!(!index.has_completed_scan().unwrap());
        writer.execute_batch(
            "BEGIN IMMEDIATE;
             INSERT INTO files(id,path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
             VALUES (1,'/a','a','/','txt',0,9,1,1,4,4,4),
                    (2,'/b','b','/','txt',0,7,1,1,4,4,4),
                    (3,'/c','c','/','txt',0,5,1,1,4,4,4);
             INSERT INTO content(id,mtime,size,body)
             VALUES (1,1,9,''),(2,1,7,char(0)),(3,1,5,printf('%-65536s','合同'));
             INSERT INTO vectors VALUES (1,1,9,1,x''),(2,1,7,1,x'01');
             INSERT INTO name_vectors VALUES (1,1,9,1,x'01'),(3,1,5,1,x'02');
             INSERT INTO meta VALUES ('generation','4'),('last_scan_at','17'),('last_scan_ms','42');"
        ).unwrap();
        assert_eq!(counts(), (0, 0, 0, 0, 0));
        writer.execute_batch("COMMIT").unwrap();
        assert!(index.has_completed_scan().unwrap());
        assert_eq!(counts(), (4, 3, 21, 2, 1));
        let (status, _) = index.snapshot_status().unwrap();
        assert_eq!(
            (status.last_scan_at, status.last_scan_ms),
            (Some(17), Some(42))
        );
        assert_eq!(index.status().unwrap().content_files, 2);
        index.set_content_search(false);
        assert_eq!(counts(), (4, 3, 21, 0, 2));
        index.set_content_search(true);
        assert_eq!(counts(), (4, 3, 21, 2, 1));
        writer
            .execute_batch("BEGIN; DELETE FROM files; ROLLBACK;")
            .unwrap();
        assert_eq!(counts(), (4, 3, 21, 2, 1));
        index
            .conn()
            .execute("DELETE FROM files WHERE id=2", [])
            .unwrap();
        assert_eq!(counts(), (4, 2, 14, 1, 0));
        index.reset().unwrap();
        assert_eq!(counts(), (0, 0, 0, 0, 0));
        assert!(!index.has_completed_scan().unwrap());
    }

    #[test]
    fn diagnostics_can_read_connection_private_databases() {
        for path in [":memory:", ""] {
            let index = Index::open(path).unwrap();
            set_meta(&index.conn(), "generation", 7).unwrap();
            assert_eq!(index.diagnostics().unwrap().generation, 7);
        }
    }

    #[test]
    fn diagnostics_share_status_and_leave_missing_vector_counts_retryable() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("diagnostics.db")).unwrap();
        index.conn().execute_batch(
            "INSERT INTO files(id,path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
             VALUES (1,'/a','a','/','txt',0,9,1,1,4,4,4);
             INSERT INTO content(id,mtime,size,body) VALUES (1,1,9,'sample');
             INSERT INTO vectors VALUES (1,1,9,1,x'01');",
        ).unwrap();
        let d = index.diagnostics().unwrap();
        assert_eq!((d.files, d.bytes, d.content_files), (1, 9, 1));
        let slot = index.snapshot_reader.lock().unwrap();
        let cached = slot.as_ref().unwrap().cached.as_ref().unwrap();
        assert_eq!(cached.vectors, None);
        drop(slot);
        let on_reader = |sql: &str| {
            let slot = index.snapshot_reader.lock().unwrap();
            slot.as_ref().unwrap().conn.execute_batch(sql).unwrap();
        };
        // Shadow the tables on this connection only. With an unchanged main
        // revision, only the missing vector count should need a query.
        on_reader("CREATE TEMP TABLE files(x); CREATE TEMP TABLE vectors(x);");
        assert_eq!(index.snapshot_status().unwrap().1, 0);
        on_reader("DROP TABLE temp.vectors;");
        assert_eq!(index.snapshot_status().unwrap().1, 1);
        assert_eq!(index.diagnostics().unwrap().bytes, 9);
        on_reader("CREATE TEMP TABLE vectors(x);");
        assert_eq!(index.snapshot_status().unwrap().1, 1);

        // Changing modes must bypass the old status. A failed read rolls
        // back and the next call can try the same revision again.
        index.set_content_search(false);
        assert!(index.diagnostics().is_err());
        on_reader("DROP TABLE temp.files; DROP TABLE temp.vectors;");
        assert_eq!(index.diagnostics().unwrap().content_files, 0);
        assert_eq!(index.snapshot_status().unwrap().1, 0);
        index.conn().execute("DELETE FROM files", []).unwrap();
        assert_eq!(index.diagnostics().unwrap().files, 0);
    }

    #[test]
    fn snapshot_page_reset_does_not_mask_an_intervening_commit() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("snapshot-version.db")).unwrap();
        let writer = index.writer().unwrap();
        set_meta(&writer, "generation", 1).unwrap();
        assert_eq!(index.diagnostics().unwrap().generation, 1);

        let mut slot = index.snapshot_reader.lock().unwrap();
        let reader = slot.as_mut().unwrap();
        let read_version = |conn: &Connection| -> i64 {
            conn.query_row("PRAGMA data_version", [], |r| r.get(0))
                .unwrap()
        };
        // An unchanged database must still hit after the diagnostic reset.
        assert_eq!(
            read_version(&reader.conn),
            reader.cached.as_ref().unwrap().version
        );
        // Interleave a WAL commit between the end of the read and the reset.
        // A fresh PRAGMA inside release_pages would consume this change.
        set_meta(&writer, "generation", 2).unwrap();
        let reset_version = reader.release_pages().unwrap();
        assert_ne!(read_version(&reader.conn), reset_version);
        drop(slot);
        assert_eq!(index.snapshot_status().unwrap().0.generation, 2);
    }

    #[test]
    fn snapshot_counts_with_small_pages_and_pages_larger_than_the_cache_target() {
        for page_size in [1_024, 2_048, 4_096, 32_768] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("pages.db");
            let db = Connection::open(&path).unwrap();
            db.pragma_update(None, "page_size", page_size).unwrap();
            // Persist the page size before Index::open enables WAL.
            db.execute_batch("VACUUM").unwrap();
            drop(db);

            let index = Index::open(&path).unwrap();
            index.set_content_search(true);
            let writer = index.writer().unwrap();
            let actual: i64 = writer
                .query_row("PRAGMA page_size", [], |r| r.get(0))
                .unwrap();
            assert_eq!(actual, page_size);
            writer.execute_batch(
                "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<512)
                 INSERT INTO files(id,path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
                 SELECT i, '/'||i, i, '/', 'txt', 0, i, 1, 1, 1, 1, 1 FROM ids;
                 INSERT INTO content(id,mtime,size,body)
                 SELECT id,mtime,size,printf('%-4096s','text') FROM files WHERE id%4=0;
                 INSERT INTO vectors(id,mtime,size,model,vec)
                 SELECT id,mtime,size,1,zeroblob(516) FROM files WHERE id%2=0",
            ).unwrap();
            let d = index.diagnostics().unwrap();
            assert_eq!((d.files, d.bytes, d.content_files), (512, 131_328, 128));
            let cache_kib: i64 = index
                .snapshot_reader
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .conn
                .query_row("PRAGMA cache_size", [], |r| r.get(0))
                .unwrap();
            assert_eq!(cache_kib, if page_size < 4096 { -64 } else { -16 });
            assert_eq!(index.snapshot_status().unwrap().1, 256);

            writer
                .execute_batch(
                    "BEGIN;
                 UPDATE content SET body='' WHERE id=512;
                 UPDATE vectors SET vec=x'' WHERE id=512;
                 COMMIT;",
                )
                .unwrap();
            let (status, vectors) = index.snapshot_status().unwrap();
            assert_eq!((status.content_files, vectors), (127, 255));
            assert_eq!(index.diagnostics().unwrap().content_files, 127);
        }
    }

    #[test]
    #[ignore = "run alone because SQLite memory counters are process-wide"]
    fn snapshot_sqlite_memory() {
        use rusqlite::ffi;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("snapshot.db");
        // Close the writer before measuring so its cache cannot be reclaimed
        // during the scan and counted as negative reader allocations.
        Index::open(&path).unwrap().conn().execute_batch(
            "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<10000)
             INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
             SELECT '/'||i, i, '/', 'txt', 0, i, 1, 1, 1, 1, 1 FROM ids;
             INSERT INTO content(id,mtime,size,body)
             SELECT id,mtime,size,printf('%-2048s','text') FROM files WHERE id%5=0;
             INSERT INTO vectors(id,mtime,size,model,vec)
             SELECT id,mtime,size,1,zeroblob(516) FROM files WHERE id%2=0",
        ).unwrap();
        for startup in [false, true] {
            let index = Index::open(&path).unwrap();
            index.set_content_search(true);
            for generation in [1, 2] {
                // Invalidate the counts without keeping a writer alive.
                set_meta(&Connection::open(&path).unwrap(), "generation", generation).unwrap();
                // SAFETY: these SQLite counters take no pointers. Reset the
                // high-water mark only in this isolated benchmark.
                let base = unsafe {
                    ffi::sqlite3_memory_highwater(1);
                    ffi::sqlite3_memory_used()
                };
                let counts = if startup {
                    let (s, vectors) = index.snapshot_status().unwrap();
                    assert_eq!(vectors, 5_000);
                    (s.files, s.bytes, s.content_files, s.generation)
                } else {
                    let d = index.diagnostics().unwrap();
                    (d.files, d.bytes, d.content_files, d.generation)
                };
                assert_eq!(counts, (10_000, 50_005_000, 2_000, generation));
                // SAFETY: only read the process counters.
                let retained = unsafe { ffi::sqlite3_memory_used() } - base;
                let peak = unsafe { ffi::sqlite3_memory_highwater(0) } - base;
                println!("startup={startup} generation={generation} sqlite_retained_bytes={retained} sqlite_peak_bytes={peak}");
            }
        }
    }

    #[test]
    fn snapshot_scans_release_idle_pages_after_success_and_error() {
        use rusqlite::ffi;
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("snapshot-memory.db")).unwrap();
        let writer = index.writer().unwrap();
        writer
            .execute_batch(
                "WITH RECURSIVE ids(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM ids WHERE i<511)
                 INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
                 SELECT printf('/%01024d-%d',i,i), printf('%d',i), '/', 'txt', 0, i+1, 1, 1, 1, 1, 1
                 FROM ids",
            )
            .unwrap();
        // Shared SQLite cache pools can recycle pages from idle connections.
        // Count actual page requests instead of assuming a fixed cache size.
        let search_reads = || {
            let conn = index.conn();
            (
                db_status(&conn, ffi::SQLITE_DBSTATUS_CACHE_HIT),
                db_status(&conn, ffi::SQLITE_DBSTATUS_CACHE_MISS),
            )
        };
        let before = search_reads();
        assert_eq!(index.diagnostics().unwrap().files, 512);
        assert_eq!(search_reads(), before);
        let idle_bytes = || {
            let slot = index.snapshot_reader.lock().unwrap();
            let reader = slot.as_ref().unwrap();
            assert!(reader.conn.is_autocommit());
            let kib: i64 = reader
                .conn
                .query_row("PRAGMA cache_size", [], |r| r.get(0))
                .unwrap();
            assert_eq!(kib, -SNAPSHOT_CACHE_KIB);
            cache_bytes(&reader.conn)
        };
        let diagnostic = idle_bytes();

        // Fail after the file count, then retry the same revision at startup.
        let on_reader = |sql: &str| {
            let slot = index.snapshot_reader.lock().unwrap();
            slot.as_ref().unwrap().conn.execute_batch(sql).unwrap();
        };
        set_meta(&writer, "generation", 2).unwrap();
        on_reader("CREATE TEMP TABLE content(x)");
        assert!(index.diagnostics().is_err());
        // TEMP can retain its own allocations. Repeated failures must
        // release their statement storage even with this smaller pool.
        let pool_used = || {
            let slot = index.snapshot_reader.lock().unwrap();
            db_status(
                &slot.as_ref().unwrap().conn,
                ffi::SQLITE_DBSTATUS_LOOKASIDE_USED,
            )
        };
        let after_error = pool_used();
        for _ in 0..3 {
            assert!(index.diagnostics().is_err());
            assert_eq!(pool_used(), after_error);
        }
        let rolled_back = idle_bytes();
        on_reader("DROP TABLE temp.content");
        let (status, vectors) = index.snapshot_status().unwrap();
        assert_eq!(status.generation, 2);
        assert_eq!(vectors, 0);
        let startup = idle_bytes();
        // Compare against the same cache target with no post-scan reset.
        let raw = open_read_only(index.path(), SNAPSHOT_CACHE_KIB).unwrap();
        let tx = raw.unchecked_transaction().unwrap();
        Index::read_status(&tx, true).unwrap();
        crate::semantic::vector_count(&tx, true).unwrap();
        tx.commit().unwrap();
        let raw_cache = cache_bytes(&raw);
        assert!(diagnostic < raw_cache);
        assert!(rolled_back < raw_cache);
        assert!(startup < raw_cache);
        let slot = index.snapshot_reader.lock().unwrap();
        assert!(slot.as_ref().unwrap().cached.is_some());
    }

    #[test]
    fn reopening_with_unchanged_ocr_needs_no_write_lock() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("locked.db");
        let index = Index::open(&path).unwrap();
        index.set_ocr_enabled(false).unwrap();
        let writer = index.writer().unwrap();
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
        let (reopened, recovery) = Index::open_or_recover(&path).unwrap();
        assert!(recovery.is_none());
        reopened.set_ocr_enabled(false).unwrap();
        assert!(!reopened.ocr_enabled());
        assert!(reopened.check_integrity().unwrap());
        assert_eq!(reopened.snapshot_status().unwrap().0.files, 0);
        writer.execute_batch("ROLLBACK").unwrap();
        reopened.set_ocr_enabled(true).unwrap();
        assert!(Index::open(&path).unwrap().ocr_enabled());
    }

    #[test]
    fn ocr_reapplication_uses_committed_preference_across_handles_and_reset() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("preferences.db");
        let index = Index::open(&path).unwrap();
        let other = Index::open(&path).unwrap();
        other.set_ocr_enabled(false).unwrap();
        index.set_ocr_enabled(true).unwrap();
        assert!(Index::open(&path).unwrap().ocr_enabled());
        other.set_ocr_enabled(false).unwrap();
        other.reset().unwrap();
        assert!(!Index::open(&path).unwrap().ocr_enabled());

        // Even a pending change on our own handle must not turn a no-op
        // into a write or block waiting for the interactive connection.
        let conn = other.conn();
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        set_meta(&conn, "ocr_enabled", 1).unwrap();
        other.set_ocr_enabled(false).unwrap();
        conn.execute_batch("ROLLBACK").unwrap();
        assert!(!other.ocr_enabled());
    }

    #[test]
    fn failed_ocr_change_restores_the_previous_preference() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rollback.db");
        let index = Index::open(&path).unwrap();
        index.set_ocr_enabled(false).unwrap();
        index
            .conn()
            .execute_batch(
                "CREATE TRIGGER reject_ocr AFTER UPDATE ON meta WHEN new.key='ocr_enabled'
                 BEGIN SELECT RAISE(ABORT, 'reject preference change'); END;",
            )
            .unwrap();
        assert!(index.set_ocr_enabled(true).is_err());
        assert!(!index.ocr_enabled());
        assert!(!Index::open(&path).unwrap().ocr_enabled());
    }

    #[test]
    fn closing_after_a_snapshot_checkpoints_the_last_write() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("closing.db");
        let wal = dir.path().join("closing.db-wal");
        {
            let index = Index::open(&path).unwrap();
            index.snapshot_status().unwrap();
            index.set_ocr_enabled(false).unwrap();
            index.overview().unwrap();
            assert!(wal.metadata().unwrap().len() > 0);
        }
        assert!(!wal.exists());
        assert!(!Index::open(&path).unwrap().ocr_enabled());
    }

    #[test]
    fn startup_probes_see_uncheckpointed_commits_without_consuming_the_wal() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("live.db");
        let wal = dir.path().join("live.db-wal");
        drop(Index::open(&path).unwrap());
        {
            let writer = Connection::open(&path).unwrap();
            writer
                .set_db_config(
                    rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
                    true,
                )
                .unwrap();
            set_meta(&writer, "generation", 7).unwrap();
        }
        let before = std::fs::read(&wal).unwrap();
        assert!(!before.is_empty());
        assert_eq!(open_startup_probe(&path).unwrap().1, SCHEMA_VERSION);
        assert!(matches!(
            check_startup(&path).unwrap(),
            StartupCheck::Valid(_)
        ));
        assert_eq!(std::fs::read(&wal).unwrap(), before);
        let (index, recovery) = Index::open_or_recover(&path).unwrap();
        assert!(recovery.is_none());
        assert_eq!(index.snapshot_status().unwrap().0.generation, 7);
    }

    #[test]
    fn semantic_page_cache_is_private_and_read_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("semantic.db");
        assert!(open_semantic_reader(&path).is_err());
        assert!(!path.exists());
        let index = Index::open(&path).unwrap();
        let bulk = open_bulk_reader(&path).unwrap();
        let semantic = open_semantic_reader(&path).unwrap();
        let cache = |conn: &Connection| {
            conn.query_row("PRAGMA cache_size", [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        assert_eq!(cache(&semantic), -SEMANTIC_PAGE_CACHE_KIB);
        assert_eq!(cache(&bulk), -BULK_READ_CACHE_KIB);
        assert_eq!(cache(&index.conn()), -READER_CACHE_KIB);
        assert!(semantic.execute("DELETE FROM meta", []).is_err());
    }

    #[test]
    fn bulk_reads_are_bounded_read_only_and_do_not_create_a_missing_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bulk.db");
        assert!(open_bulk_reader(&path).is_err());
        assert!(!path.exists());
        let index = Index::open(&path).unwrap();
        let reader = open_bulk_reader(index.path()).unwrap();
        let kib: i64 = reader
            .query_row("PRAGMA cache_size", [], |r| r.get(0))
            .unwrap();
        assert_eq!(kib, -BULK_READ_CACHE_KIB);
        // SQLite can retain slots after the first error. Repeating the
        // same failure and scan must not keep growing the pool usage.
        let scan_after_error = || {
            assert!(reader.execute("DELETE FROM meta", []).is_err());
            assert!(check_integrity_conn(&reader).unwrap());
            db_status(&reader, rusqlite::ffi::SQLITE_DBSTATUS_LOOKASIDE_USED)
        };
        let idle = scan_after_error();
        for _ in 0..3 {
            assert_eq!(scan_after_error(), idle);
        }
        assert!(index.check_integrity().unwrap());
    }
}

#[cfg(test)]
mod cjk_tests {
    use super::*;

    fn pdf(name: &str) -> NewFile {
        NewFile {
            path: format!("/docs/{name}"),
            name: name.into(),
            name_py: crate::name_key(name),
            parent: "/docs".into(),
            ext: "pdf".into(),
            kind: Kind::Pdf,
            size: 1,
            mtime: 1,
            ctime: 1,
            cloud: false,
        }
    }

    fn matches(conn: &Connection, table: &str, term: &str) -> i64 {
        let sql = format!("SELECT count(*) FROM {table} WHERE {table} MATCH ?1");
        conn.query_row(&sql, [term], |r| r.get(0)).unwrap()
    }

    fn bulk_files() -> [NewFile; BULK_INSERT_MIN] {
        [
            pdf("合同 invoice.pdf"),
            pdf("报表 report.pdf"),
            pdf("报表 report.pdf"),
            pdf("other.pdf"),
        ]
    }

    // Keep tests of deferred indexing on that path even for small fixtures.
    fn deferred_batch(files: impl IntoIterator<Item = NewFile>) -> Vec<NewFile> {
        let mut rows: Vec<_> = files.into_iter().collect();
        rows.extend((rows.len()..DEFER_INDEXES_MIN).map(|i| pdf(&format!("extra-{i}.pdf"))));
        rows
    }

    #[test]
    fn small_inserts_keep_the_schema_and_indexes_intact() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("small.db")).unwrap();
        let schema_version = || {
            index
                .conn()
                .query_row("PRAGMA schema_version", [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        let before = schema_version();
        let files = bulk_files();
        for n in 0..files.len() {
            index.insert_files(&files[..n]).unwrap();
            assert_eq!(schema_version(), before, "batch of {n}");
        }
        let conn = index.conn();
        assert!(cjk_ready(&conn).unwrap());
        assert_eq!(matches(&conn, "files_fts", "invoice"), 1);
        assert_eq!(matches(&conn, "files_cjk", "报表"), 1);
    }

    #[test]
    fn ascii_bulk_inserts_skip_the_empty_short_index() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("ascii.db")).unwrap();
        let files = deferred_batch([
            pdf("invoice.pdf"),
            pdf("report.pdf"),
            pdf("draft.pdf"),
            pdf("notes.pdf"),
        ]);

        index.insert_files(&files).unwrap();

        assert_eq!(index.file_count().unwrap(), files.len() as i64);
        let conn = index.conn();
        assert_eq!(
            conn.query_row("SELECT count(*) FROM files_cjk", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(matches(&conn, "files_fts", "invoice"), 1);
    }

    #[test]
    fn mixed_bulk_short_tokens_follow_the_inserted_ids_and_fields() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("mixed.db")).unwrap();
        let mut conn = index.writer().unwrap();
        let tx = conn.transaction().unwrap();
        // Leave an older row queued for the ordinary flush at batch end.
        let old = pdf("旧稿.pdf");
        old.upsert(&mut tx.prepare_cached(UPSERT).unwrap(), 1, None)
            .unwrap();
        assert!(!cjk_ready(&tx).unwrap());

        let mut folder = pdf("report.pdf");
        folder.parent = "/docs/資料".into();
        folder.path = format!("{}/{}", folder.parent, folder.name);
        let mut conflict = pdf("忽略.pdf");
        conflict.path.clone_from(&folder.path);
        conflict.size += 1;
        let files = deferred_batch([
            pdf("ascii.pdf"),
            folder,
            conflict,
            pdf("合同.pdf"),
            pdf("café.pdf"),
        ]);
        let mut batch = FileBatch::new(&tx, Some(files.len())).unwrap();
        for file in &files {
            batch.upsert(file, 2, None).unwrap();
        }
        assert!(batch.deferred_indexes);
        batch.finish().unwrap();
        tx.commit().unwrap();

        assert!(cjk_ready(&conn).unwrap());
        for (term, file) in [
            ("name : 旧稿", &old),
            ("parent : 資料", &files[1]),
            ("name : 合同", &files[3]),
        ] {
            assert_eq!(matches(&conn, "files_cjk", term), 1);
            let path: String = conn
                .query_row(
                    "SELECT path FROM files JOIN files_cjk ON files_cjk.rowid = files.id
                     WHERE files_cjk MATCH ?1",
                    [term],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(path, file.path);
        }
        assert_eq!(matches(&conn, "files_cjk", "忽略"), 0);
        assert_eq!(matches(&conn, "files_fts", "report"), 1);
        assert_eq!(
            conn.query_row("SELECT count(*) FROM files_cjk", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            3
        );
    }

    fn ordinary_insert(conn: &Connection) {
        pdf("发票 receipt.pdf")
            .upsert(&mut conn.prepare_cached(UPSERT).unwrap(), 3, None)
            .unwrap();
        assert_eq!(matches(conn, "files_fts", "receipt"), 1);
        assert!(!cjk_ready(conn).unwrap());
        flush_cjk(conn).unwrap();
        assert!(cjk_ready(conn).unwrap());
        assert_eq!(matches(conn, "files_cjk", "发票"), 1);
    }

    #[test]
    fn bulk_insert_restores_inserts_and_preserves_updates() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("bulk.db")).unwrap();
        let mut files = deferred_batch(bulk_files());
        index.insert_files(&files).unwrap();
        assert_eq!(index.file_count().unwrap(), files.len() as i64 - 1);
        files[0].size = 2;
        files[2] = pdf("会议 draft.pdf");
        index.insert_files(&files).unwrap();
        assert_eq!(index.file_count().unwrap(), files.len() as i64);
        let writer = index.writer().unwrap();
        assert!(cjk_ready(&writer).unwrap());
        let size: i64 = writer
            .query_row(
                "SELECT size FROM files WHERE path = ?1",
                [&files[0].path],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(size, 2);
        assert_eq!(matches(&writer, "files_fts", "invoice"), 1);
        assert_eq!(matches(&writer, "files_cjk", "合同"), 1);
        assert_eq!(matches(&writer, "files_fts", "report"), 1);
        assert_eq!(matches(&writer, "files_cjk", "报表"), 1);
        assert_eq!(matches(&writer, "files_fts", "draft"), 1);
        assert_eq!(matches(&writer, "files_cjk", "会议"), 1);
        ordinary_insert(&writer);

        writer
            .execute(
                "UPDATE files SET name = '预算 updated.pdf', name_py = '', parent = '/new'
                 WHERE path = '/docs/合同 invoice.pdf'",
                [],
            )
            .unwrap();
        flush_cjk(&writer).unwrap();
        assert_eq!(matches(&writer, "files_fts", "updated"), 1);
        assert_eq!(matches(&writer, "files_cjk", "预算"), 1);
        assert_eq!(matches(&writer, "files_fts", "invoice"), 0);
        assert_eq!(matches(&writer, "files_cjk", "合同"), 0);
    }

    #[test]
    fn short_batches_and_late_inserts_keep_triggers_below_the_defer_threshold() {
        for tail in 1..=DEFER_INDEXES_MIN {
            let dir = tempfile::tempdir().unwrap();
            let index = Index::open(dir.path().join("tail.db")).unwrap();
            let mut files = bulk_files();
            files[2] = pdf("草案 draft.pdf");
            let conn = index.writer().unwrap();
            let schema = || {
                conn.query_row("PRAGMA schema_version", [], |r| r.get::<_, i64>(0))
                    .unwrap()
            };
            let initial = schema();
            let added: Vec<_> = (0..tail)
                .map(|i| pdf(&format!("新增 fresh-{i}.pdf")))
                .collect();
            index.insert_files(&added).unwrap();
            assert_eq!(schema() == initial, tail < DEFER_INDEXES_MIN);
            assert!(cjk_ready(&conn).unwrap());
            assert_eq!(matches(&conn, "files_fts", "fresh"), tail as i64);
            assert_eq!(matches(&conn, "files_cjk", "新增"), tail as i64);

            index.insert_files(&files).unwrap();
            let before = schema();
            files[0].size += 1;
            let mut rows = files.to_vec();
            rows.extend((0..tail).map(|i| pdf(&format!("补充 later-{i}.pdf"))));
            index.insert_files(&rows).unwrap();
            assert_eq!(schema() == before, tail < DEFER_INDEXES_MIN);
            assert!(cjk_ready(&conn).unwrap());
            assert_eq!(matches(&conn, "files_fts", "later"), tail as i64);
            assert_eq!(matches(&conn, "files_cjk", "补充"), tail as i64);
            assert_eq!(matches(&conn, "files_fts", "invoice"), 1);
        }
    }

    #[test]
    fn tiny_rescan_uses_seen_until_the_first_miss() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("tiny.db")).unwrap();
        let mut file = pdf("合同 invoice.pdf");
        index.insert_files(std::slice::from_ref(&file)).unwrap();
        let mut conn = index.writer().unwrap();
        conn.execute("UPDATE files SET hash = 'kept'", []).unwrap();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        let mut batch = FileBatch::new(&tx, Some(3)).unwrap();
        file.ctime += 1;
        assert_eq!(batch.upsert(&file, 2, None).unwrap(), 1);
        assert!(batch.insert.is_none());
        assert!(batch.seen.stmt.is_some());
        let count = |sql| tx.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(
            count(
                "SELECT count(*) FROM files WHERE ctime=2 AND seen_gen=2
                   AND first_gen=1 AND changed_gen=1 AND hash='kept'"
            ),
            1
        );

        // The same path with a new stamp must invalidate the cached hash.
        assert_eq!(batch.upsert(&file, 2, Some(&[1])).unwrap(), 1);
        assert!(batch.insert.is_some());
        assert_eq!(
            count(
                "SELECT count(*) FROM files WHERE changed_gen=2 AND hash IS NULL
                   AND first_gen=1 AND stamp=x'01'"
            ),
            1
        );
        let added = pdf("补充 draft.pdf");
        assert_eq!(batch.upsert(&added, 2, None).unwrap(), 1);
        batch.finish().unwrap();
        assert_eq!(matches(&tx, "files_fts", "draft"), 1);
        assert_eq!(matches(&tx, "files_cjk", "补充"), 1);
        tx.rollback().unwrap();
        assert_eq!(matches(&conn, "files_fts", "draft"), 0);
        assert_eq!(matches(&conn, "files_cjk", "补充"), 0);
        let hash: String = conn
            .query_row("SELECT hash FROM files", [], |r| r.get(0))
            .unwrap();
        assert_eq!(hash, "kept");
    }

    #[test]
    fn first_new_path_after_unchanged_rows_skips_version_statements() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("append.db")).unwrap();
        let files = bulk_files();
        index.insert_files(&files[..2]).unwrap();
        let mut conn = index.writer().unwrap();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        let mut batch = FileBatch::new(&tx, Some(4)).unwrap();
        for file in &files[..2] {
            assert_eq!(batch.upsert(file, 2, None).unwrap(), 1);
        }
        assert!(batch.insert.is_none());
        let mut added = pdf("新稿 draft.pdf");
        assert_eq!(batch.upsert(&added, 2, Some(&[1])).unwrap(), 1);
        assert!(batch.insert.is_some());
        assert!(batch.revision.stmt.is_none());
        assert!(batch.resized.stmt.is_none());
        assert!(batch.retimed.stmt.is_none());
        assert!(batch.refresh.stmt.is_none());
        assert!(batch.reclassified.stmt.is_none());

        // The same path can appear again before the batch ends.
        added.name = "忽略.pdf".into();
        assert_eq!(batch.upsert(&added, 2, Some(&[2])).unwrap(), 1);
        assert!(batch.revision.stmt.is_some());
        batch.finish().unwrap();
        tx.commit().unwrap();
        assert_eq!(matches(&conn, "files_fts", "draft"), 1);
        assert_eq!(matches(&conn, "files_cjk", "新稿"), 1);
        assert_eq!(matches(&conn, "files_cjk", "忽略"), 0);
        assert!(conn
            .prepare("SELECT 1 FROM files WHERE path=?1 AND stamp=x'02' AND first_gen=2")
            .unwrap()
            .exists([&added.path])
            .unwrap());
    }

    #[test]
    fn bulk_rescan_marks_only_identical_rows_without_changing_the_schema() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("rescan.db")).unwrap();
        let mut files = bulk_files();
        files[2] = pdf("草案 draft.pdf");
        index.insert_files(&files).unwrap();
        let conn = index.writer().unwrap();
        let scalar = |sql| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        let schema = scalar("PRAGMA schema_version");
        conn.execute("UPDATE files SET hash = 'cached'", [])
            .unwrap();
        index.insert_files(&files).unwrap();
        assert_eq!(scalar("PRAGMA schema_version"), schema);
        assert_eq!(
            scalar(
                "SELECT count(*) FROM files WHERE first_gen=1 AND changed_gen=1
                 AND seen_gen=2 AND hash='cached'"
            ),
            4
        );

        // A stale stamp alone invalidates cached data. Kind and creation
        // time must be refreshed too, but do not constitute a new version.
        conn.execute("UPDATE files SET stamp=x'01' WHERE id=1", [])
            .unwrap();
        conn.execute("UPDATE files SET hash='cached' WHERE id=1", [])
            .unwrap();
        files[1].kind = Kind::Document;
        files[2].ctime += 1;
        files[3].cloud = true;
        index.insert_files(&files).unwrap();
        assert_eq!(scalar("PRAGMA schema_version"), schema);
        assert_eq!(scalar("SELECT count(*) FROM files WHERE seen_gen=3"), 4);
        assert_eq!(
            scalar("SELECT count(*) FROM files WHERE changed_gen=3 AND hash IS NULL"),
            2
        );
        assert_eq!(scalar("SELECT stamp IS NULL FROM files WHERE id=1"), 1);
        assert_eq!(
            scalar("SELECT kind FROM files WHERE id=2"),
            Kind::Document.as_i64()
        );
        assert_eq!(scalar("SELECT ctime FROM files WHERE id=3"), files[2].ctime);
        assert_eq!(scalar("SELECT cloud FROM files WHERE id=4"), 1);
        assert_eq!(scalar("SELECT count(*) FROM files WHERE hash='cached'"), 2);
    }

    #[test]
    fn creation_time_refresh_leaves_indexed_and_version_columns_alone() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("ctime.db")).unwrap();
        let mut files = bulk_files();
        index.insert_files(&files).unwrap();
        let conn = index.writer().unwrap();
        conn.execute_batch(
            "CREATE TRIGGER unexpected_refresh BEFORE UPDATE OF size, mtime, kind, cloud, stamp
             ON files BEGIN SELECT raise(ABORT, 'unexpected refresh'); END;",
        )
        .unwrap();
        for file in &mut files {
            file.ctime += 1;
        }
        index.insert_files(&files).unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT count(*) FROM files WHERE seen_gen=2 AND ctime=2 AND changed_gen=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 3);
    }

    #[test]
    fn single_key_changes_after_an_append_preserve_other_indexes_and_caches() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("partial.db")).unwrap();
        let mut files = [
            pdf("size.pdf"),
            pdf("time.pdf"),
            pdf("kind.pdf"),
            pdf("same.pdf"),
        ];
        index.insert_files(&files).unwrap();
        let mut conn = index.writer().unwrap();
        conn.execute_batch(
            "UPDATE files SET stamp=x'01';
             UPDATE files SET hash='cached';
             INSERT INTO content(id,mtime,size) SELECT id,mtime,size FROM files;
             INSERT INTO vectors SELECT id,mtime,size,1,x'01' FROM files;
             INSERT INTO name_vectors SELECT id,mtime,size,1,x'01' FROM files;
             CREATE TRIGGER protect_time BEFORE UPDATE OF mtime, kind ON files WHEN old.id=1
             BEGIN SELECT raise(ABORT, 'rewrote time indexes'); END;
             CREATE TRIGGER protect_size BEFORE UPDATE OF size, kind ON files WHEN old.id=2
             BEGIN SELECT raise(ABORT, 'rewrote size index'); END;
             CREATE TRIGGER protect_version BEFORE UPDATE OF size,mtime,cloud,stamp ON files WHEN old.id=3
             BEGIN SELECT raise(ABORT, 'rewrote version on a kind change'); END;",
        )
        .unwrap();
        files[0].size = 7;
        files[0].cloud = true;
        files[1].mtime = 8;
        files[1].ctime = 9;
        files[2].kind = Kind::Document;
        files[3].ctime = 10;
        for commit in [false, true] {
            let tx = conn
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .unwrap();
            let mut batch = FileBatch::new(&tx, Some(files.len() + 1)).unwrap();
            let new = pdf("新增 fresh.pdf");
            assert_eq!(batch.upsert(&new, 2, None).unwrap(), 1);
            for (i, file) in files.iter().enumerate() {
                let stamp: Option<&[u8]> = match i {
                    0 => None,
                    1 => Some(&[2]),
                    _ => Some(&[1]),
                };
                assert_eq!(batch.upsert(file, 2, stamp).unwrap(), 1);
            }
            batch.finish().unwrap();
            if commit {
                tx.commit().unwrap();
            } else {
                tx.rollback().unwrap();
            }
            let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
            let kept = if commit { 2 } else { 4 };
            assert_eq!(
                count("SELECT count(*) FROM files WHERE hash='cached' AND changed_gen=1"),
                kept
            );
            for table in ["content", "vectors", "name_vectors"] {
                assert_eq!(count(&format!("SELECT count(*) FROM {table}")), kept);
                assert_eq!(
                    count(&format!("SELECT count(*) FROM {table} WHERE id IN (3,4)")),
                    2
                );
            }
            assert_eq!(matches(&conn, "files_fts", "fresh"), i64::from(commit));
            assert_eq!(matches(&conn, "files_cjk", "新增"), i64::from(commit));
        }
        let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(count("SELECT count(*) FROM files WHERE seen_gen=2"), 5);
        assert_eq!(
            count(
                "SELECT count(*) FROM files WHERE first_gen=1 AND changed_gen=2
                 AND hash IS NULL AND ((id=1 AND size=7 AND mtime=1 AND cloud=1 AND stamp IS NULL)
                 OR (id=2 AND size=1 AND mtime=8 AND ctime=9 AND stamp=x'02'))"
            ),
            2
        );
        assert_eq!(
            count("SELECT kind FROM files WHERE id=3"),
            Kind::Document.as_i64()
        );
        assert_eq!(count("SELECT ctime FROM files WHERE id=4"), 10);
    }

    #[test]
    fn rescan_probe_backs_off_and_resumes_on_a_hit() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE sample(n); INSERT INTO sample VALUES(0);")
            .unwrap();
        let mut probe = RescanProbe::new("UPDATE sample SET n=n+1 WHERE ?1");
        for _ in 0..PROBE_MISS_LIMIT {
            assert!(!probe.update(&conn, params![false]).unwrap());
        }
        for (interval, hit) in [(64, false), (128, false), (256, false), (256, true)] {
            assert!(!probe.try_now(&conn, params![false]).unwrap());
            for _ in 1..interval {
                assert!(!probe.update(&conn, params![true]).unwrap());
            }
            assert_eq!(probe.update(&conn, params![hit]).unwrap(), hit);
        }
        assert!(probe.update(&conn, params![true]).unwrap());
        assert!(!probe.update(&conn, params![false]).unwrap());
        assert!(probe.update(&conn, params![true]).unwrap());
    }

    #[test]
    fn unchanged_rows_after_a_run_of_changes_keep_their_secondary_keys() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("clusters.db")).unwrap();
        let mut files: Vec<_> = (0..PROBE_MISS_LIMIT + 3)
            .map(|i| pdf(&format!("合同 report-{i}.pdf")))
            .collect();
        index.insert_files(&files).unwrap();
        let mut conn = index.writer().unwrap();
        conn.execute_batch(
            "UPDATE files SET stamp=x'01';
             UPDATE files SET hash='cached';
             INSERT INTO content(id,mtime,size) SELECT id,mtime,size FROM files;
             INSERT INTO vectors SELECT id,mtime,size,1,x'01' FROM files;
             INSERT INTO name_vectors SELECT id,mtime,size,1,x'01' FROM files;
             CREATE TRIGGER protect_unchanged BEFORE UPDATE OF size,mtime,kind,stamp,cloud ON files
             WHEN old.size=new.size AND old.mtime=new.mtime AND old.kind=new.kind
              AND old.stamp IS new.stamp AND old.cloud=new.cloud
             BEGIN SELECT raise(ABORT, 'rewrote unchanged keys during backoff'); END;",
        )
        .unwrap();
        for file in &mut files[..PROBE_MISS_LIMIT] {
            file.size += 1;
            file.mtime += 1;
        }
        // A type change during backoff still needs a write but keeps its version.
        files[PROBE_MISS_LIMIT].kind = Kind::Document;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        let mut batch = FileBatch::new(&tx, Some(files.len())).unwrap();
        for file in &mut files {
            file.ctime += 1;
            assert_eq!(batch.upsert(file, 2, Some(&[1])).unwrap(), 1);
        }
        assert_eq!(batch.seen.misses, 0);
        assert_eq!(batch.seen.skip, 0);
        batch.finish().unwrap();
        tx.commit().unwrap();
        let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(
            count("SELECT count(*) FROM files WHERE seen_gen=2 AND ctime=2"),
            files.len() as i64
        );
        assert_eq!(
            count("SELECT count(*) FROM files WHERE hash='cached' AND changed_gen=1"),
            3
        );
        assert_eq!(
            count("SELECT count(*) FROM files WHERE hash IS NULL AND changed_gen=2"),
            PROBE_MISS_LIMIT as i64
        );
        assert_eq!(count("SELECT count(DISTINCT kind) FROM files"), 2);
        for table in ["content", "vectors", "name_vectors"] {
            assert_eq!(count(&format!("SELECT count(*) FROM {table}")), 3);
        }
        for (table, term) in [("files_fts", "report"), ("files_cjk", "合同")] {
            assert_eq!(matches(&conn, table, term), files.len() as i64);
        }
    }

    #[test]
    fn stamped_replacements_skip_secondary_keys_and_roll_back_with_their_caches() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("stamps.db")).unwrap();
        let mut files: Vec<_> = (0..PROBE_MISS_LIMIT + 2)
            .map(|i| pdf(&format!("report-{i}.pdf")))
            .collect();
        index.insert_files(&files).unwrap();
        let mut conn = index.writer().unwrap();
        conn.execute_batch(
            "UPDATE files SET stamp=x'01' WHERE id<>1;
             UPDATE files SET hash='cached';
             INSERT INTO content(id,mtime,size) SELECT id,mtime,size FROM files;
             INSERT INTO vectors SELECT id,mtime,size,1,x'01' FROM files;
             INSERT INTO name_vectors SELECT id,mtime,size,1,x'01' FROM files;
             CREATE TRIGGER check_keys BEFORE UPDATE OF size, mtime, kind ON files
             WHEN old.size=new.size AND old.mtime=new.mtime AND old.kind=new.kind
              AND (old.stamp IS NOT new.stamp OR old.cloud<>new.cloud)
             BEGIN SELECT raise(ABORT, 'rewrote matching keys'); END;",
        )
        .unwrap();
        // Include a legacy NULL stamp, a cloud-only change and one full
        // refresh. The last file keeps its version after the seen miss limit.
        files[1].cloud = true;
        files[2].size += 1;
        files.last_mut().unwrap().ctime += 1;
        let n = files.len() as i64;
        for commit in [false, true] {
            let tx = conn
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .unwrap();
            let mut batch = FileBatch::new(&tx, Some(files.len())).unwrap();
            for (i, file) in files.iter().enumerate() {
                let stamp = if i == 1 || i + 1 == files.len() { 1 } else { 2 };
                assert_eq!(batch.upsert(file, 2, Some(&[stamp])).unwrap(), 1);
            }
            batch.finish().unwrap();
            if commit {
                tx.commit().unwrap();
            } else {
                tx.rollback().unwrap();
            }
            let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
            let kept = if commit { 1 } else { n };
            assert_eq!(
                count("SELECT count(*) FROM files WHERE changed_gen=1 AND hash='cached'"),
                kept
            );
            assert_eq!(
                count("SELECT count(*) FROM files WHERE changed_gen=2 AND hash IS NULL"),
                n - kept
            );
            for table in ["content", "vectors", "name_vectors"] {
                assert_eq!(count(&format!("SELECT count(*) FROM {table}")), kept);
            }
        }
        let kept: i64 = conn.query_row(
            "SELECT id FROM files WHERE hash='cached' AND ctime=2 AND stamp=x'01' AND seen_gen=2",
            [], |r| r.get(0)
        ).unwrap();
        assert_eq!(kept, n);
    }

    #[test]
    fn changed_rows_then_append_keep_version_caches_and_search_consistent() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("refresh.db")).unwrap();
        let mut files: Vec<_> = (0..PROBE_MISS_LIMIT)
            .map(|i| pdf(&format!("报表 report-{i}.pdf")))
            .collect();
        index.insert_files(&files).unwrap();
        let mut conn = index.writer().unwrap();
        conn.execute_batch(
            "UPDATE files SET stamp=x'01';
             UPDATE files SET hash='cached';
             INSERT INTO content(id,mtime,size) SELECT id,mtime,size FROM files;
             INSERT INTO vectors SELECT id,mtime,size,1,x'01' FROM files;
             INSERT INTO name_vectors SELECT id,mtime,size,1,x'01' FROM files;",
        )
        .unwrap();
        // All of the original rows miss the lightweight update. A kind
        // change alone keeps the version, a different stamp invalidates it.
        files[0].kind = Kind::Document;
        files.push(pdf("报价 quote.pdf"));
        files.push(files[0].clone());
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        let mut batch = FileBatch::new(&tx, Some(files.len())).unwrap();
        for file in &files {
            let stamp = if file.kind == Kind::Document { 1 } else { 2 };
            assert_eq!(batch.upsert(file, 2, Some(&[stamp])).unwrap(), 1);
        }
        batch.finish().unwrap();
        tx.commit().unwrap();
        let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(
            count("SELECT count(*) FROM files WHERE seen_gen=2"),
            PROBE_MISS_LIMIT as i64 + 1
        );
        assert_eq!(
            count(
                "SELECT count(*) FROM files WHERE changed_gen=2 AND stamp=x'02' AND hash IS NULL"
            ),
            PROBE_MISS_LIMIT as i64
        );
        assert_eq!(
            count("SELECT count(*) FROM files WHERE id=1 AND hash='cached' AND changed_gen=1"),
            1
        );
        for table in ["content", "vectors", "name_vectors"] {
            assert_eq!(count(&format!("SELECT count(*) FROM {table}")), 1);
            assert_eq!(count(&format!("SELECT id FROM {table}")), 1);
        }
        assert_eq!(matches(&conn, "files_fts", "quote"), 1);
        assert_eq!(matches(&conn, "files_cjk", "报价"), 1);
    }

    #[test]
    fn failed_commit_rolls_back_both_fts_indexes() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("fts.db")).unwrap();
        let conn = index.writer().unwrap();
        // Abort after both FTS writes and before commit.
        conn.execute_batch(
            "CREATE TRIGGER abort_generation BEFORE INSERT ON meta WHEN new.key='generation'
             BEGIN SELECT raise(ABORT, 'interrupted'); END;",
        )
        .unwrap();
        let files = deferred_batch(bulk_files());
        assert!(index.insert_files(&files).is_err());
        assert_eq!(index.file_count().unwrap(), 0);
        assert!(!conn
            .prepare("SELECT 1 FROM files_fts_config WHERE k IN ('hashsize','automerge')")
            .unwrap()
            .exists([])
            .unwrap());
        assert_eq!(matches(&conn, "files_fts", "invoice"), 0);
        assert_eq!(matches(&conn, "files_cjk", "合同"), 0);
        conn.execute_batch("DROP TRIGGER abort_generation").unwrap();
        index.insert_files(&files).unwrap();
        assert_eq!(matches(&conn, "files_fts", "invoice"), 1);
        assert_eq!(matches(&conn, "files_cjk", "合同"), 1);
    }

    #[test]
    fn trigram_settings_follow_bulk_appends_and_respect_existing_tuning() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("merge.db")).unwrap();
        let conn = index.writer().unwrap();
        let setting = |key: &str| {
            conn.query_row("SELECT v FROM files_fts_config WHERE k=?1", [key], |r| {
                r.get::<_, i64>(0)
            })
            .optional()
            .unwrap()
        };
        let mut files = bulk_files();
        for file in &files {
            index.insert_files(std::slice::from_ref(file)).unwrap();
        }
        files[0].size += 1;
        index.insert_files(&files).unwrap();
        assert_eq!(setting("automerge"), None);
        files[2] = pdf("草案 draft.pdf");
        index.insert_files(&files).unwrap();
        assert_eq!(setting("hashsize"), Some(2 * 1024 * 1024));
        assert_eq!(setting("automerge"), Some(8));
        conn.execute(
            "INSERT INTO files_fts(files_fts,rank) VALUES('automerge',6)",
            [],
        )
        .unwrap();
        files[2] = pdf("报价 quote.pdf");
        index.insert_files(&files).unwrap();
        assert_eq!(setting("automerge"), Some(6));
        assert_eq!(matches(&conn, "files_fts", "quote"), 1);
        assert_eq!(matches(&conn, "files_cjk", "报价"), 1);
    }

    #[test]
    fn duplicate_in_first_bulk_batch_keeps_last_metadata_and_one_search_entry() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("duplicates.db")).unwrap();
        let mut files = bulk_files();
        // The third entry repeats the second path. Changing both indexed
        // fields requires the general update after the insert conflict.
        files[2].size = 23;
        files[2].mtime = 42;
        files[2].ctime = 7;
        files[2].kind = Kind::Document;
        files[2].cloud = true;
        index.insert_files(&files).unwrap();
        let conn = index.writer().unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT count(*) FROM files WHERE path=?1 AND kind=?2
                 AND size=23 AND mtime=42 AND ctime=7 AND cloud=1
                 AND first_gen=1 AND seen_gen=1 AND changed_gen=1",
                params![files[2].path, Kind::Document.as_i64()],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(index.file_count().unwrap(), 3);
        assert_eq!(matches(&conn, "files_fts", "report"), 1);
        assert_eq!(matches(&conn, "files_cjk", "报表"), 1);
        assert!(cjk_ready(&conn).unwrap());
    }

    #[test]
    fn append_runs_keep_narrow_updates_ready_and_roll_back_conflicts() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("runs.db")).unwrap();
        let old = [pdf("合同 invoice.pdf"), pdf("报表 report.pdf")];
        index.insert_files(&old).unwrap();
        let mut conn = index.writer().unwrap();
        conn.execute_batch(
            "UPDATE files SET hash='cached';
             INSERT INTO content(id,mtime,size) SELECT id,mtime,size FROM files;
             INSERT INTO vectors SELECT id,mtime,size,1,x'01' FROM files;
             INSERT INTO name_vectors SELECT id,mtime,size,1,x'01' FROM files;
             CREATE TRIGGER protect_seen BEFORE UPDATE OF size,mtime,kind ON files WHEN old.id=1
             BEGIN SELECT raise(ABORT, 'rewrote unchanged keys'); END;",
        )
        .unwrap();
        let mut rows = Vec::new();
        for (i, file) in old.iter().enumerate() {
            for j in 0..PROBE_MISS_LIMIT {
                rows.push(pdf(&format!("新增 fresh-{i}-{j}.pdf")));
            }
            rows.push(file.clone());
        }
        let changed = rows.last_mut().unwrap();
        changed.size += 1;
        changed.mtime += 1;
        changed.cloud = true;
        for commit in [false, true] {
            let tx = conn
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .unwrap();
            let mut batch = FileBatch::new(&tx, Some(rows.len())).unwrap();
            for file in &rows {
                let stamp = file.cloud.then_some(&[7u8][..]);
                assert_eq!(batch.upsert(file, 2, stamp).unwrap(), 1);
            }
            batch.finish().unwrap();
            if commit {
                tx.commit().unwrap();
            } else {
                tx.rollback().unwrap();
            }
            let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
            let cached = if commit { 1 } else { 2 };
            assert_eq!(
                count("SELECT count(*) FROM files WHERE hash='cached' AND changed_gen=1"),
                cached
            );
            for table in ["content", "vectors", "name_vectors"] {
                assert_eq!(count(&format!("SELECT count(*) FROM {table}")), cached);
                assert_eq!(
                    count(&format!("SELECT count(*) FROM {table} WHERE id=1")),
                    1
                );
            }
            assert_eq!(
                count(
                    "SELECT count(*) FROM files WHERE id=2 AND first_gen=1 AND seen_gen=2
                       AND changed_gen=2 AND stamp=x'07' AND cloud=1 AND hash IS NULL"
                ),
                i64::from(commit)
            );
            let added = if commit {
                2 * PROBE_MISS_LIMIT as i64
            } else {
                0
            };
            assert_eq!(count("SELECT count(*) FROM files WHERE first_gen=2"), added);
            assert_eq!(
                count("SELECT count(*) FROM files WHERE seen_gen=2"),
                if commit { added + 2 } else { 0 }
            );
            assert_eq!(matches(&conn, "files_fts", "fresh"), added);
            assert_eq!(matches(&conn, "files_cjk", "新增"), added);
            assert!(cjk_ready(&conn).unwrap());
        }
    }

    #[test]
    fn alternating_appends_keep_partial_updates_available() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("alternating.db")).unwrap();
        let mut old: Vec<_> = (0..PROBE_MISS_LIMIT + 2)
            .map(|i| pdf(&format!("old-{i}.pdf")))
            .collect();
        index.insert_files(&old).unwrap();
        let conn = index.writer().unwrap();
        conn.execute_batch(
            "UPDATE files SET hash='cached';
             CREATE TRIGGER protect_kind BEFORE UPDATE OF kind ON files
             BEGIN SELECT raise(ABORT, 'rewrote kind during a partial update'); END;",
        )
        .unwrap();
        let mut rows = Vec::new();
        for (i, file) in old.iter().take(PROBE_MISS_LIMIT).enumerate() {
            rows.push(pdf(&format!("新增 fresh-{i}.pdf")));
            rows.push(file.clone());
        }
        // New paths must not exhaust the retries for these two updates.
        old[PROBE_MISS_LIMIT].size = 7;
        old[PROBE_MISS_LIMIT + 1].mtime = 9;
        rows.extend_from_slice(&old[PROBE_MISS_LIMIT..]);
        index.insert_files(&rows).unwrap();
        let count = |sql| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        let n = PROBE_MISS_LIMIT as i64;
        assert_eq!(
            count(
                "SELECT count(*) FROM files WHERE seen_gen=2 AND changed_gen=1 AND hash='cached'"
            ),
            n
        );
        assert_eq!(
            count(
                "SELECT count(*) FROM files WHERE first_gen=1 AND seen_gen=2
                 AND changed_gen=2 AND hash IS NULL AND (size=7 OR mtime=9)"
            ),
            2
        );
        assert_eq!(matches(&conn, "files_fts", "fresh"), n);
        assert_eq!(matches(&conn, "files_cjk", "新增"), n);
    }

    #[test]
    fn insert_order_requires_consistent_results_and_relearns_after_a_change() {
        let mut order = InsertOrder::default();
        assert_eq!(order.prefer_insert(), None);
        for _ in 0..4 {
            order.record(true);
            order.record(false);
        }
        // Four updates followed inserts, but only three inserts followed updates.
        assert_eq!(order.prefer_insert(), None);
        order.record(true);
        assert_eq!(order.prefer_insert(), Some(false));
        order.record(false);
        assert_eq!(order.prefer_insert(), Some(true));
        order.record(false);
        assert_eq!(order.prefer_insert(), None);

        for inserted in [false, true] {
            for _ in 0..256 {
                order.record(inserted);
            }
            assert_eq!(order.prefer_insert(), Some(inserted));
        }
    }

    #[test]
    fn alternating_changes_keep_the_timestamp_update_available() {
        for unchanged_siblings in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let index = Index::open(dir.path().join("mixed.db")).unwrap();
            let mut old = Vec::new();
            let mut rows = Vec::new();
            for i in 0..2 * PROBE_MISS_LIMIT {
                rows.push(pdf(&format!("新增 fresh-{i}.pdf")));
                if unchanged_siblings {
                    let same = pdf(&format!("same-{i}.pdf"));
                    old.push(same.clone());
                    rows.push(same);
                }
                let mut changed = pdf(&format!("changed-{i}.pdf"));
                old.push(changed.clone());
                changed.size += 1;
                rows.push(changed);
            }
            rows.push(pdf("新增 final.pdf"));
            let mut last = pdf("last.pdf");
            old.push(last.clone());
            last.mtime += 1;
            rows.push(last);
            index.insert_files(&old).unwrap();
            let conn = index.writer().unwrap();
            // With unchanged siblings, avoid the speculative conflict.
            // Without them, misses on new paths must not exhaust retimed.
            conn.execute_batch(
                "UPDATE files SET hash='cached';
                 CREATE TRIGGER protect_insert BEFORE INSERT ON files WHEN new.name='last.pdf'
                 BEGIN SELECT raise(ABORT, 'retried insert after additions'); END;
                 CREATE TRIGGER protect_size BEFORE UPDATE OF size,kind ON files WHEN old.name='last.pdf'
                 BEGIN SELECT raise(ABORT, 'rewrote size on a time change'); END;",
            )
            .unwrap();
            index.insert_files(&rows).unwrap();
            let count = |sql| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
            let n = 2 * PROBE_MISS_LIMIT as i64;
            assert_eq!(
                count(
                    "SELECT count(*) FROM files WHERE first_gen=1 AND seen_gen=2
                       AND changed_gen=2 AND hash IS NULL AND (size=2 OR mtime=2)"
                ),
                n + 1
            );
            assert_eq!(
                count("SELECT count(*) FROM files WHERE seen_gen=2 AND changed_gen=1 AND hash='cached'"),
                if unchanged_siblings { n } else { 0 }
            );
            assert_eq!(matches(&conn, "files_fts", "fresh"), n);
            assert_eq!(matches(&conn, "files_cjk", "新增"), n + 1);
        }
    }

    #[test]
    fn repeated_changes_stop_speculative_inserts() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("changes.db")).unwrap();
        let mut rows = vec![pdf("fresh.pdf")];
        rows.extend((0..PROBE_MISS_LIMIT).map(|i| pdf(&format!("old-{i}.pdf"))));
        rows.push(pdf("last.pdf"));
        index.insert_files(&rows[1..]).unwrap();
        let conn = index.writer().unwrap();
        conn.execute_batch(
            "CREATE TRIGGER protect_last BEFORE INSERT ON files WHEN new.name='last.pdf'
             BEGIN SELECT raise(ABORT, 'retried insert during metadata changes'); END;",
        )
        .unwrap();
        for file in &mut rows[1..] {
            file.size += 1;
        }
        index.insert_files(&rows).unwrap();
        let changed: i64 = conn
            .query_row(
                "SELECT count(*) FROM files WHERE size=2 AND first_gen=1 AND changed_gen=2",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(changed, PROBE_MISS_LIMIT as i64 + 1);
    }

    #[test]
    fn mixed_batch_after_consecutive_misses_keeps_cached_and_new_rows_consistent() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("mixed.db")).unwrap();
        let old = bulk_files();
        index.insert_files(&old).unwrap();
        let conn = index.writer().unwrap();
        conn.execute("UPDATE files SET hash='cached'", []).unwrap();
        let mut batch = vec![old[0].clone()];
        for i in 0..PROBE_MISS_LIMIT {
            batch.push(pdf(&format!("新增 fresh-{i}.pdf")));
        }
        batch.push(old[1].clone());
        batch.push(old[3].clone());
        batch.last_mut().unwrap().size += 1;
        batch.push(batch[1].clone());
        index.insert_files(&batch).unwrap();
        let count = |sql| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(
            count("SELECT count(*) FROM files WHERE seen_gen=2"),
            3 + PROBE_MISS_LIMIT as i64
        );
        assert_eq!(
            count("SELECT count(*) FROM files WHERE changed_gen=1 AND hash='cached'"),
            2
        );
        assert_eq!(
            count(
                "SELECT count(*) FROM files WHERE first_gen=1 AND changed_gen=2 AND hash IS NULL"
            ),
            1
        );
        assert_eq!(
            matches(&conn, "files_fts", "fresh"),
            PROBE_MISS_LIMIT as i64
        );
        assert_eq!(matches(&conn, "files_cjk", "新增"), PROBE_MISS_LIMIT as i64);
    }

    #[test]
    fn bulk_insert_keeps_triggers_when_rowids_can_fill_gaps() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("gaps.db")).unwrap();
        index
            .conn()
            .execute(
                "INSERT INTO files(id,path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
                 VALUES (?1,'/old','old','/','',0,1,1,1,1,1,1)",
                [i64::MAX],
            )
            .unwrap();
        index.insert_files(&deferred_batch(bulk_files())).unwrap();
        let conn = index.conn();
        assert_eq!(matches(&conn, "files_fts", "invoice"), 1);
        assert_eq!(matches(&conn, "files_cjk", "合同"), 1);
    }

    #[test]
    fn failed_bulk_insert_rolls_back_rows_and_insert_triggers() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("rollback.db")).unwrap();
        let writer = index.writer().unwrap();
        writer
            .execute_batch(
                "CREATE TRIGGER fail_batch BEFORE INSERT ON files WHEN new.name = 'fail.pdf'
                 BEGIN SELECT raise(ABORT, 'interrupted'); END;",
            )
            .unwrap();
        let mut files = deferred_batch(bulk_files());
        *files.last_mut().unwrap() = pdf("fail.pdf");
        let err = index.insert_files(&files).unwrap_err();
        assert!(err.to_string().contains("interrupted"), "{err}");
        assert_eq!(index.file_count().unwrap(), 0);
        assert_eq!(matches(&writer, "files_cjk", "合同"), 0);
        assert_eq!(matches(&writer, "files_cjk", "报表"), 0);
        assert_eq!(get_meta_i64(&writer, "generation").unwrap(), None);
        assert_eq!(get_meta_i64(&writer, "scan_generation").unwrap(), None);
        ordinary_insert(&writer);
    }

    #[test]
    fn pending_only_backfill_is_bounded_and_resumes_after_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("pending.db");
        {
            let index = Index::open(&db).unwrap();
            let mut writer = index.writer().unwrap();
            // An older client has queued work after the initial migration.
            writer
                .execute_batch(
                    "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < 2001)
                 INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
                 SELECT '/docs/' || i, '合同' || i, '/docs', 'txt', 0, 1, 1, 1, 1, 1, 1 FROM ids;
                 CREATE TRIGGER interrupt_queue BEFORE DELETE ON cjk_pending WHEN old.id=2001 BEGIN
                   SELECT raise(ABORT, 'interrupted');
                 END;",
                )
                .unwrap();
            assert!(!cjk_ready(&writer).unwrap());
            assert!(backfill_cjk(&mut writer, &AtomicBool::new(false)).is_err());
            let pending: i64 = writer
                .query_row("SELECT count(*) FROM cjk_pending", [], |r| r.get(0))
                .unwrap();
            assert_eq!(pending, 1);
            writer
                .execute_batch("DROP TRIGGER interrupt_queue")
                .unwrap();
        }
        let index = Index::open(&db).unwrap();
        let req = crate::SearchRequest {
            query: "合同".into(),
            ..Default::default()
        };
        assert_eq!(index.search(&req).unwrap().total, 2001);
        let mut writer = index.writer().unwrap();
        backfill_cjk(&mut writer, &AtomicBool::new(false)).unwrap();
        assert!(cjk_ready(&writer).unwrap());
        assert_eq!(index.search(&req).unwrap().total, 2001);
    }

    #[test]
    fn cache_sizes_are_connection_local() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("cache.db")).unwrap();
        let cache = |conn: &Connection| {
            conn.query_row("PRAGMA cache_size", [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        assert_eq!(cache(&index.conn()), -READER_CACHE_KIB);
        assert_eq!(cache(&index.writer().unwrap()), -WRITER_CACHE_KIB);
    }

    #[test]
    fn interrupted_backfill_keeps_literal_results_and_resumes() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("resume.db")).unwrap();
        let mut writer = index.writer().unwrap();
        writer
            .execute_batch(
                "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < 2001)
             INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
             SELECT '/docs/' || i, '合同' || i, '/docs', 'txt', 0, 1, 1, 1, 1, 1, 1 FROM ids;
             DELETE FROM cjk_pending;
             DELETE FROM meta WHERE key='cjk_v1';
             CREATE TRIGGER stop_batch BEFORE INSERT ON cjk_pending WHEN new.id=2001 BEGIN
               SELECT raise(ABORT, 'interrupted');
             END;",
            )
            .unwrap();
        let cancel = AtomicBool::new(false);
        assert!(backfill_cjk(&mut writer, &cancel).is_err());
        assert_eq!(get_meta_i64(&writer, "cjk_at").unwrap(), Some(2000));
        writer.execute_batch("DROP TRIGGER stop_batch").unwrap();
        cancel.store(true, Ordering::Relaxed);
        backfill_cjk(&mut writer, &cancel).unwrap();
        assert!(!cjk_ready(&writer).unwrap());
        let req = crate::SearchRequest {
            query: "合同".into(),
            ..Default::default()
        };
        assert_eq!(index.search(&req).unwrap().total, 2001);
        cancel.store(false, Ordering::Relaxed);
        backfill_cjk(&mut writer, &cancel).unwrap();
        assert!(cjk_ready(&writer).unwrap());
        assert_eq!(index.search(&req).unwrap().total, 2001);
    }
}
