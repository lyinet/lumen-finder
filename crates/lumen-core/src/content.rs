//! Full-text ("正文") search: pull the words out of documents so a search for
//! a phrase finds the file that contains it, not only the file named after it.
//!
//! Extraction is local and pure Rust:
//!   plain text      txt md markdown org rst tex csv tsv rtf html htm xhtml
//!   Office Open XML and OpenDocument documents, templates and slide shows
//!   EPUB            the book's XHTML chapters
//!   PDF             the text layer (scanned PDFs need OCR, a later version)
//!
//! Indexing runs after every scan and after watcher batches, and only touches
//! files whose version changed since their text was last read, so it is
//! effectively free once the first pass is done.

use self::package::Package;
use crate::index::Index;
use crate::version::Version;
use anyhow::Result;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

mod ocr;
mod package;
#[cfg(test)]
mod text_guards;

/// Files larger than this are skipped: a 500 MB PDF is a scan, not prose.
pub const MAX_FILE_BYTES: i64 = 80 * 1024 * 1024;
/// Text kept per file. Plenty to find a phrase, small enough that the
/// full-text index stays a fraction of the documents themselves.
pub const MAX_TEXT_CHARS: usize = 120_000;

/// Extensions Lumen can read the words of.
pub const EXTS: &[&str] = &[
    "txt", "md", "markdown", "org", "rst", "tex", "csv", "tsv", "rtf", "html", "htm", "xhtml",
    "docx", "docm", "dotx", "dotm", "pptx", "pptm", "potx", "potm", "ppsx", "ppsm", "xlsx", "xlsm",
    "xltx", "xltm", "odt", "ott", "odp", "otp", "ods", "ots", "epub", "pdf",
];

/// Images Lumen reads with OCR when a helper is set (see `set_ocr_helper`).
pub const OCR_EXTS: &[&str] = &["jpg", "jpeg", "png", "heic", "heif", "tif", "tiff", "webp", "bmp"];
/// Images smaller than this are icons and thumbnails, larger are rarely text.
const OCR_MIN_BYTES: i64 = 20 * 1024;
const OCR_MAX_BYTES: i64 = 40 * 1024 * 1024;
/// Most documents one watcher batch reads; the rest wait for the next pass.
const WATCHER_MAX_JOBS: usize = 500;
/// Amortize SQLite commits for small, fast extractions. Flush earlier for
/// large documents or a slow stream of Vision results.
const CONTENT_WRITE_BATCH: usize = 256;
const CONTENT_WRITE_BYTES: usize = 8 * 1024 * 1024;
const CONTENT_WRITE_INTERVAL: Duration = Duration::from_secs(1);
/// A PDF with fewer characters than this in its text layer is a scan.
const SCANNED_PDF_CHARS: usize = 40;

pub fn supported(ext: &str) -> bool {
    EXTS.iter().any(|e| e.eq_ignore_ascii_case(ext))
}

#[derive(Clone)]
struct OcrHelper {
    path: PathBuf,
    queue: bool,
}

static OCR_HELPER: std::sync::RwLock<Option<OcrHelper>> = std::sync::RwLock::new(None);

/// Register a single-file OCR helper, or pass None to turn OCR off.
pub fn set_ocr_helper(path: Option<PathBuf>) {
    configure_ocr(path, false);
}

/// Enable the bundled helper's `ocr-queue` protocol for indexing. Direct
/// extractions still use the single-file command. None disables both modes.
pub fn set_ocr_queue_helper(path: Option<PathBuf>) {
    configure_ocr(path, true);
}

fn configure_ocr(path: Option<PathBuf>, queue: bool) {
    *OCR_HELPER.write().unwrap() = path
        .filter(|p| p.exists())
        .map(|path| OcrHelper { path, queue });
}

fn ocr_helper() -> Option<OcrHelper> {
    OCR_HELPER.read().unwrap().clone()
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ContentProgress {
    pub done: u64,
    pub total: u64,
    /// Images are a subset of the queue. A PDF's need for OCR is known
    /// only after extraction, so PDFs stay in the document count.
    pub images_done: u64,
    pub images_total: u64,
    pub current: String,
    pub finished: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ContentReport {
    pub read: u64,
    pub with_text: u64,
    pub failed: u64,
    /// Failed jobs whose input required Vision OCR. This is a subset of
    /// `failed`, so the desktop can explain OCR-specific recovery without
    /// exposing the extracted text.
    pub ocr_failed: u64,
    pub elapsed_ms: u64,
    pub cancelled: bool,
    /// Documents this (watcher) pass left for a background pass: more were
    /// waiting than one live batch reads.
    pub left: bool,
}

// A revision belongs to one connection. Other connections advance
// data_version, while this writer's own changes need a separate counter.
#[derive(Clone, Copy, PartialEq, Eq)]
struct QueueRevision {
    data_version: i64,
    changes: u64,
}

impl QueueRevision {
    fn read(conn: &Connection) -> rusqlite::Result<Self> {
        let data_version = conn
            .prepare_cached("PRAGMA main.data_version")?
            .query_row([], |row| row.get(0))?;
        Ok(Self {
            data_version,
            changes: conn.total_changes(),
        })
    }
}

pub(crate) struct OcrWriter {
    pub(crate) conn: Connection,
    drained: Option<QueueRevision>,
}

impl OcrWriter {
    fn new(conn: Connection) -> Self {
        Self {
            conn,
            drained: None,
        }
    }
}

/// Read every document whose text is missing or out of date.
pub fn index_content(
    index: &Index,
    cancel: Arc<AtomicBool>,
    mut on_progress: impl FnMut(&ContentProgress),
) -> Result<ContentReport> {
    if !index.content_search_enabled() {
        return Ok(ContentReport::default());
    }
    let mut writer = match index.take_ocr_writer() {
        Some(writer) => writer,
        None => OcrWriter::new(index.writer()?),
    };
    let conn = &mut writer.conn;
    // Keep the version from BEFORE selection. Another connection may commit
    // during extraction or in a progress callback, including the empty one.
    let revision = if index.ocr_enabled()
        && !cancel.load(Ordering::Relaxed)
        && OCR_HELPER.read().unwrap().is_some()
    {
        Some(QueueRevision::read(conn)?)
    } else {
        None
    };
    let report = if revision.is_some() && writer.drained == revision {
        let started = Instant::now();
        on_progress(&ContentProgress {
            finished: true,
            ..Default::default()
        });
        ContentReport {
            elapsed_ms: started.elapsed().as_millis() as u64,
            ..Default::default()
        }
    } else {
        if !precompose_text_once(conn, &cancel)? {
            return Ok(ContentReport {
                cancelled: true,
                ..Default::default()
            });
        }
        if !cancel.load(Ordering::Relaxed) {
            refresh_workbooks_once(conn)?;
        }
        let (mut report, drained) = index_pending(
            conn,
            &cancel,
            &index.content_search,
            &index.ocr_enabled,
            true,
            None,
            on_progress,
        )?;
        // After the reading: new and changed documents do not wait for it.
        if !report.cancelled && index.ocr_enabled() && !mark_ocr_once(conn, &cancel)? {
            report.cancelled = true;
        }
        // Only this connection's own completed migrations and publications
        // can be folded into the revision. Never advance data_version here.
        writer.drained = revision.filter(|_| drained).map(|mut current| {
            current.changes = conn.total_changes();
            current
        });
        report
    };
    // An empty queue can finish before the workers observe cancellation.
    if !report.cancelled && !cancel.load(Ordering::Relaxed) && OCR_HELPER.read().unwrap().is_some()
    {
        index.keep_ocr_writer(writer);
    }
    Ok(report)
}

/// Read only files observed by this particular folder scan. Neither a
/// watcher stamping a different root with the same generation nor global
/// migrations may start an unrelated extraction.
pub fn index_content_roots(
    index: &Index,
    cfg: &crate::Config,
    roots: &[std::path::PathBuf],
    generation: i64,
    cancel: Arc<AtomicBool>,
    on_progress: impl FnMut(&ContentProgress),
) -> Result<ContentReport> {
    if !index.content_search_enabled() {
        return Ok(ContentReport::default());
    }
    let mut conn = index.writer()?;
    let roots = crate::scanner::selected_config(cfg, roots).effective_roots();
    let filter = cfg.filter_for(&roots);
    crate::scanner::select_scope(&conn, &roots)?;
    let scope = Some((generation, roots.as_slice(), &filter));
    index_pending(
        &mut conn,
        &cancel,
        &index.content_search,
        &index.ocr_enabled,
        true,
        scope,
        on_progress,
    )
    .map(|(report, _)| report)
}

/// Older readers cached only the shared string table, including successful
/// empty reads. An unknown extraction size (-1) puts these workbooks back in
/// the normal version-checked queue without removing searchable words on a
/// cancelled pass, an offline volume or an I/O failure. Only a full pass may
/// initiate this refresh. Scoped scans must not affect unrelated roots.
fn refresh_workbooks_once(conn: &mut Connection) -> Result<()> {
    use crate::index::{get_meta_i64, set_meta};
    const DONE: &str = "xlsx_inline_v1";
    if get_meta_i64(conn, DONE)?.is_none() {
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if get_meta_i64(&tx, DONE)?.is_none() {
            tx.execute(
                "UPDATE content SET size = -1
                 WHERE EXISTS (SELECT 1 FROM content)
                   AND id IN (SELECT id FROM files WHERE ext = 'xlsx')",
                [],
            )?;
            set_meta(&tx, DONE, 1)?;
        }
        tx.commit()?;
    }
    Ok(())
}

/// Text is stored precomposed since 0.8.2 (see `crate::nfc`), but a document
/// read before keeps its old text until the file changes: decomposed Hangul
/// or accents that typed words never match. Fix it in place once, in
/// batches (each committed, so a pass cut short resumes where it stopped).
/// Returns false when cancelled before the end.
fn precompose_text_once(conn: &mut Connection, cancel: &AtomicBool) -> Result<bool> {
    use crate::index::{get_meta_i64, set_meta};
    const DONE: &str = "nfc_text_v1";
    const AT: &str = "nfc_text_at";
    if get_meta_i64(conn, DONE)?.is_some() {
        return Ok(true);
    }
    let mut at = get_meta_i64(conn, AT)?.unwrap_or(0);
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(false);
        }
        let rows: Vec<(i64, String)> = {
            let mut stmt = conn.prepare_cached("SELECT id, body FROM content WHERE id > ?1 ORDER BY id LIMIT 256")?;
            let rows = stmt.query_map([at], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let Some(&(last, _)) = rows.last() else { break };
        let tx = conn.transaction()?;
        {
            let mut put = tx.prepare_cached("UPDATE content SET body = ?2 WHERE id = ?1 AND body = ?3")?;
            let mut fts_del = tx.prepare_cached("DELETE FROM content_fts WHERE rowid = ?1")?;
            let mut fts_ins = tx.prepare_cached("INSERT INTO content_fts(rowid, toks) VALUES (?1, ?2)")?;
            for (id, body) in &rows {
                if let std::borrow::Cow::Owned(fixed) = crate::nfc(body) {
                    if put.execute(params![id, fixed, body])? == 0 {
                        continue;
                    }
                    fts_del.execute([id])?;
                    if !fixed.is_empty() {
                        fts_ins.execute(params![id, crate::cjk::index_text(&fixed)])?;
                    }
                }
            }
        }
        set_meta(&tx, AT, last)?;
        tx.commit()?;
        at = last;
    }
    set_meta(conn, DONE, 1)?;
    Ok(true)
}

/// `content.ocr` (0.8.3) says the words came from OCR, so a scanned PDF's
/// match reads "in image". Text read before the column existed has it 0,
/// and those scans said "in text" until the file changed. Work it out once
/// without OCR: a PDF whose text layer is (nearly) empty yet whose stored
/// text is not that layer was read by OCR. Kept cheap: a PDF that names a
/// font has a text layer (its words were read as text) and is not parsed
/// at all; only the rest have their text layer parsed, never OCR'd again;
/// only files still on this Mac and unchanged since their text was read;
/// at background pace, after the reading pass, resuming where a cancelled
/// pass stopped. Returns false when cancelled before the end.
fn mark_ocr_once(conn: &mut Connection, cancel: &Arc<AtomicBool>) -> Result<bool> {
    use crate::index::{get_meta_i64, set_meta};
    const DONE: &str = "ocr_flag_v1";
    const AT: &str = "ocr_flag_at";
    if get_meta_i64(conn, DONE)?.is_some() {
        return Ok(true);
    }
    let mut at = get_meta_i64(conn, AT)?.unwrap_or(0);
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(false);
        }
        let rows: Vec<(Version, String)> = {
            let mut stmt = conn.prepare_cached(
                "SELECT f.id, f.path, f.size, f.mtime, f.cloud, f.stamp, c.body FROM content c JOIN files f ON f.id = c.id
                 WHERE c.id > ?1 AND f.ext = 'pdf' AND c.ocr = 0 AND c.body <> '' AND f.cloud = 0 AND f.stamp IS NOT NULL
                   AND c.mtime = f.mtime AND c.size = f.size
                 ORDER BY c.id LIMIT 32",
            )?;
            let rows = stmt.query_map([at], |r| Ok((Version::from_row(r)?, r.get(6)?)))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let Some(last) = rows.last().map(|(v, _)| v.id) else { break };
        let mut by_ocr = Vec::new();
        for (version, body) in rows {
            if !crate::pace::wait(cancel) {
                return Ok(false);
            }
            let p = Path::new(&version.path);
            if version.on_disk() != Some(true) {
                continue;
            }
            let Ok(bytes) = std::fs::read(p) else { continue };
            if bytes.windows(5).any(|w| w == b"/Font") {
                continue;
            }
            // The same test the reading pass makes on the raw layer.
            let raw = pdf_text_mem(bytes).unwrap_or_default();
            if raw.trim().chars().count() < SCANNED_PDF_CHARS && normalize(&raw) != body {
                by_ocr.push((version, body));
            }
        }
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        {
            let mut put = tx.prepare_cached("UPDATE content SET ocr = 1 WHERE id = ?1 AND body = ?2")?;
            for (version, body) in by_ocr {
                if version.validate(&tx)? {
                    put.execute(params![version.id, body])?;
                }
            }
        }
        set_meta(&tx, AT, last)?;
        tx.commit()?;
        at = last;
    }
    set_meta(conn, DONE, 1)?;
    Ok(true)
}

struct Job {
    version: Version,
    ext: String,
}

fn is_ocr_job(job: &Job) -> bool {
    OCR_EXTS.iter().any(|e| job.ext.eq_ignore_ascii_case(e))
}

/// Keep a capped live batch from consuming every slot with documents while
/// images wait behind it. The background pass remains unbounded and keeps the
/// normal document-first ordering.
fn reserve_ocr_slot(jobs: &mut [Job], limit: usize) {
    if jobs.len() <= limit || limit == 0 {
        return;
    }
    let Some(image) = jobs.iter().position(is_ocr_job) else {
        return;
    };
    if image >= limit {
        jobs.swap(image, limit - 1);
    }
}

enum Extraction {
    Read { text: Option<String>, failed: bool, by_ocr: bool },
    Stale,
}

/// On first enabling OCR, retry short PDF text only for verified local
/// files. Never purge an offline disk's last searchable copy.
pub(crate) fn prepare_ocr_once(conn: &mut Connection) -> Result<()> {
    use crate::index::{get_meta_i64, set_meta};
    if get_meta_i64(conn, "ocr_v1")?.is_some() {
        return Ok(());
    }
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if get_meta_i64(&tx, "ocr_v1")?.is_some() {
        return Ok(());
    }
    let jobs = {
        let mut stmt = tx.prepare(
            "SELECT f.id, f.path, f.size, f.mtime, f.cloud, f.stamp FROM files f
             JOIN content c ON c.id = f.id WHERE f.ext = 'pdf' AND f.cloud = 0
             AND f.stamp IS NOT NULL AND c.ocr = 0 AND length(c.body) < 40",
        )?;
        let rows = stmt.query_map([], Version::from_row)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for version in jobs {
        if version.validate(&tx)? {
            tx.execute("DELETE FROM content WHERE id = ?1", [version.id])?;
            tx.execute("DELETE FROM vectors WHERE id = ?1", [version.id])?;
        }
    }
    set_meta(&tx, "ocr_v1", 1)?;
    tx.commit()?;
    Ok(())
}

fn pending_jobs(
    conn: &Connection,
    ocr_active: bool,
    paced: bool,
    generation: Option<i64>,
) -> rusqlite::Result<Vec<Job>> {
    let document = document_extension_filter();
    let image = image_extension_filter();
    let image_size = format!("f.size BETWEEN {OCR_MIN_BYTES} AND {OCR_MAX_BYTES}");
    // The watcher reads only what was just saved; the rest of the queue is
    // the background pass's, which may be holding for power.
    // Rows the watcher just wrote count as recent whatever their mtime (a
    // document moved into another folder keeps its old date but is a new
    // row with no words yet). Capped: a big folder moved in is mostly the
    // background pass's.
    let recent = if let Some(generation) = generation {
        format!("AND f.id IN temp.lumen_scope AND f.seen_gen = {generation}")
    } else if paced {
        String::new()
    } else {
        conn.execute_batch(crate::scanner::TOUCHED)?;
        format!(
            "AND (f.mtime >= {} OR f.id IN (SELECT id FROM temp.lumen_touched))",
            crate::index::now() - 3600
        )
    };
    let capped = !paced && generation.is_none();
    let limit = if capped {
        format!("LIMIT {}", WATCHER_MAX_JOBS + 1)
    } else {
        String::new()
    };
    let full_ocr = ocr_active && paced && generation.is_none();
    let sample = if full_ocr {
        ocr_sample(conn)?
    } else {
        OcrSample::TypeFirst
    };
    let version_first = sample == OcrSample::VersionFirst;
    // With mostly current content, compare versions directly instead of
    // testing the joined ID again. IS NOT also catches a missing row because
    // files.mtime and files.size are non-null. Otherwise only join current
    // versions so a miss after filtering by type needs just one NULL test.
    let (version_join, needs_read) = if version_first {
        ("", "(c.mtime IS NOT f.mtime OR c.size IS NOT f.size)")
    } else {
        (" AND c.mtime = f.mtime AND c.size = f.size", "c.id IS NULL")
    };
    let select = "SELECT f.id, f.path, f.size, f.mtime, f.cloud, f.stamp, f.ext FROM files f
                  LEFT JOIN content c ON c.id = f.id";
    let pending = format!("{needs_read} AND f.cloud = 0 AND f.stamp IS NOT NULL {recent}");
    let eligible = if ocr_active {
        const _: () = assert!(OCR_MAX_BYTES <= MAX_FILE_BYTES);
        let mut exclude = String::new();
        let by_type = if full_ocr {
            use std::fmt::Write;
            // An exact match on an unsupported extension can skip the
            // entire size/type CASE. Only bind names, never inline them.
            let mut common = String::new();
            let mut classify = |ext: &str, slot: u8| {
                let check = if OCR_EXTS.contains(&ext) {
                    image_size.as_str()
                } else if EXTS.contains(&ext) {
                    "1"
                } else {
                    write!(exclude, "f.ext <> ?{slot} AND ").unwrap();
                    return;
                };
                write!(common, "WHEN f.ext = ?{slot} THEN {check} ").unwrap();
            };
            match &sample {
                OcrSample::One(ext) => classify(ext, 2),
                OcrSample::Two(a, b) => {
                    classify(a, 2);
                    classify(b, 3);
                }
                OcrSample::TypeFirst | OcrSample::VersionFirst => {}
            }
            let readable = readable_extension_filter();
            format!(
                "{common}WHEN NOT ({image_size}) AND {image} THEN 0 WHEN {readable} THEN 1 ELSE 0"
            )
        } else {
            format!("WHEN {image} THEN {image_size} WHEN {document} THEN 1 ELSE 0")
        };
        // Avoid a files_size range scan but reject oversized files before
        // probing content, even when the version check comes first.
        if version_first {
            format!("NOT (f.size > ?1) AND CASE WHEN NOT ({pending}) THEN 0 {by_type} END")
        } else {
            format!("{exclude}CASE WHEN f.size > ?1 THEN 0 {by_type} END AND {pending}")
        }
    } else {
        format!("{document} AND f.size <= ?1 AND {pending}")
    };
    let job = |r: &rusqlite::Row<'_>| {
        Ok(Job {
            version: Version::from_row(r)?,
            ext: r.get(6)?,
        })
    };
    let mut jobs = {
        let sql = format!(
            "{select}{version_join} WHERE {eligible}
             ORDER BY CASE WHEN {image} THEN 1 ELSE 0 END, f.mtime DESC, f.id ASC {limit}"
        );
        let fetch = |stmt: &mut rusqlite::Statement<'_>| {
            let rows = match &sample {
                OcrSample::One(ext) => stmt.query_map(params![MAX_FILE_BYTES, ext], job)?,
                OcrSample::Two(a, b) => stmt.query_map(params![MAX_FILE_BYTES, a, b], job)?,
                OcrSample::TypeFirst | OcrSample::VersionFirst => {
                    stmt.query_map([MAX_FILE_BYTES], job)?
                }
            };
            rows.collect::<rusqlite::Result<Vec<_>>>()
        };
        // Only full OCR passes reuse this connection. Watcher cutoffs and
        // folder generations would otherwise fill the cache with one-offs.
        if full_ocr {
            fetch(&mut *conn.prepare_cached(&sql)?)?
        } else {
            fetch(&mut conn.prepare(&sql)?)?
        }
    };
    // Only a full SQL page of documents can hide an image from the
    // watcher's reserved slot. Shorter pages already contain every match.
    if capped && ocr_active && jobs.len() > WATCHER_MAX_JOBS && !jobs.iter().any(is_ocr_job) {
        let mut stmt = conn.prepare(&format!(
            "{select}{version_join} WHERE {image} AND {image_size} AND {pending}
             ORDER BY f.mtime DESC, f.id ASC LIMIT 1"
        ))?;
        let mut rows = stmt.query_map([], job)?;
        if let Some(row) = rows.next() {
            jobs.push(row?);
        }
    }
    Ok(jobs)
}

#[derive(Debug, PartialEq)]
enum OcrSample {
    VersionFirst,
    TypeFirst,
    One(String),
    Two(String, String),
}

// Sample inside the ID range so a batch of new files at the end cannot
// decide the plan. This is only a hint. Gaps or concurrent writes can skew
// it, but both plans check every candidate against its own version.
fn ocr_sample(conn: &Connection) -> rusqlite::Result<OcrSample> {
    const REGIONS: i64 = 3;
    const ROWS: i64 = 8;
    let mut bounds = conn.prepare_cached(
        "SELECT coalesce((SELECT min(id) FROM files), 0),
                coalesce((SELECT max(id) FROM files), 0)",
    )?;
    let (first, last): (i64, i64) = bounds.query_row([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let span = last.saturating_sub(first);
    // External commits invalidate the pager cache. For roughly 2,048 files
    // or more, let SQLite map up to 8 MiB of the main file on this full OCR
    // writer. Small scans can cost more to map than to read. ID gaps only
    // affect this hint, and SQLite still checks the WAL for newer pages.
    if span >= 2_047 {
        // An unqualified pragma would also change every attached database.
        let main = Some(rusqlite::DatabaseName::Main);
        let _ = conn.pragma_update(main, "mmap_size", 8 * 1024 * 1024);
    }
    let step = span / (REGIONS + 1);
    if step < 64 {
        return Ok(OcrSample::TypeFirst);
    }
    let mut sample = conn.prepare_cached(
        "WITH sample AS (
             SELECT id, mtime, size, ext FROM
                 (SELECT id, mtime, size, ext FROM files WHERE id >= ?1 ORDER BY id LIMIT ?4)
             UNION ALL
             SELECT id, mtime, size, ext FROM
                 (SELECT id, mtime, size, ext FROM files WHERE id >= ?2 ORDER BY id LIMIT ?4)
             UNION ALL
             SELECT id, mtime, size, ext FROM
                 (SELECT id, mtime, size, ext FROM files WHERE id >= ?3 ORDER BY id LIMIT ?4)
         )
         SELECT count(c.id) * 2 > count(*),
                count(DISTINCT f.ext), min(f.ext), max(f.ext)
         FROM sample f LEFT JOIN content c USING (id, mtime, size)",
    )?;
    sample.query_row(
        params![first + step, first + 2 * step, first + 3 * step, ROWS],
        |row| {
            if row.get(0)? {
                return Ok(OcrSample::VersionFirst);
            }
            // With exactly two distinct extensions the extrema give us
            // both names, in a stable order for prepared statement reuse.
            let count: i64 = row.get(1)?;
            let first = row.get_ref(2)?.as_str();
            let last = row.get_ref(3)?.as_str();
            Ok(match (count, first, last) {
                (1, Ok(ext), _) => OcrSample::One(ext.to_owned()),
                (2, Ok(a), Ok(b)) => OcrSample::Two(a.to_owned(), b.to_owned()),
                _ => OcrSample::TypeFirst,
            })
        },
    )
}

fn document_extension_filter() -> &'static str {
    static FILTER: OnceLock<String> = OnceLock::new();
    FILTER.get_or_init(|| extension_filter(EXTS))
}

fn image_extension_filter() -> &'static str {
    static FILTER: OnceLock<String> = OnceLock::new();
    FILTER.get_or_init(|| extension_filter(OCR_EXTS))
}

fn readable_extension_filter() -> &'static str {
    static FILTER: OnceLock<String> = OnceLock::new();
    FILTER.get_or_init(|| extension_filter(&[EXTS, OCR_EXTS].concat()))
}

// Only called with the extension constants above, never with file names.
fn extension_filter(extensions: &[&str]) -> String {
    format!("f.ext IN ('{}')", extensions.join("','"))
}

/// The second result is true only for a full OCR pass with every job
/// committed. The public report counts extractions even if validation fails.
pub(crate) fn index_pending(
    conn: &mut Connection,
    cancel: &Arc<AtomicBool>,
    enabled: &Arc<AtomicBool>,
    ocr_enabled: &Arc<AtomicBool>,
    // Background passes wait for power and Pause (see pace.rs); the watcher's
    // few just-saved files do not.
    paced: bool,
    scope: Option<(i64, &[std::path::PathBuf], &crate::config::PathFilter)>,
    mut on_progress: impl FnMut(&ContentProgress),
) -> Result<(ContentReport, bool)> {
    let started = Instant::now();
    if !enabled.load(Ordering::Acquire) {
        return Ok((ContentReport::default(), false));
    }
    let ocr_active = ocr_enabled.load(Ordering::Acquire) && ocr_helper().is_some();
    let full_ocr = ocr_active && paced && scope.is_none();
    if scope.is_none() && ocr_active {
        prepare_ocr_once(conn)?;
    }
    let mut jobs = pending_jobs(conn, ocr_active, paced, scope.map(|s| s.0))?;
    if let Some((_, roots, filter)) = scope {
        // Check each parent once, even for large directories.
        let mut parents = std::collections::HashMap::new();
        jobs.retain(|job| {
            let path = Path::new(&job.version.path);
            let Some(parent) = path.parent() else { return false };
            filter.classify_file(path).is_some() && *parents.entry(parent.to_owned())
                .or_insert_with(|| crate::scanner::scope_covers(path, filter, roots))
        });
    }
    // Over the cap: the rest is a background pass's, which the watcher
    // asks for (`left`). It used to wait for the next scan, often the next
    // launch, out of content search until then.
    let left = !paced && jobs.len() > WATCHER_MAX_JOBS;
    if !paced {
        reserve_ocr_slot(&mut jobs, WATCHER_MAX_JOBS);
    }
    jobs.truncate(if paced { usize::MAX } else { WATCHER_MAX_JOBS });
    if !paced {
        // Picked up (or left to the background pass): either way not this
        // watcher's to read again next batch.
        conn.execute("DELETE FROM temp.lumen_touched", [])?;
    }
    let total = jobs.len() as u64;
    let mut report = ContentReport { read: 0, with_text: 0, failed: 0, ocr_failed: 0, elapsed_ms: 0, cancelled: false, left };
    let images_total = jobs.iter().filter(|job| is_ocr_job(job)).count() as u64;
    let mut progress = ContentProgress {
        done: 0, total, images_done: 0, images_total, current: String::new(), finished: jobs.is_empty(),
    };
    // Report even before the first worker waits for power or starts OCR.
    on_progress(&progress);
    if jobs.is_empty() {
        report.elapsed_ms = started.elapsed().as_millis() as u64;
        return Ok((report, full_ocr));
    }

    // Extract on worker threads (PDFs are CPU-bound), write on this one.
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 6);
    let (job_tx, job_rx) = crossbeam_channel::bounded::<Job>(threads * 4);
    let (out_tx, out_rx) = crossbeam_channel::bounded::<(Version, Extraction)>(threads * 4);
    let mut workers = Vec::new();
    for _ in 0..threads {
        let rx = job_rx.clone();
        let tx = out_tx.clone();
        let enabled = enabled.clone();
        let ocr_enabled = ocr_enabled.clone();
        let cancel = cancel.clone();
        workers.push(std::thread::spawn(move || {
            if paced {
                crate::pace::background_thread();
            }
            let mut ocr = ocr::Queue::default();
            for job in rx {
                // Hold still on battery, in Low Power Mode or when paused.
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                if paced && crate::pace::hold().is_some() {
                    // Don't retain a Vision process across a long pause.
                    ocr = ocr::Queue::default();
                    if !crate::pace::wait(&cancel) {
                        break;
                    }
                }
                if !enabled.load(Ordering::Acquire) {
                    break;
                }
                let image_job = is_ocr_job(&job);
                if image_job && !ocr_enabled.load(Ordering::Acquire) {
                    ocr = ocr::Queue::default();
                    continue;
                }
                // A queued document may have grown beyond the size cap,
                // been replaced, or been evicted. Never open that version.
                match job.version.on_disk() {
                    Some(true) => {}
                    None => continue,
                    Some(false) => {
                        if tx.send((job.version, Extraction::Stale)).is_err() {
                            break;
                        }
                        continue;
                    }
                }
                let mut by_ocr = false;
                let (text, failed) = match extract_marked_with_ocr(
                    Path::new(&job.version.path),
                    &job.ext,
                    &cancel,
                    ocr_enabled.load(Ordering::Acquire),
                    &mut by_ocr,
                    Some(&mut ocr),
                ) {
                    Ok(t) => (t, false),
                    Err(e) => {
                        log::warn!("content extraction failed for {}: {e:#}", job.version.path);
                        (None, true)
                    }
                };
                // Cut short: not a failure, and not "no text" either. Leave
                // it unread so the next pass reads it whole.
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                if image_job && !ocr_enabled.load(Ordering::Acquire) {
                    continue;
                }
                if tx.send((job.version, Extraction::Read { text, failed, by_ocr })).is_err() {
                    break;
                }
            }
        }));
    }
    // If all workers stop while the bounded queue is full, the feeder
    // must see a disconnected channel rather than wait forever in send.
    drop(job_rx);
    drop(out_tx);
    let feeder = {
        let cancel = cancel.clone();
        std::thread::spawn(move || {
            for j in jobs {
                if cancel.load(Ordering::Relaxed) || job_tx.send(j).is_err() {
                    break;
                }
            }
        })
    };

    let mut pending = Vec::new();
    let mut committed = 0;
    let mut pending_bytes = 0;
    let mut last_write = Instant::now();
    let mut last_tick = Instant::now() - Duration::from_secs(1);
    for item in out_rx.iter() {
        if let Extraction::Read { text, failed, by_ocr } = &item.1 {
            pending_bytes += text.as_ref().map_or(0, String::len);
            report.read += 1;
            let ocr_job = Path::new(&item.0.path).extension().and_then(|e| e.to_str()).is_some_and(|ext| {
                OCR_EXTS.iter().any(|e| ext.eq_ignore_ascii_case(e))
            });
            if images_total > 0 && ocr_job {
                progress.images_done += 1;
            }
            report.failed += u64::from(*failed);
            report.ocr_failed += u64::from(*failed && *by_ocr);
            report.with_text += u64::from(text.as_ref().is_some_and(|s| !s.is_empty()));
        }
        progress.current.clone_from(&item.0.path);
        pending.push(item);
        if pending.len() >= CONTENT_WRITE_BATCH
            || pending_bytes >= CONTENT_WRITE_BYTES
            || last_write.elapsed() >= CONTENT_WRITE_INTERVAL
        {
            if enabled.load(Ordering::Acquire) {
                committed += write(conn, &pending, ocr_enabled)?;
            }
            pending.clear();
            pending_bytes = 0;
            last_write = Instant::now();
        }
        if last_tick.elapsed() >= Duration::from_millis(150) {
            last_tick = Instant::now();
            progress.done = report.read;
            on_progress(&progress);
        }
    }
    if enabled.load(Ordering::Acquire) {
        committed += write(conn, &pending, ocr_enabled)?;
    }
    let _ = feeder.join();
    for w in workers {
        let _ = w.join();
    }
    report.cancelled = cancel.load(Ordering::Relaxed) || !enabled.load(Ordering::Acquire);
    report.elapsed_ms = started.elapsed().as_millis() as u64;
    progress.done = report.read;
    progress.finished = true;
    progress.current.clear();
    on_progress(&progress);
    let drained = full_ocr && !report.cancelled && committed == total;
    Ok((report, drained))
}

fn write(
    conn: &mut Connection,
    items: &[(Version, Extraction)],
    ocr_enabled: &Arc<AtomicBool>,
) -> Result<u64> {
    if items.is_empty() {
        return Ok(0);
    }
    let mut committed = 0;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO content (id, mtime, size, body, ocr) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET mtime = excluded.mtime, size = excluded.size, body = excluded.body, ocr = excluded.ocr",
        )?;
        let mut fts_del = tx.prepare_cached("DELETE FROM content_fts WHERE rowid = ?1")?;
        let mut fts_ins = tx.prepare_cached("INSERT INTO content_fts(rowid, toks) VALUES (?1, ?2)")?;
        // A name-only embedding can precede extraction. Its input has
        // changed even if the file itself has not. While a workbook is
        // pending refresh (size = -1), a vector may also be name-only.
        let mut invalidate = tx.prepare_cached(
            "DELETE FROM vectors WHERE id = ?1 AND
             coalesce((SELECT size = -1 OR substr(body, 1, 600) <> substr(?2, 1, 600)
                       FROM content WHERE id = ?1), ?2 <> '')",
        )?;
        // A watcher and a background worker can both have selected the
        // same missing document. The second completion must not clobber
        // an already published body, including a successful empty read.
        let mut published = tx.prepare_cached(
            "SELECT 1 FROM content WHERE id = ?1 AND mtime = ?2 AND size = ?3",
        )?;
        for (v, extraction) in items {
            if !v.validate(&tx)? {
                continue;
            }
            // A transient helper or I/O error must remain eligible for a
            // retry. A successful extraction with no text is still cached.
            let Extraction::Read { text, by_ocr, failed: false } = extraction else { continue };
            if *by_ocr && !ocr_enabled.load(Ordering::Acquire) {
                continue;
            }
            if published.exists(params![v.id, v.mtime, v.size])? {
                continue;
            }
            let body = text.as_deref().unwrap_or("");
            invalidate.execute(params![v.id, body])?;
            if stmt.execute(params![v.id, v.mtime, v.size, body, by_ocr])? == 0 {
                continue;
            }
            committed += 1;
            fts_del.execute([v.id])?;
            if !body.is_empty() {
                fts_ins.execute(params![v.id, crate::cjk::index_text(body)])?;
            }
        }
    }
    tx.commit()?;
    Ok(committed)
}

// ------------------------------------------------------------ extraction --

/// The words of one file, or None when it has none Lumen can read.
pub fn extract(path: &Path, ext: &str) -> Result<Option<String>> {
    extract_cancellable(path, ext, &AtomicBool::new(false))
}

/// `extract`, giving up on a slow OCR read as soon as `cancel` is set.
pub fn extract_cancellable(path: &Path, ext: &str, cancel: &AtomicBool) -> Result<Option<String>> {
    extract_marked(path, ext, cancel).map(|(t, _)| t)
}

/// `extract_cancellable`, plus whether the text came from OCR.
fn extract_marked(path: &Path, ext: &str, cancel: &AtomicBool) -> Result<(Option<String>, bool)> {
    let mut by_ocr = false;
    let text = extract_marked_with_ocr(path, ext, cancel, true, &mut by_ocr, None)?;
    Ok((text, by_ocr))
}

fn extract_marked_with_ocr(
    path: &Path,
    ext: &str,
    cancel: &AtomicBool,
    ocr_enabled: bool,
    by_ocr: &mut bool,
    queue: Option<&mut ocr::Queue>,
) -> Result<Option<String>> {
    // A file that is only in the cloud (iCloud, Dropbox, OneDrive …): opening
    // it would make macOS download it. Lumen never does that to read words.
    let Some(size) = crate::index::local_file_size(path) else {
        anyhow::bail!("not downloaded to this Mac");
    };
    // Recheck the actual local size even if the queued metadata was smaller.
    if size > MAX_FILE_BYTES as u64 {
        return Ok(None);
    }
    let ext = ext.to_ascii_lowercase();
    let raw = match ext.as_str() {
        "txt" | "md" | "markdown" | "org" | "rst" | "tex" | "csv" | "tsv" => read_text(path, size)?,
        "rtf" => strip_rtf(&read_text(path, size)?),
        "html" | "htm" | "xhtml" => strip_markup(&read_text(path, size)?),
        "docx" | "docm" | "dotx" | "dotm" => Package::Word.read(path, size)?,
        "pptx" | "pptm" | "potx" | "potm" | "ppsx" | "ppsm" => Package::Slides.read(path, size)?,
        "xlsx" | "xlsm" | "xltx" | "xltm" => Package::Workbook.read(path, size)?,
        "odt" | "ott" | "odp" | "otp" | "ods" | "ots" => Package::OpenDocument.read(path, size)?,
        "epub" => Package::Epub.read(path, size)?,
        "pdf" => {
            let t = pdf_text(path).unwrap_or_default();
            if ocr_enabled && t.trim().chars().count() < SCANNED_PDF_CHARS && ocr_helper().is_some() {
                *by_ocr = true;
                ocr::recognize(path, cancel, queue)?
            } else {
                t
            }
        }
        e if OCR_EXTS.contains(&e) => {
            *by_ocr = true;
            ocr::recognize(path, cancel, queue)?
        }
        _ => return Ok(None),
    };
    let text = normalize(&raw);
    Ok((!text.is_empty()).then_some(text))
}

fn read_text(path: &Path, size: u64) -> Result<String> {
    let limit = (MAX_TEXT_CHARS * 4) as u64;
    // Allow one byte for the EOF probe. Metadata is a hint only, so keep
    // the independent read limit even if the file changes after the check.
    let mut buf = Vec::with_capacity(size.min(limit) as usize + 1);
    std::fs::File::open(path)?
        .take(limit)
        .read_to_end(&mut buf)?;
    // Some binary files have a text suffix. Check the bounded payload, not
    // just its first block. UTF-16 has legitimate zero bytes before decoding.
    if [b"\x89PNG".as_slice(), b"\x7fELF", b"PK\x03\x04", b"%PDF-", b"GIF87a", b"GIF89a", b"\xff\xd8\xff"]
        .iter()
        .any(|signature| buf.starts_with(signature))
    {
        return Ok(String::new());
    }
    let text = decode(buf);
    Ok(if binary_text(&text) { String::new() } else { text })
}

pub(crate) fn binary_text(text: &str) -> bool {
    let mut suspicious = 0;
    for byte in text.bytes() {
        match byte {
            0 => return true,
            1..=8 | 14..=31 | 127 => suspicious += 1,
            _ => {}
        }
    }
    suspicious * 100 > text.len()
}

/// UTF-8 first, then UTF-16 with a BOM, then GB18030 (old Chinese Windows
/// files), whichever reads cleanly.
fn decode(buf: Vec<u8>) -> String {
    if buf.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&buf[3..]).into_owned();
    }
    if buf.starts_with(&[0xFF, 0xFE]) || buf.starts_with(&[0xFE, 0xFF]) {
        let le = buf[0] == 0xFF;
        let units: Vec<u16> = (2..buf.len().saturating_sub(1))
            .step_by(2)
            .map(|i| [buf[i], buf[i + 1]])
            .map(|c| {
                if le {
                    u16::from_le_bytes(c)
                } else {
                    u16::from_be_bytes(c)
                }
            })
            .collect();
        return String::from_utf16_lossy(&units);
    }
    // Keep the read buffer for valid UTF-8 instead of copying the entire file.
    let invalid = match String::from_utf8(buf) {
        Ok(text) => return text,
        Err(e) => e,
    };
    let buf = invalid.as_bytes();
    let error = invalid.utf8_error();
    if error.error_len().is_none() {
        // Keep the valid prefix when the byte limit cuts through a character.
        return String::from_utf8_lossy(&buf[..error.valid_up_to()]).into_owned();
    }
    if !mostly_utf8(buf) {
        // A cut through the final GB18030 character should not make the
        // whole document fall back to mojibake.
        for cut in 0..4.min(buf.len()) {
            let (s, bad) =
                encoding_rs::GB18030.decode_without_bom_handling(&buf[..buf.len() - cut]);
            if !bad {
                return s.into_owned();
            }
        }
    }
    String::from_utf8_lossy(buf).into_owned()
}

/// UTF-8 with a few bad bytes (a pasted Latin-1 character, a damaged
/// sequence): GB18030 accepts most UTF-8 Chinese byte pairs, so trying it
/// first turned such a file into mojibake. Real GBK text is almost never
/// valid UTF-8 beyond its ASCII.
fn mostly_utf8(buf: &[u8]) -> bool {
    let (mut wide, mut bad) = (0usize, 0usize);
    for chunk in buf.utf8_chunks() {
        wide += chunk.valid().chars().filter(|c| !c.is_ascii()).count();
        if !chunk.invalid().is_empty() {
            bad += 1;
        }
    }
    wide >= 4 && bad * 8 <= wide
}

fn pdf_text(path: &Path) -> Result<String> {
    pdf_text_mem(std::fs::read(path)?)
}

fn pdf_text_mem(bytes: Vec<u8>) -> Result<String> {
    // pdf-extract panics on some malformed files; a bad PDF must never take
    // the indexer down with it.
    let r = std::panic::catch_unwind(move || pdf_extract::extract_text_from_mem(&bytes));
    match r {
        Ok(Ok(t)) => Ok(t),
        Ok(Err(e)) => Err(anyhow::anyhow!("pdf: {e}")),
        Err(_) => Err(anyhow::anyhow!("pdf: parser panicked")),
    }
}

/// Drop tags, turn block ends into line breaks, decode the common entities.
pub(crate) fn strip_markup(s: &str) -> String {
    let mut out = String::with_capacity(s.len() / 2);
    append_markup(s, &mut out);
    out
}

fn append_markup(s: &str, out: &mut String) {
    append_markup_inner::<false>(s, out);
}

fn append_shared_strings(s: &str, out: &mut String) {
    append_markup_inner::<true>(s, out);
}

// Consume only complete, exact Excel tokens. Leave other attributes,
// entities and truncated tags for the general markup reader.
#[inline]
fn consume_shared_markup<'a>(s: &'a str, out: &mut String) -> Option<&'a str> {
    if let Some(next) = s.strip_prefix("</t></si><si><t>") {
        out.push('\n');
        return Some(next);
    }
    if let Some(next) = s.strip_prefix("&amp;") {
        out.push('&');
        return Some(next);
    }
    let Some(tail) = s.strip_prefix("</t>") else {
        return s.strip_prefix(r#"<t xml:space="preserve">"#);
    };
    // Formatting runs stay together. Only an item boundary adds a newline.
    if let Some(next) = tail.strip_prefix("</r><r><t>") {
        return Some(next);
    }
    if let Some(next) = tail.strip_prefix("</r></si><si><r><t>") {
        out.push('\n');
        return Some(next);
    }
    let tail = tail.strip_prefix("</r>").unwrap_or(tail);
    let next = if let Some(next) = tail.strip_prefix("</si>") {
        out.push('\n');
        next.strip_prefix("<si>").unwrap_or(next)
    } else {
        tail
    };
    let next = next.strip_prefix("<r>").unwrap_or(next);
    Some(next.strip_prefix("<t>").unwrap_or(next))
}

// Specialize the loop so other formats never check for Excel run boundaries.
// '<' and '&' are ASCII, so offsets delimit complete UTF-8 strings.
fn append_markup_inner<const SHARED_STRINGS: bool>(mut s: &str, out: &mut String) {
    let mut no_more_closers = false;
    while let Some(i) = s.bytes().position(|b| matches!(b, b'<' | b'&')) {
        // Adjacent tags have no text to append.
        if i > 0 {
            let (text, tail) = s.split_at(i);
            out.push_str(text);
            s = tail;
        }
        if SHARED_STRINGS {
            if let Some(next) = consume_shared_markup(s, out) {
                s = next;
                continue;
            }
        }
        if s.starts_with('&') {
            if let Some(semi) = s.bytes().take(10).position(|b| b == b';') {
                if let Some(c) = entity(&s[1..semi]) {
                    out.push(c);
                    s = &s[semi + 1..];
                    continue;
                }
            }
        } else if s.starts_with("<!--") {
            // A '>' inside a comment only closes it after two dashes.
            let Some(end) = memchr::memchr_iter(b'>', s.as_bytes())
                .find(|&end| s.as_bytes()[..end].ends_with(b"--"))
            else {
                return;
            };
            s = &s[end + 1..];
            continue;
        } else if s
            .as_bytes()
            .get(1)
            .is_some_and(|b| b.is_ascii_alphabetic() || matches!(b, b'/' | b'!' | b'?'))
        {
            // Skip plain Word and PowerPoint run and text tags without
            // searching for '>'. Their boundaries never split a word.
            let start = if s.as_bytes()[1] == b'/' { 2 } else { 1 };
            if matches!(
                &s.as_bytes()[start..],
                [b'w' | b'a', b':', b'r' | b't', b'>', ..]
            ) {
                s = &s[start + 4..];
                continue;
            }
            // Check only the relevant ASCII prefix, even if an HTML tag or
            // the surrounding text is mixed case or contains non-ASCII bytes.
            let end = match s.as_bytes()[1] {
                b's' | b'S' if starts_with_ignore_ascii_case(s, b"<script") => Some("</script"),
                b's' | b'S' if starts_with_ignore_ascii_case(s, b"<style") => Some("</style"),
                _ => None,
            };
            if let Some(end) = end {
                let Some(close) = memchr::memchr_iter(b'<', &s.as_bytes()[1..])
                    .map(|i| &s[i + 1..])
                    .find(|tail| starts_with_ignore_ascii_case(tail, end.as_bytes()))
                else {
                    return;
                };
                // Exact closing tags add no separator. Leave longer names
                // and incomplete tags to the regular parser.
                if close.as_bytes().get(end.len()) == Some(&b'>') {
                    s = &close[end.len() + 1..];
                    continue;
                }
                s = close;
            }
            if !no_more_closers {
                if let Some((tail, separator)) = split_tag(&s[1..]) {
                    if let Some(c) = separator {
                        out.push(c);
                    }
                    s = tail;
                    continue;
                }
                // An unterminated tag is text. Don't rescan the entire
                // remaining document for every subsequent '<'.
                no_more_closers = true;
            }
        }
        // Literal '<' (e.g. "a < b") or an unknown entity.
        out.push(s.as_bytes()[0] as char);
        s = &s[1..];
    }
    out.push_str(s);
}

fn starts_with_ignore_ascii_case(s: &str, prefix: &[u8]) -> bool {
    s.as_bytes()
        .get(..prefix.len())
        .is_some_and(|p| p.eq_ignore_ascii_case(prefix))
}

// Start just after '<'. Track the last namespace colon while looking for
// the end of the name. Only tags with a suffix need a separate '>' search.
fn split_tag(tag: &str) -> Option<(&str, Option<char>)> {
    let body = tag.trim_start_matches('/');
    let closing = body.len() != tag.len();
    let mut start = 0;
    for (i, byte) in body.bytes().enumerate() {
        match byte {
            b':' => start = i + 1,
            b'>' | b' ' | b'/' | b'\t' | b'\n' => {
                let rest = &body[i + 1..];
                let tail = if byte == b'>' {
                    rest
                } else {
                    rest.split_once('>')?.1
                };
                let local = &body.as_bytes()[start..i];
                return Some((tail, tag_separator(local, closing)));
            }
            _ => {}
        }
    }
    None
}

fn tag_separator(local: &[u8], closing: bool) -> Option<char> {
    match local {
        [b'p' | b'P'] if closing => Some('\n'),
        [b'c' | b'C' | b's' | b'S'] => Some(' '),
        [a, b] => match &[a.to_ascii_lowercase(), b.to_ascii_lowercase()] {
            b"br" if !closing => Some(' '),
            b"br" | b"li" | b"tr" | b"si" | b"td" | b"h1" | b"h2" | b"h3" | b"h4" if closing => {
                Some('\n')
            }
            _ => None,
        },
        [a, b, c] => match &[
            a.to_ascii_lowercase(),
            b.to_ascii_lowercase(),
            c.to_ascii_lowercase(),
        ] {
            b"tab" => Some(' '),
            b"div" | b"row" if closing => Some('\n'),
            _ => None,
        },
        _ => None,
    }
}

fn entity(ent: &str) -> Option<char> {
    match ent {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        // Common in saved web pages.
        "rsquo" => Some('\u{2019}'),
        "lsquo" => Some('\u{2018}'),
        "rdquo" => Some('\u{201d}'),
        "ldquo" => Some('\u{201c}'),
        "mdash" => Some('\u{2014}'),
        "ndash" => Some('\u{2013}'),
        "hellip" => Some('\u{2026}'),
        "copy" => Some('\u{a9}'),
        e if e.starts_with("#x") || e.starts_with("#X") => u32::from_str_radix(&e[2..], 16)
            .ok()
            .and_then(char::from_u32),
        e if e.starts_with('#') => e[1..].parse().ok().and_then(char::from_u32),
        _ => None,
    }
}

/// Good-enough RTF: drop control words and groups like fonttbl, keep text,
/// decode \'hh bytes and \uN unicode escapes.
pub(crate) fn strip_rtf(s: &str) -> String {
    let mut out = String::new();
    let b: Vec<char> = s.chars().collect();
    let mut i = 0;
    let mut depth = 0i32;
    let mut skip_depth: Option<i32> = None;
    let mut pending_bytes: Vec<u8> = Vec::new();
    // \'hh bytes are in the code page of the font they are set in, else the
    // document's. Always reading them as GB18030 turned TextEdit's \'e9 (é,
    // code page 1252) into nothing; reading every byte in the code page of
    // any Chinese font in the table did the same to a Western font beside it.
    let fallback = rtf_encoding(s);
    let fonts = rtf_font_encodings(s);
    let deff = rtf_number_after(s, "\\deff");
    let mut enc = deff.and_then(|f| fonts.get(&f).copied()).unwrap_or(fallback);
    // Font changes end with the group they were made in.
    let mut enc_stack: Vec<&'static encoding_rs::Encoding> = Vec::new();
    let flush = |pb: &mut Vec<u8>, out: &mut String, enc: &'static encoding_rs::Encoding| {
        if !pb.is_empty() {
            let (t, _) = enc.decode_without_bom_handling(pb);
            out.push_str(&t);
            pb.clear();
        }
    };
    while i < b.len() {
        let c = b[i];
        match c {
            '{' => {
                flush(&mut pending_bytes, &mut out, enc);
                enc_stack.push(enc);
                depth += 1;
                i += 1;
            }
            '}' => {
                flush(&mut pending_bytes, &mut out, enc);
                if let Some(e) = enc_stack.pop() {
                    enc = e;
                }
                if skip_depth == Some(depth) {
                    skip_depth = None;
                }
                depth -= 1;
                i += 1;
            }
            '\\' => {
                i += 1;
                if i >= b.len() {
                    break;
                }
                let n = b[i];
                if n == '\'' && i + 2 < b.len() {
                    let hex: String = b[i + 1..i + 3].iter().collect();
                    if let Ok(v) = u8::from_str_radix(&hex, 16) {
                        if skip_depth.is_none() {
                            pending_bytes.push(v);
                        }
                    }
                    i += 3;
                    continue;
                }
                flush(&mut pending_bytes, &mut out, enc);
                if n.is_ascii_alphabetic() {
                    let start = i;
                    while i < b.len() && b[i].is_ascii_alphabetic() {
                        i += 1;
                    }
                    let word: String = b[start..i].iter().collect();
                    let nstart = i;
                    if i < b.len() && (b[i] == '-' || b[i].is_ascii_digit()) {
                        i += 1;
                        while i < b.len() && b[i].is_ascii_digit() {
                            i += 1;
                        }
                    }
                    let num: Option<i32> = b[nstart..i].iter().collect::<String>().parse().ok();
                    if i < b.len() && b[i] == ' ' {
                        i += 1;
                    }
                    match word.as_str() {
                        "fonttbl" | "colortbl" | "stylesheet" | "info" | "pict" | "header" | "footer" => {
                            skip_depth.get_or_insert(depth);
                        }
                        "f" if skip_depth.is_none() => {
                            if let Some(e) = num.and_then(|f| fonts.get(&(f as u32)).copied()) {
                                enc = e;
                            } else {
                                enc = fallback;
                            }
                        }
                        "par" | "line" | "row" if skip_depth.is_none() => out.push('\n'),
                        "tab" | "cell" if skip_depth.is_none() => out.push(' '),
                        "u" if skip_depth.is_none() => {
                            if let Some(v) = num {
                                let v = if v < 0 { v + 65536 } else { v } as u32;
                                if let Some(ch) = char::from_u32(v) {
                                    out.push(ch);
                                }
                                // skip the fallback character
                                if i < b.len() && b[i] == '?' {
                                    i += 1;
                                } else if i + 3 < b.len() && b[i] == '\\' && b[i + 1] == '\'' {
                                    i += 4;
                                }
                            }
                        }
                        _ => {}
                    }
                } else {
                    if n == '*' {
                        skip_depth.get_or_insert(depth);
                    } else if skip_depth.is_none() && matches!(n, '\\' | '{' | '}') {
                        out.push(n);
                    }
                    i += 1;
                }
            }
            '\r' | '\n' => i += 1,
            _ => {
                flush(&mut pending_bytes, &mut out, enc);
                if skip_depth.is_none() {
                    out.push(c);
                }
                i += 1;
            }
        }
    }
    flush(&mut pending_bytes, &mut out, enc);
    out
}

/// The RTF header: the font table and code page are at the start.
fn rtf_head(s: &str) -> &str {
    let mut end = s.len().min(64 * 1024);
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn rtf_number_after(s: &str, key: &str) -> Option<u32> {
    let head = rtf_head(s);
    let i = head.find(key)? + key.len();
    let digits: String = head[i..].chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

/// Each font in the table whose charset names a code page: `\fN … \fcharsetM`.
fn rtf_font_encodings(s: &str) -> std::collections::HashMap<u32, &'static encoding_rs::Encoding> {
    use encoding_rs::*;
    let mut map = std::collections::HashMap::new();
    let head = rtf_head(s);
    let Some(start) = head.find("\\fonttbl") else { return map };
    let ansi = rtf_ansi_encoding(head);
    // Font entries end with ';'; the table ends where the next one does not start.
    for entry in head[start + 8..].split(';').take(512) {
        let Some((fi, _)) = entry.match_indices("\\f").find(|&(k, _)| entry[k + 2..].starts_with(|c: char| c.is_ascii_digit())) else { continue };
        let num: String = entry[fi + 2..].chars().take_while(|c| c.is_ascii_digit()).collect();
        let Ok(num) = num.parse::<u32>() else { continue };
        let cs = entry.find("\\fcharset").and_then(|k| {
            entry[k + 9..].chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse::<u32>().ok()
        });
        let enc = match cs {
            Some(134) => GB18030,
            Some(136) => BIG5,
            Some(128) => SHIFT_JIS,
            Some(129) => EUC_KR,
            Some(222) => WINDOWS_874,
            Some(238) => WINDOWS_1250,
            Some(204) => WINDOWS_1251,
            Some(161) => WINDOWS_1253,
            Some(162) => WINDOWS_1254,
            Some(177) => WINDOWS_1255,
            Some(178) => WINDOWS_1256,
            Some(186) => WINDOWS_1257,
            Some(163) => WINDOWS_1258,
            Some(77) => MACINTOSH,
            // ANSI or "default": the document's \ansicpg, when it names one.
            Some(0 | 1) => match ansi {
                Some(e) => e,
                None => continue,
            },
            _ => continue,
        };
        map.insert(num, enc);
    }
    map
}

/// The code page of an RTF file's \'hh bytes: `\ansicpgN`, or a Chinese,
/// Japanese or Korean font charset when the document uses one. GB18030 when
/// nothing says otherwise (Lumen's long-standing default).
fn rtf_encoding(s: &str) -> &'static encoding_rs::Encoding {
    use encoding_rs::*;
    let head = rtf_head(s);
    // A CJK font in the font table: its bytes are in that script's code page
    // even when \ansicpg says 1252 (Word writes both).
    for (cs, enc) in [("\\fcharset134", GB18030), ("\\fcharset136", BIG5), ("\\fcharset128", SHIFT_JIS), ("\\fcharset129", EUC_KR)] {
        if head.contains(cs) {
            return enc;
        }
    }
    match rtf_ansi_encoding(head) {
        Some(e) => e,
        None if head.contains("\\mac") && !head.contains("\\ansi") => MACINTOSH,
        None => GB18030,
    }
}

/// The code page `\ansicpgN` names, if Lumen knows it.
fn rtf_ansi_encoding(head: &str) -> Option<&'static encoding_rs::Encoding> {
    use encoding_rs::*;
    Some(match rtf_number_after(head, "\\ansicpg")? {
        936 | 54936 | 20936 => GB18030,
        950 => BIG5,
        932 => SHIFT_JIS,
        949 => EUC_KR,
        874 => WINDOWS_874,
        1250 => WINDOWS_1250,
        1251 => WINDOWS_1251,
        1252 => WINDOWS_1252,
        1253 => WINDOWS_1253,
        1254 => WINDOWS_1254,
        1255 => WINDOWS_1255,
        1256 => WINDOWS_1256,
        1257 => WINDOWS_1257,
        1258 => WINDOWS_1258,
        10000 => MACINTOSH,
        _ => return None,
    })
}

/// Collapse whitespace and controls, then cap the length in NFC characters.
pub(crate) fn normalize(s: &str) -> String {
    let mut out = if s.is_ascii() {
        normalize_ascii(s)
    } else {
        normalize_unicode(s)
    };
    // A final separator counts against the cap even though it is trimmed.
    if out.ends_with(' ') {
        out.pop();
    }
    // Batches are budgeted by text length. Don't retain a large allocation
    // for a mostly blank document while it waits for the next write.
    if out.capacity() > out.len() + 1024 {
        out.shrink_to_fit();
    }
    out
}

// Replace ASCII separators eight bytes at a time. Only repeated separators
// shorten a block, so single tabs and newlines need no individual copies.
fn normalize_ascii(s: &str) -> String {
    const ONES: u64 = 0x0101_0101_0101_0101;
    const HIGH: u64 = 0x80 * ONES;
    // Allow the last full block to straddle the character limit.
    let mut out = vec![0; s.len().min(MAX_TEXT_CHARS + 7)];
    let mut written = 0;
    let mut previous = 0x80; // Discard leading separators.
    let (blocks, tail) = s.as_bytes().as_chunks::<8>();
    for &bytes in blocks {
        if written >= MAX_TEXT_CHARS {
            break;
        }
        // ASCII bytes are at most 127. Adding 95 sets the high bit for
        // bytes above space, adding 1 for DEL. Neither carries across bytes.
        let word = u64::from_le_bytes(bytes);
        let separators = (!(word + 95 * ONES) | (word + ONES)) & HIGH;
        let repeated = separators & ((separators << 8) | previous);
        previous = separators >> 56;
        if repeated == HIGH {
            continue;
        }
        // Expand each separator bit to a byte mask and replace it with 0x20.
        let mask = (separators >> 7) * 255;
        let mut clean = (word & !mask) | (separators >> 2);

        // Delete runs from right to left so earlier byte positions stay
        // valid. A full block of repeats was skipped above, so each shift
        // is at most 56 bits. The next write overwrites any unused bytes.
        let mut first = repeated & !(repeated << 8);
        let mut last = repeated & !(repeated >> 8);
        let mut len = 8;
        while first != 0 {
            let shift = first.leading_zeros() - last.leading_zeros() + 8;
            let keep = (1u64 << (56 - first.leading_zeros())) - 1;
            clean = (clean & keep) | ((clean >> shift) & !keep);
            first &= keep;
            last &= keep;
            len -= shift as usize / 8;
        }
        out[written..written + 8].copy_from_slice(&clean.to_le_bytes());
        written += len;
    }

    out.truncate(written.min(MAX_TEXT_CHARS));
    for &b in tail {
        if out.len() == MAX_TEXT_CHARS {
            break;
        }
        if b.is_ascii_graphic() {
            out.push(b);
        } else if out.last().is_some_and(|&c| c != b' ') {
            out.push(b' ');
        }
    }
    String::from_utf8(out).expect("folding ASCII separators preserves ASCII")
}

fn normalize_unicode(mut s: &str) -> String {
    let mut out = String::with_capacity(s.len().min(MAX_TEXT_CHARS * 3));
    let mut left = MAX_TEXT_CHARS;
    while let Some((rest, budget)) = copy_plain_prefix(&mut out, s, left) {
        if let Some((tail, remaining)) = copy_accents(&mut out, rest, budget) {
            if remaining == 0 {
                break;
            }
            s = tail;
            left = remaining;
            continue;
        }
        // Look past up to three marks for a plain starter. Require a
        // short plain run so densely marked text still streams through
        // the normalizer just once.
        let boundary = rest
            .char_indices()
            .skip(1)
            .take(4)
            .find(|&(_, c)| plain_char(c))
            .filter(|&(i, _)| rest[i..].chars().take(4).all(plain_char));
        let Some((end, _)) = boundary else {
            append_normalized(&mut out, rest, budget);
            break;
        };
        // Count the emitted scalars, since this slice can expand,
        // compose or lose repeated separators.
        let before = out.len();
        append_normalized(&mut out, &rest[..end], budget);
        left = budget - out[before..].chars().count();
        if left == 0 {
            break;
        }
        s = &rest[end..];
    }
    out
}

// Keep the common copy loop separate from handling complex sequences.
// Return the uncommitted suffix (including its starter) and the number
// of NFC characters that can still be written, or None when finished.
#[inline(never)]
fn copy_plain_prefix<'a>(
    out: &mut String,
    s: &'a str,
    mut left: usize,
) -> Option<(&'a str, usize)> {
    use unicode_normalization::char::compose;

    let mut start = 0;
    let mut space = out.is_empty() || out.ends_with(' ');
    let mut chars = s.char_indices();
    while let Some((i, c)) = chars.next() {
        if let Some(separator) = plain_separator(c) {
            // A following starter confirms the last slot cannot change.
            if left == 0 {
                out.push_str(&s[start..i]);
                return None;
            }
            if !separator {
                space = false;
                left -= 1;
                continue;
            }
            // Keep single ASCII spaces inside the pending slice. Copy it
            // only when a separator needs replacing or dropping.
            if space || c != ' ' {
                out.push_str(&s[start..i]);
                start = i + c.len_utf8();
                if space {
                    continue;
                }
                out.push(' ');
            }
            space = true;
            left -= 1;
            continue;
        }

        // A separator ends a run. Otherwise its last starter may still
        // compose, including when it occupied the last slot under the cap.
        if space {
            out.push_str(&s[start..i]);
            return (left != 0).then_some((&s[i..], left));
        }
        // A direct composition always leaves a plain starter or EOF next,
        // so the pending slice here contains at least one scalar.
        let (base_start, base) = s[..i].char_indices().next_back().unwrap();
        out.push_str(&s[start..base_start]);
        // Another mark may reorder the first. Check the boundary before
        // composing, including after an optional Hangul final consonant.
        let mut following = chars.as_str().chars();
        let joined = match following.next() {
            Some(t @ '\u{11a8}'..='\u{11c2}') if following.next().is_none_or(plain_char) => {
                chars.next();
                compose(base, c).and_then(|lv| compose(lv, t))
            }
            next if next.is_none_or(plain_char) => compose(base, c),
            _ => None,
        };
        if let Some(joined) = joined {
            out.push(joined);
            start = chars.offset();
            continue;
        }
        return Some((&s[base_start..], left + 1));
    }
    out.push_str(&s[start..]);
    None
}

// Non-starters with no canonical decomposition. Test both properties for
// the whole range so ordering the marks after an ASCII letter gives NFD.
const SIMPLE_ACCENTS: std::ops::RangeInclusive<char> = '\u{300}'..='\u{33f}';

// Every UTF-8 sequence starting with 0xCC is one of these 64 marks.
// Cache the library's classes so they stay in sync with NFC composition.
static ACCENTS: std::sync::LazyLock<[(char, u8); 64]> = std::sync::LazyLock::new(|| {
    let mut accents = SIMPLE_ACCENTS;
    std::array::from_fn(|_| {
        let mark = accents.next().unwrap();
        (
            mark,
            unicode_normalization::char::canonical_combining_class(mark),
        )
    })
});

// The copy loop returns the uncommitted starter with at least one slot.
// Leave the entire sequence untouched if it needs the general NFC path.
fn copy_accents<'a>(out: &mut String, rest: &'a str, budget: usize) -> Option<(&'a str, usize)> {
    use unicode_normalization::char::compose;

    let (&base, mut bytes) = rest.as_bytes().split_first()?;
    if !base.is_ascii_alphabetic() || !matches!(bytes, [0xcc, _, 0xcc, ..]) {
        return None;
    }

    // Valid UTF-8 guarantees a continuation byte for each 0xCC.
    // Its low six bits index U+0300..=U+033F in order.
    let mut marks = [('\0', 0); 4];
    let mut len = 0;
    let accents = &*ACCENTS;
    while let [0xcc, low, tail @ ..] = bytes {
        if len == marks.len() {
            return None;
        }
        let (mark, class) = accents[usize::from(low & 0x3f)];
        // Stable insertion keeps equal classes in their original order.
        let mut i = len;
        while i > 0 && marks[i - 1].1 > class {
            marks[i] = marks[i - 1];
            i -= 1;
        }
        marks[i] = (mark, class);
        len += 1;
        bytes = tail;
    }
    let tail = &rest[rest.len() - bytes.len()..];
    if tail.chars().next().is_some_and(|c| !plain_char(c)) {
        return None;
    }

    // Keep unjoined marks at the front. Even if the first mark stays
    // separate, a later mark of a higher class can still join.
    let marks = &mut marks[..len];
    let mut starter = char::from(base);
    let mut blocked = 0;
    let mut kept = 0;
    for i in 0..marks.len() {
        let (mark, class) = marks[i];
        if class > blocked {
            if let Some(joined) = compose(starter, mark) {
                starter = joined;
                continue;
            }
        }
        marks[kept] = (mark, class);
        kept += 1;
        blocked = class;
    }

    // A later mark can change the starter even when only one slot remains.
    out.push(starter);
    let emit = kept.min(budget - 1);
    for &(mark, _) in &marks[..emit] {
        out.push(mark);
    }
    Some((tail, budget - 1 - emit))
}

fn append_normalized(out: &mut String, rest: &str, left: usize) {
    use unicode_normalization::{is_nfc_quick, IsNormalized, UnicodeNormalization};
    let clean = |c: char| {
        if c.is_ascii() {
            clean_latin1(c)
        } else if c.is_whitespace() || c.is_control() || c == '\u{fffd}' {
            ' '
        } else {
            c
        }
    };
    let last_space = out.is_empty() || out.ends_with(' ');
    // A short sample can request composition, but only the full check can skip it.
    let needs_nfc = rest.len() > 4096 && is_nfc_quick(rest.chars().take(128)) != IsNormalized::Yes;
    if needs_nfc || is_nfc_quick(rest.chars()) != IsNormalized::Yes {
        // Precompose before counting, without an uncapped intermediate string.
        out.extend(collapse(rest.nfc().map(clean), last_space).take(left));
    } else {
        out.extend(collapse(rest.chars().map(clean), last_space).take(left));
    }
}

// Every recognized scalar is NFC_Quick_Check=Yes with combining class 0.
fn plain_char(c: char) -> bool {
    plain_separator(c).is_some()
}

// None requires normalization. Keep Latin text and common combining
// marks on a direct path, and look up the remaining BMP characters.
#[inline]
fn plain_separator(c: char) -> Option<bool> {
    if c < '\u{380}' {
        return (c <= '\u{2ff}').then_some(clean_latin1(c) == ' ');
    }
    let i = c as usize;
    let Some(&block) = PLAIN_BMP.index.get(i / BLOCK_LEN) else {
        // Pictographs through CJK Extension B form one continuous run of
        // NFC starters. Recheck the entire range on Unicode updates.
        return ('\u{1f300}'..='\u{2a6df}').contains(&c).then_some(false);
    };
    PLAIN_BMP.blocks[usize::from(block & 0xf)][i % BLOCK_LEN]
}

// Share uniform blocks across the Basic Multilingual Plane. Four bits
// suffice for a block index. The table occupies 2.5 KiB and is built at
// compile time, where adding too many mixed blocks fails bounds checking.
const BLOCK_LEN: usize = 128;
struct PlainBmp {
    index: [u8; 65536 / BLOCK_LEN],
    blocks: [[Option<bool>; BLOCK_LEN]; 16],
}

static PLAIN_BMP: PlainBmp = {
    let mut table = PlainBmp {
        index: [0; 65536 / BLOCK_LEN],
        blocks: [[None; BLOCK_LEN]; 16],
    };
    table.blocks[1] = [Some(false); BLOCK_LEN];
    let mut next = 2;
    let mut page = 0;
    while page < table.index.len() {
        let mut block = [None; BLOCK_LEN];
        let mut all_text = true;
        let mut any_known = false;
        let mut i = 0;
        while i < BLOCK_LEN {
            if let Some(c) = char::from_u32((page * BLOCK_LEN + i) as u32) {
                block[i] = bmp_separator(c);
            }
            all_text = all_text && matches!(block[i], Some(false));
            any_known = any_known || block[i].is_some();
            i += 1;
        }
        if all_text {
            table.index[page] = 1;
        } else if any_known {
            table.blocks[next] = block;
            table.index[page] = next as u8;
            next += 1;
        }
        page += 1;
    }
    table
};

const fn bmp_separator(c: char) -> Option<bool> {
    match c {
        '\u{2002}'..='\u{200a}' | '\u{2028}'..='\u{2029}' | '\u{202f}' | '\u{205f}'
        | '\u{3000}' | '\u{fffd}' => Some(true),
        '\u{386}' | '\u{388}'..='\u{482}' // U+0387 normalizes to a middle dot
        | '\u{48a}'..='\u{52f}' // Cyrillic after the combining marks
        | '\u{1100}'..='\u{1112}' // Leading Hangul consonants
        | '\u{1e00}'..='\u{1eff}' // Latin Extended Additional
        | '\u{1f00}'..='\u{1f70}' | '\u{1f80}'..='\u{1fba}' // Greek Extended, skipping oxia forms
        | '\u{200b}'..='\u{2027}' // Join controls, direction marks, dashes and quotes
        | '\u{2600}'..='\u{27bf}' // Symbols and dingbats
        | '\u{3001}'..='\u{3029}' // Ideographic punctuation, excluding tone marks
        | '\u{3030}'..='\u{3096}' // Hiragana, excluding combining voicing marks
        | '\u{309b}'..='\u{9fff}' // Katakana and Han
        | '\u{ac00}'..='\u{d7a3}' // Hangul syllables
        | '\u{fe00}'..='\u{fe0f}' // Variation selectors
        | '\u{ff01}'..='\u{ff5e}' // Fullwidth ASCII
        | '\u{ff61}'..='\u{ff9f}' => Some(false), // Halfwidth kana stay halfwidth in NFC
        _ => None,
    }
}

fn clean_latin1(c: char) -> char {
    match c {
        '\0'..=' ' | '\x7f'..='\u{a0}' => ' ',
        _ => c,
    }
}

fn collapse(chars: impl Iterator<Item = char>, mut last_space: bool) -> impl Iterator<Item = char> {
    chars.filter(move |&c| {
        let repeated = last_space && c == ' ';
        last_space = c == ' ';
        !repeated
    })
}

/// A short excerpt of `body` around the first of `terms` it contains, for the
/// result row: "…合同期限为 三年，自 2024 年…".
pub fn snippet(body: &str, terms: &[String], radius: usize) -> Option<String> {
    // Lowercasing can change byte offsets for a few characters (İ grows,
    // the Kelvin sign shrinks). Only search the lowercased text when every
    // character keeps its length, so its offsets are the body's: equal total
    // lengths are not enough and sliced the body mid-character.
    let folded = body.chars().all(|c| c.to_lowercase().map(char::len_utf8).sum::<usize>() == c.len_utf8());
    let lower = if folded { body.to_lowercase() } else { String::new() };
    let hay = if folded { lower.as_str() } else { body };
    let (pos, len) = terms
        .iter()
        .filter(|t| !t.is_empty())
        .filter_map(|t| {
            let needle = if folded { t.to_lowercase() } else { t.clone() };
            hay.find(&needle).map(|p| (p, needle.len()))
        })
        .min_by_key(|(p, _)| *p)?;
    let start = body[..pos].char_indices().rev().nth(radius.saturating_sub(1)).map(|(i, _)| i).unwrap_or(0);
    let end_from = pos + len;
    let end = body[end_from..].char_indices().nth(radius * 2).map(|(i, _)| end_from + i).unwrap_or(body.len());
    let mut s = String::new();
    if start > 0 {
        s.push('…');
    }
    s.push_str(body[start..end].trim());
    if end < body.len() {
        s.push('…');
    }
    Some(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_separator_pairs_at_every_block_offset() {
        let mut bytes = [b'x'; 18];
        for a in 0..=127 {
            bytes[8] = a;
            for b in 0..=127 {
                bytes[9] = b;
                let text = std::str::from_utf8(&bytes).unwrap();
                for skip in 0..8 {
                    let input = &text[skip..];
                    let expected = input
                        .split(|c: char| c.is_ascii_control() || c == ' ')
                        .filter(|word| !word.is_empty())
                        .collect::<Vec<_>>()
                        .join(" ");
                    assert_eq!(normalize(input), expected, "{input:?}");
                }
            }
        }
    }

    #[test]
    fn ascii_separator_runs_compact_in_every_order() {
        // Include the preceding block's last byte and a partial tail.
        let mut bytes = [b'x'; 17];
        for mut pattern in 0..3usize.pow(10) {
            for b in &mut bytes[7..] {
                *b = b"z \t"[pattern % 3];
                pattern /= 3;
            }
            let input = std::str::from_utf8(&bytes).unwrap();
            let expected = input.split_ascii_whitespace().collect::<Vec<_>>().join(" ");
            assert_eq!(normalize(input), expected, "{input:?}");
        }
    }

    #[test]
    fn plain_character_ranges_preserve_nfc_and_separator_rules() {
        use unicode_normalization::{char::canonical_combining_class, is_nfc_quick, IsNormalized};
        for c in '\u{380}'..='\u{ffff}' {
            assert_eq!(plain_separator(c), bmp_separator(c), "{c:?}");
        }
        let plain: String = ('\0'..=char::MAX).filter(|&c| plain_char(c)).collect();
        assert_eq!(is_nfc_quick(plain.chars()), IsNormalized::Yes);
        for c in plain.chars() {
            assert_eq!(canonical_combining_class(c), 0, "{c:?}");
            assert_eq!(
                plain_separator(c),
                Some(c.is_whitespace() || c.is_control() || c == '\u{fffd}'),
                "{c:?}"
            );
        }
    }

    #[test]
    fn mixed_scripts_copy_only_nfc_starters() {
        let text = "Άρθρο Ἀθήνα ᾠδή Қазақ тілі 𠮷田 ﾌﾟﾛｼﾞｪｸﾄ";
        let mut out = String::new();
        assert_eq!(
            copy_plain_prefix(&mut out, text, text.chars().count()),
            None
        );
        assert_eq!(out, text);

        for c in ['\u{1f300}', '\u{1fb00}', '\u{20000}', '\u{2a6df}'] {
            assert_eq!(plain_separator(c), Some(false), "{c:?}");
        }
        for c in [
            '\u{387}',
            '\u{483}',
            '\u{1f71}',
            '\u{1fbb}',
            '\u{3099}',
            '\u{2a6e0}',
            '\u{2f800}',
        ] {
            assert_eq!(plain_separator(c), None, "{c:?}");
        }
    }

    #[test]
    fn decomposed_hangul_syllables_stay_in_the_copy_loop() {
        use unicode_normalization::UnicodeNormalization;

        // Each group starts with an LV syllable, followed by all 27 finals.
        let expected: String = ('\u{ac00}'..='\u{d7a3}').collect();
        let input: String = expected.nfd().collect();
        let mut out = String::new();
        assert_eq!(copy_plain_prefix(&mut out, &input, MAX_TEXT_CHARS), None);
        assert_eq!(out, expected);
    }

    #[test]
    fn accent_bytes_match_the_cached_marks_and_stop_at_boundaries() {
        use unicode_normalization::char::canonical_combining_class;

        for (index, &(mark, class)) in ACCENTS.iter().enumerate() {
            assert_eq!(
                mark.encode_utf8(&mut [0; 4]).as_bytes(),
                [0xcc, 0x80 + index as u8]
            );
            assert_eq!(class, canonical_combining_class(mark));
        }
        for input in [
            "a\u{2ff}\u{300}",
            "a\u{300}",
            "a\u{33f}\u{340}",
            "a\u{300}\u{33f}\u{340}",
            "a\u{300}\u{33f}\u{1ab0}",
            "a\u{300}\u{33f}\u{300}\u{33f}\u{300}",
        ] {
            let mut out = String::from("prefix ");
            assert_eq!(copy_accents(&mut out, input, 2), None, "{input:?}");
            assert_eq!(out, "prefix ");
        }
    }

    #[test]
    fn two_accents_match_full_nfc_for_each_class_and_order() {
        use unicode_normalization::{char::canonical_combining_class, UnicodeNormalization};

        for a in SIMPLE_ACCENTS {
            assert_ne!(canonical_combining_class(a), 0);
            assert!(std::iter::once(a).nfd().eq([a]));
            for b in SIMPLE_ACCENTS {
                for base in ['A', 'a', 'e', 'o'] {
                    let input = format!("{base}{a}{b}中{base}{b}{a}");
                    assert_eq!(
                        normalize(&input),
                        input.nfc().collect::<String>(),
                        "{input:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn accents_commit_only_a_complete_sequence_within_budget() {
        for (input, budget, expected, tail, remaining) in [
            ("A\u{30a}\u{301}", 1, "Ǻ", "", 0),
            ("e\u{302}\u{323}中", 2, "ệ", "中", 1),
            ("a\u{301}\u{323}\t", 1, "ạ", "\t", 0),
            ("a\u{301}\u{323}か", 3, "ạ\u{301}", "か", 1),
            ("a\u{301}\u{315}\u{323}中", 2, "ạ\u{301}", "中", 0),
            // A retained grave blocks an acute of the same class.
            ("A\u{30a}\u{300}\u{301}", 4, "Å\u{300}\u{301}", "", 1),
            ("A\u{30a}\u{301}\u{300}", 2, "Ǻ\u{300}", "", 0),
            // A lower class doesn't block composition, even in the last slot.
            ("a\u{323}\u{316}\u{302}\t", 1, "ậ", "\t", 0),
            ("a\u{323}\u{316}\u{302}가", 3, "ậ\u{316}", "가", 1),
            ("a\u{327}\u{301}", 1, "á", "", 0),
            ("a\u{327}\u{301}\u{315}!", 4, "á\u{327}\u{315}", "!", 1),
            ("A\u{305}\u{301}", 3, "A\u{305}\u{301}", "", 0),
            // The fourth mark sorts first and changes the last available slot.
            ("a\u{301}\u{315}\u{323}\u{328}中", 1, "ą", "中", 0),
            ("a\u{301}\u{315}\u{323}\u{328}", 3, "ą\u{323}\u{301}", "", 0),
        ] {
            let mut out = String::from("文 ");
            assert_eq!(
                copy_accents(&mut out, input, budget),
                Some((tail, remaining))
            );
            assert_eq!(out, format!("文 {expected}"));
        }
        for input in [
            "á\u{323}\u{315}",                      // precomposed starter
            "a\u{301}\u{315}\u{323}\u{316}\u{328}", // fifth mark changes the order
            "a\u{327}\u{301}\u{315}\u{316}\u{344}",
            "A\u{344}\u{323}", // decomposable mark
            "A\u{30a}\u{301}\u{344}",
            "a\u{301}\u{34f}", // combining grapheme joiner
        ] {
            let mut out = String::from("文 ");
            assert_eq!(copy_accents(&mut out, input, 1), None);
            assert_eq!(out, "文 ");
        }
    }

    #[test]
    fn three_accents_match_full_nfc_across_classes_and_boundaries() {
        use unicode_normalization::UnicodeNormalization;

        let marks = [
            '\u{300}', '\u{301}', '\u{302}', '\u{30a}', '\u{315}', '\u{316}', '\u{31b}', '\u{323}',
            '\u{327}', '\u{334}',
        ];
        for a in marks {
            for b in marks {
                for c in marks {
                    let input = format!("A{a}{b}{c}한a{b}{c}{a}o{c}{a}{b}か\u{3099}");
                    assert_eq!(
                        normalize(&input),
                        input.nfc().collect::<String>(),
                        "{input:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn four_accents_match_nfc_at_each_output_limit() {
        use unicode_normalization::UnicodeNormalization;

        let marks = [
            '\u{301}', '\u{305}', '\u{315}', '\u{316}', '\u{323}', '\u{328}',
        ];
        for a in marks {
            for b in marks {
                for c in marks {
                    for d in marks {
                        let input = format!("a{a}{b}{c}{d}");
                        let expected: String = input.nfc().collect();
                        let full = format!("{input}文");
                        for budget in 1..=6 {
                            let mut out = String::new();
                            let want: String = expected.chars().take(budget).collect();
                            assert_eq!(
                                copy_accents(&mut out, &full, budget),
                                Some(("文", budget - want.chars().count()))
                            );
                            assert_eq!(out, want, "{input:?}, budget={budget}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn copied_runs_match_full_nfc_and_whitespace_cleanup() {
        use unicode_normalization::UnicodeNormalization;

        let parts = [
            "",
            "a",
            " ",
            "\0\t",
            " A ",
            "\x7f",
            "　",
            "中",
            "e\u{301}",
            "\u{323}",
            "か",
            "\u{3099}",
            "가",
            "\u{11a8}",
            "📝",
            "\u{fffd}",
            "text",
            "　 文 字 ",
            "a\u{301}\u{323}",
            "A\u{30a}\u{301}",
            "\u{212b}",
            "\u{fb1d}",
            "\u{2028}",
            "\u{1100}\u{1161}\u{11a8}",
            "\u{1100}",
            "\u{1161}",
            "\u{1112}\u{1175}\u{11c2}",
            "ŁộΏЙ",
            "\u{2009}\u{202f}\u{205f}",
            "✈\u{fe0f}",
            "🧑\u{200d}💻",
            "  \t  ",
        ];
        for a in parts {
            for b in parts {
                for c in parts {
                    let input = [a, b, c].concat();
                    let clean: String = input
                        .nfc()
                        .map(|c| {
                            if c.is_control() || c == '\u{fffd}' {
                                ' '
                            } else {
                                c
                            }
                        })
                        .collect();
                    let expected = clean.split_whitespace().collect::<Vec<_>>().join(" ");
                    assert_eq!(normalize(&input), expected, "{input:?}");
                }
            }
        }
    }

    #[test]
    fn latin_combinations_match_full_nfc() {
        use unicode_normalization::UnicodeNormalization;

        for base in ('A'..='Z').chain('a'..='z') {
            for mark in '\u{300}'..='\u{36f}' {
                let input = format!("{base}{mark}中{base}{mark}");
                assert_eq!(
                    normalize(&input),
                    input.nfc().collect::<String>(),
                    "{input:?}"
                );
            }
        }
    }

    #[test]
    fn failed_extraction_remains_pending_but_empty_text_is_cached() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("retry.txt");
        std::fs::write(&path, "retry").unwrap();
        std::fs::File::open(&path).unwrap().sync_all().unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let file = crate::index::NewFile::from_path(&path, crate::Kind::Document, &path.metadata().unwrap()).unwrap();
        index.insert_files(&[file]).unwrap();
        let mut conn = index.writer().unwrap();
        for failed in [true, false] {
            let version = conn.query_row("SELECT id, path, size, mtime, cloud, stamp FROM files", [], Version::from_row).unwrap();
            let read = Extraction::Read { text: None, failed, by_ocr: false };
            write(&mut conn, &[(version, read)], &index.ocr_enabled).unwrap();
            let rows: i64 = conn.query_row("SELECT count(*) FROM content", [], |r| r.get(0)).unwrap();
            assert_eq!(rows, if failed { 0 } else { 1 });
        }
    }

    #[test]
    fn duplicate_successful_ocr_completion_keeps_the_first_indexed_text() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("receipt.jpg");
        std::fs::write(&path, b"image").unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let file = crate::index::NewFile::from_path(&path, crate::Kind::Image, &path.metadata().unwrap()).unwrap();
        index.insert_files(&[file]).unwrap();
        let mut conn = index.writer().unwrap();
        let version = conn.query_row("SELECT id, path, size, mtime, cloud, stamp FROM files", [], Version::from_row).unwrap();
        write(
            &mut conn,
            &[ (
                version,
                Extraction::Read { text: Some("中文识别第一份".into()), failed: false, by_ocr: true },
            ) ],
            &index.ocr_enabled,
        )
        .unwrap();
        let version = conn.query_row("SELECT id, path, size, mtime, cloud, stamp FROM files", [], Version::from_row).unwrap();
        write(
            &mut conn,
            &[ (
                version,
                Extraction::Read { text: Some("中文识别重复结果".into()), failed: false, by_ocr: true },
            ) ],
            &index.ocr_enabled,
        )
        .unwrap();
        assert_eq!(index.content(1).unwrap().as_deref(), Some("中文识别第一份"));
        assert_eq!(conn.query_row("SELECT count(*) FROM content_fts", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        conn.execute("INSERT INTO vectors(id, mtime, size, model, vec) SELECT id, mtime, size, 1, x'01' FROM files", []).unwrap();
        drop(conn);
        index.set_ocr_enabled(false).unwrap();
        assert!(!index.ocr_enabled());
        assert_eq!(index.content(1).unwrap(), None);
        assert_eq!(index.conn().query_row("SELECT count(*) FROM vectors", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        let path = index.path().to_path_buf();
        drop(index);
        let reopened = Index::open(path).unwrap();
        assert!(!reopened.ocr_enabled());
        reopened.set_ocr_enabled(true).unwrap();
        assert!(reopened.ocr_enabled());
    }

    #[test]
    fn text_read_before_a_reset_never_lands_on_a_new_file_with_the_same_id() {
        // A reading pass (or a watcher that did not stop in time) holds text
        // it read for row 1; meanwhile the index is reset and scanned again,
        // and row 1 is now another file. Its words used to be written there.
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("i.db")).unwrap();
        let mk = |p: &str| crate::index::NewFile {
            path: p.into(),
            name: Path::new(p).file_name().unwrap().to_string_lossy().into(),
            name_py: String::new(),
            parent: "/h".into(),
            ext: "txt".into(),
            kind: crate::Kind::Document,
            size: 5,
            mtime: 100,
            ctime: 100,
            cloud: false,
        };
        index.insert_files(&[mk("/h/old.txt")]).unwrap();
        let id: i64 = index.conn().query_row("SELECT id FROM files", [], |r| r.get(0)).unwrap();
        let version = Version { id, path: "/h/old.txt".into(), size: 5, mtime: 100, cloud: false, stamp: vec![1] };
        index.reset().unwrap();
        index.insert_files(&[mk("/h/new.txt")]).unwrap();
        let id2: i64 = index.conn().query_row("SELECT id FROM files", [], |r| r.get(0)).unwrap();
        assert_eq!(id, id2, "ids restart after a reset");
        let mut conn = index.writer().unwrap();
        let read = Extraction::Read { text: Some("secret words".into()), failed: false, by_ocr: false };
        write(&mut conn, &[(version, read)], &index.ocr_enabled).unwrap();
        assert_eq!(index.content(id2).unwrap().unwrap_or_default(), "");
    }

    #[test]
    fn text_read_by_an_older_lumen_gets_precomposed_once() {
        // 0.8.1 stored a document's words as written: a Mac document holding
        // decomposed Hangul or accents kept them so, and the file is not read
        // again until it changes, so typed (precomposed) words never found
        // it. The first background pass after the upgrade fixes the stored
        // text and its index, keeping the row's history and vector.
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        let nfd = "\u{1112}\u{1161}\u{11ab}\u{1100}\u{1173}\u{11af} \u{1106}\u{116e}\u{11ab}\u{1109}\u{1165} Cre\u{301}me";
        std::fs::write(home.join("notes.txt"), nfd).unwrap();
        let index = Index::open(dir.path().join("i.db")).unwrap();
        let cfg = crate::Config { roots: vec![home.clone()], ..Default::default() };
        crate::scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        let hits = |q: &str| {
            index.search(&crate::SearchRequest { query: q.into(), limit: 5, ..Default::default() }).unwrap().hits.len()
        };
        assert_eq!(hits("\u{bb38}\u{c11c}"), 1);
        // Make it look like 0.8.1 left it.
        {
            let conn = index.writer().unwrap();
            conn.execute("UPDATE content SET body = ?1", [nfd]).unwrap();
            conn.execute("DELETE FROM content_fts", []).unwrap();
            conn.execute("INSERT INTO content_fts(rowid, toks) SELECT id, ?1 FROM content", [crate::cjk::index_text(nfd)]).unwrap();
            conn.execute("DELETE FROM meta WHERE key LIKE 'nfc_text%'", []).unwrap();
            conn.execute("INSERT INTO opens(id, count, last) SELECT id, 4, 1 FROM files", []).unwrap();
            conn.execute("INSERT INTO vectors(id, mtime, size, model, vec) SELECT id, mtime, size, 1, x'01' FROM files", []).unwrap();
        }
        assert_eq!(hits("\u{bb38}\u{c11c}"), 0, "set-up: old text is decomposed");
        // A pass cut short leaves the rest for the next one.
        let r = index_content(&index, Arc::new(AtomicBool::new(true)), |_| {}).unwrap();
        assert!(r.cancelled);
        let r = index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert_eq!(r.read, 0, "fixed in place, not read again");
        assert_eq!(hits("\u{bb38}\u{c11c}"), 1, "typed Hangul finds the old text");
        assert_eq!(hits("\"\u{d55c}\u{ae00} \u{bb38}\u{c11c}\""), 1);
        assert_eq!(hits("cr\u{e8}me"), 1);
        let conn = index.conn();
        let one = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(one("SELECT count(*) FROM content"), 1);
        assert_eq!(one("SELECT count FROM opens"), 4);
        assert_eq!(one("SELECT count(*) FROM vectors"), 1);
        drop(conn);
        // Idempotent.
        index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert_eq!(hits("\u{bb38}\u{c11c}"), 1);
    }

    #[test]
    fn watcher_reads_a_capped_batch_and_asks_for_the_rest() {
        // A big folder of old documents moved in: the watcher reads the
        // first WATCHER_MAX_JOBS and says more are left; the rest are the
        // next background pass's.
        let dir = tempfile::tempdir().unwrap();
        let moved = dir.path().join("home/Archive");
        std::fs::create_dir_all(&moved).unwrap();
        let old = std::time::SystemTime::now() - Duration::from_secs(400 * 86_400);
        for i in 0..=WATCHER_MAX_JOBS {
            let p = moved.join(format!("note{i}.txt"));
            std::fs::write(&p, format!("archived note {i}")).unwrap();
            std::fs::File::options().write(true).open(&p).unwrap().set_modified(old).unwrap();
        }
        let index = Index::open(dir.path().join("i.db")).unwrap();
        let cfg = crate::Config { roots: vec![dir.path().join("home")], ..Default::default() };
        let mut conn = index.writer().unwrap();
        let (n, _) =
            crate::scanner::apply_paths(&mut conn, std::slice::from_ref(&moved), &cfg.filter(), &cfg.effective_roots()).unwrap();
        assert_eq!(n, WATCHER_MAX_JOBS + 1);
        let stop = Arc::new(AtomicBool::new(false));
        let (r, _) = index_pending(
            &mut conn,
            &stop,
            &index.content_search,
            &index.ocr_enabled,
            false,
            None,
            |_| {},
        )
        .unwrap();
        assert_eq!(r.read, WATCHER_MAX_JOBS as u64);
        assert!(r.left, "the rest must be handed to a background pass");
        // The next live batch does not pick them up (they are old)...
        let (r, _) = index_pending(
            &mut conn,
            &stop,
            &index.content_search,
            &index.ocr_enabled,
            false,
            None,
            |_| {},
        )
        .unwrap();
        assert_eq!((r.read, r.left), (0, false));
        // ...the background pass does.
        let r = index_content(&index, stop, |_| {}).unwrap();
        assert_eq!((r.read, r.left), (1, false));
    }

    #[test]
    fn capped_live_queue_reserves_an_ocr_slot_after_many_documents() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let conn = index.conn();
        conn.execute(
            "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < ?1)
             INSERT INTO files(id, path, name, parent, ext, kind, size, mtime, ctime,
                               first_gen, seen_gen, changed_gen, stamp)
             SELECT i, '/' || i, i, '/', 'txt', 1, 1, ?2, 1, 1, 1, 1, x'01' FROM ids",
            params![WATCHER_MAX_JOBS + 1, crate::index::now()],
        )
        .unwrap();
        // The newest image is old and untouched. Only the other two moved
        // into the watched folder, and the more recent of those gets a slot.
        conn.execute_batch(crate::scanner::TOUCHED).unwrap();
        conn.execute_batch(
            "INSERT INTO files(id, path, name, parent, ext, kind, size, mtime, ctime,
                               first_gen, seen_gen, changed_gen, stamp) VALUES
             (9001, '/a.jpg', 'a.jpg', '/', 'jpg', 1, 24576, 3, 1, 1, 1, 1, x'01'),
             (9002, '/b.jpg', 'b.jpg', '/', 'jpg', 1, 24576, 1, 1, 1, 1, 1, x'01'),
             (9003, '/c.jpg', 'c.jpg', '/', 'jpg', 1, 24576, 2, 1, 1, 1, 1, x'01');
             INSERT INTO temp.lumen_touched VALUES (9002), (9003);",
        )
        .unwrap();
        let mut jobs = pending_jobs(&conn, true, false, None).unwrap();
        assert_eq!(jobs.len(), WATCHER_MAX_JOBS + 2);
        reserve_ocr_slot(&mut jobs, WATCHER_MAX_JOBS);
        assert_eq!(jobs[WATCHER_MAX_JOBS - 1].version.id, 9003);
        // Exactly one page of documents leaves the first image visible
        // in the extra row. It must not be queued twice.
        conn.execute("DELETE FROM files WHERE id = 1", []).unwrap();
        let jobs = pending_jobs(&conn, true, false, None).unwrap();
        assert_eq!(jobs.len(), WATCHER_MAX_JOBS + 1);
        assert_eq!(jobs[WATCHER_MAX_JOBS].version.id, 9003);
    }

    #[test]
    fn pending_ocr_respects_size_versions_order_and_scope() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let conn = index.conn();
        for (id, ext, size) in [
            (1, "png", OCR_MIN_BYTES),
            (2, "heic", OCR_MAX_BYTES),
            (3, "jpg", OCR_MIN_BYTES - 1),
            (4, "jpg", OCR_MAX_BYTES + 1),
            (5, "pdf", MAX_FILE_BYTES),
            (6, "txt", MAX_FILE_BYTES + 1),
            (7, "txt", 1),
            (8, "mp4", OCR_MIN_BYTES),
            (9, "jpg", OCR_MIN_BYTES),
            (10, "jpg", OCR_MIN_BYTES),
            (11, "jpg", OCR_MIN_BYTES),
        ] {
            conn.execute(
                "INSERT INTO files(id, path, name, parent, ext, kind, size, mtime, ctime,
                                   first_gen, seen_gen, changed_gen, stamp)
                 VALUES (?1, '/' || ?1, ?1, '/', ?2, 1, ?3, 100 - ?1, 1, 1, 1, 1, x'01')",
                params![id, ext, size],
            )
            .unwrap();
        }
        conn.execute_batch(
            "UPDATE files SET cloud = 1 WHERE id = 9;
             UPDATE files SET stamp = NULL WHERE id = 10;
             UPDATE files SET seen_gen = 2 WHERE id = 2;
             INSERT INTO content(id, mtime, size, ocr)
             SELECT id, mtime - (id = 1), size - (id = 2), 1 FROM files WHERE id IN (1, 2, 11);
             CREATE TEMP TABLE lumen_scope(id INTEGER PRIMARY KEY);
             INSERT INTO lumen_scope VALUES (1), (2), (7);",
        )
        .unwrap();
        let ids = |ocr, generation| {
            pending_jobs(&conn, ocr, true, generation)
                .unwrap()
                .into_iter()
                .map(|job| job.version.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(false, None), [5, 7]);
        assert_eq!(ids(true, None), [5, 7, 1, 2]);
        assert_eq!(ids(true, Some(1)), [7, 1]);
        assert_eq!(ids(true, Some(2)), [2]);
    }

    #[test]
    fn full_ocr_filters_every_extension_on_both_sides_of_the_image_limits() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let conn = index.conn();
        let mut insert = conn
            .prepare(
                "INSERT INTO files(id, path, name, parent, ext, kind, size, mtime, ctime,
                                   first_gen, seen_gen, changed_gen, stamp)
                 VALUES (?1, '/' || ?1, ?1, '/', ?2, 1, ?3, 1, 1, 1, 1, 1, x'01')",
            )
            .unwrap();
        let mut expected = Vec::new();
        let mut id = 0i64;
        for &ext in EXTS.iter().chain(OCR_EXTS).chain(["zip", "JPG", ""].iter()) {
            for size in [
                0,
                512,
                OCR_MIN_BYTES - 1,
                OCR_MIN_BYTES,
                OCR_MIN_BYTES + 1,
                OCR_MAX_BYTES - 1,
                OCR_MAX_BYTES,
                OCR_MAX_BYTES + 1,
                MAX_FILE_BYTES,
                MAX_FILE_BYTES + 1,
            ] {
                id += 1;
                insert.execute(params![id, ext, size]).unwrap();
                if (EXTS.contains(&ext) && size <= MAX_FILE_BYTES)
                    || (OCR_EXTS.contains(&ext) && (OCR_MIN_BYTES..=OCR_MAX_BYTES).contains(&size))
                {
                    expected.push(id);
                }
            }
        }
        // All three probes reach only these cloud files. Vary their
        // extensions to rebind cached statements while the real candidates
        // above exercise both exact matches and the full fallback.
        for id in 4097..=4099 {
            insert.execute(params![id, "zip", 1]).unwrap();
        }
        let check = |a: &str, b: &str, c: &str, plan: OcrSample| {
            conn.execute(
                "UPDATE files SET cloud = 1,
                     ext = CASE id WHEN 4097 THEN ?1 WHEN 4098 THEN ?2 ELSE ?3 END
                 WHERE id >= 4097",
                params![a, b, c],
            )
            .unwrap();
            assert_eq!(ocr_sample(&conn).unwrap(), plan);
            let jobs = pending_jobs(&conn, true, true, None).unwrap();
            let ids: Vec<_> = jobs.iter().map(|job| job.version.id).collect();
            assert_eq!(ids, expected, "{a:?} {b:?} {c:?} {plan:?}");
        };
        for version_first in [false, true] {
            if version_first {
                conn.execute(
                    "INSERT INTO content(id, mtime, size)
                     SELECT id, mtime, size FROM files WHERE id >= 4098",
                    [],
                )
                .unwrap();
            }
            let plan = |by_type| {
                if version_first {
                    OcrSample::VersionFirst
                } else {
                    by_type
                }
            };
            for ext in ["zip", "jpg", "png", "txt", "pdf", "JPG", "", "a'b"] {
                check(ext, ext, ext, plan(OcrSample::One(ext.into())));
            }
            for (a, b) in [
                ("png", "zip"),
                ("jpg", "zip"),
                ("pdf", "zip"),
                ("JPG", "zip"),
                ("jpg", "jpg\0zip"),
                ("jpg", "png"),
                ("pdf", "txt"),
                ("pdf", "png"),
                ("JPG", "jpg"),
                ("", "a'b"),
                ("a'b", "txt"),
            ] {
                check(b, a, b, plan(OcrSample::Two(a.into(), b.into())));
            }
            check("png", "pdf", "zip", plan(OcrSample::TypeFirst));
        }
    }

    #[test]
    fn only_large_full_ocr_scans_request_a_bounded_mapping() {
        use rusqlite::OptionalExtension;

        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let conn = index.writer().unwrap();
        let other = index.writer().unwrap();
        let limit = |db: &Connection, sql: &str| {
            db.query_row(sql, [], |r| r.get::<_, i64>(0))
                .optional()
                .unwrap()
        };
        let main_limit = |db: &Connection| limit(db, "PRAGMA main.mmap_size");
        let default = main_limit(&other);
        conn.execute(
            "ATTACH ?1 AS aux",
            [dir.path().join("aux.db").to_str().unwrap()],
        )
        .unwrap();
        conn.pragma_update(None, "mmap_size", 0).unwrap();
        let unmapped = main_limit(&conn);
        let aux_limit = limit(&conn, "PRAGMA aux.mmap_size");
        other
            .execute_batch(
                "INSERT INTO files(id, path, name, parent, ext, kind, size, mtime, ctime,
                                   first_gen, seen_gen, changed_gen, stamp) VALUES
                 (1, '/a.zip', 'a.zip', '/', 'zip', 1, 24576, 3, 1, 1, 1, 1, x'01'),
                 (2047, '/b.zip', 'b.zip', '/', 'zip', 1, 24576, 3, 1, 1, 1, 1, x'01');",
            )
            .unwrap();
        let pending = || pending_jobs(&conn, true, true, None).unwrap().len();
        assert_eq!(pending(), 0);
        assert_eq!(main_limit(&conn), unmapped);
        other
            .execute(
                "INSERT INTO files(id, path, name, parent, ext, kind, size, mtime, ctime,
                                   first_gen, seen_gen, changed_gen, stamp)
                 VALUES (2048, '/c.jpg', 'c.jpg', '/', 'jpg', 1, 24576, 3, 1, 1, 1, 1, x'01')",
                [],
            )
            .unwrap();
        let busy: i64 = other
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0))
            .unwrap();
        assert_eq!(busy, 0);
        conn.execute_batch(
            "CREATE TEMP TABLE lumen_scope(id INTEGER PRIMARY KEY);
             INSERT INTO lumen_scope VALUES (2048);",
        )
        .unwrap();
        assert_eq!(pending_jobs(&conn, true, true, Some(1)).unwrap().len(), 1);
        assert!(pending_jobs(&conn, false, true, None).unwrap().is_empty());
        pending_jobs(&conn, true, false, None).unwrap();
        assert_eq!(main_limit(&conn), unmapped);
        assert_eq!(pending(), 1);
        assert_eq!(main_limit(&other), default);
        assert_eq!(limit(&conn, "PRAGMA aux.mmap_size"), aux_limit);
        // SQLite can clamp the request or omit the pragma altogether.
        let bytes = 8 * 1024 * 1024;
        other
            .pragma_update(Some(rusqlite::DatabaseName::Main), "mmap_size", bytes)
            .unwrap();
        assert_eq!(main_limit(&conn), main_limit(&other));
        assert!((0..=bytes).contains(&main_limit(&conn).unwrap_or(0)));

        other
            .execute(
                "INSERT INTO content(id, mtime, size) VALUES (2048, 3, 24576)",
                [],
            )
            .unwrap();
        assert_eq!(pending(), 0);
        other.execute("UPDATE content SET size = -1", []).unwrap();
        assert_eq!(pending(), 1);
    }

    #[test]
    fn idle_ocr_writer_rechecks_other_connections_and_releases_the_wal() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        let index = Index::open(&path).unwrap();
        let writer = OcrWriter::new(index.writer().unwrap());
        let other = index.writer().unwrap();
        let pending = |conn: &Connection| pending_jobs(conn, true, true, None).unwrap().len();
        assert_eq!(pending(&writer.conn), 0);
        let empty = QueueRevision::read(&writer.conn).unwrap();
        assert!(empty == QueueRevision::read(&writer.conn).unwrap());
        index.keep_ocr_writer(writer);
        other
            .execute_batch(
                "INSERT INTO files(id, path, name, parent, ext, kind, size, mtime, ctime,
                                   first_gen, seen_gen, changed_gen, stamp)
                 VALUES (1, '/a.jpg', 'a.jpg', '/', 'jpg', 1, 24576, 3, 1, 1, 1, 1, x'01');",
            )
            .unwrap();
        let writer = index.take_ocr_writer().unwrap();
        assert!(empty != QueueRevision::read(&writer.conn).unwrap());
        assert_eq!(pending(&writer.conn), 1);
        other
            .execute(
                "INSERT INTO content(id, mtime, size) VALUES (1, 3, 24576)",
                [],
            )
            .unwrap();
        assert_eq!(pending(&writer.conn), 0);
        index.keep_ocr_writer(writer);
        let busy: i64 = other
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0))
            .unwrap();
        assert_eq!(busy, 0);
        other.execute("UPDATE content SET size = -1", []).unwrap();
        drop(other);
        let writer = index.take_ocr_writer().unwrap();
        assert_eq!(pending(&writer.conn), 1);
        let stale = QueueRevision::read(&writer.conn).unwrap();
        writer
            .conn
            .execute("UPDATE content SET size = 24576", [])
            .unwrap();
        let fresh = QueueRevision::read(&writer.conn).unwrap();
        assert_eq!(stale.data_version, fresh.data_version);
        assert_ne!(stale.changes, fresh.changes);
        assert_eq!(pending(&writer.conn), 0);
        index.keep_ocr_writer(writer);
        drop(index);
        assert!(!dir.path().join("index.db-wal").exists());
    }

    #[test]
    fn ocr_writer_slot_rejects_transactions_and_releases_disabled_passes() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let writer = OcrWriter::new(index.writer().unwrap());
        writer.conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        index.keep_ocr_writer(writer);
        assert!(index.take_ocr_writer().is_none());

        let keep = || index.keep_ocr_writer(OcrWriter::new(index.writer().unwrap()));
        keep();
        keep();
        let in_flight = index.take_ocr_writer().unwrap();
        assert!(index.take_ocr_writer().is_none());
        keep();
        index.set_content_search(false);
        assert!(index.take_ocr_writer().is_none());
        index.keep_ocr_writer(in_flight);
        assert!(index.take_ocr_writer().is_none());
        index.set_content_search(true);
        keep();
        index.set_ocr_enabled(false).unwrap();
        assert!(index.take_ocr_writer().is_none());
        keep();
        assert!(index.take_ocr_writer().is_none());
        index.set_ocr_enabled(true).unwrap();
        keep();
        index.reset().unwrap();
        assert!(index.take_ocr_writer().is_none());
    }

    #[test]
    fn failed_full_pass_discards_the_reused_ocr_writer() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let run = || index_content(&index, Arc::new(AtomicBool::new(false)), |_| {});
        assert_eq!(run().unwrap().read, 0);

        // Shadow the real table only on this connection. A fresh connection
        // must still be able to build the queue after the failed pass.
        let writer = OcrWriter::new(index.writer().unwrap());
        writer
            .conn
            .execute_batch("CREATE TEMP TABLE files(id INTEGER PRIMARY KEY)")
            .unwrap();
        index.keep_ocr_writer(writer);
        assert!(run().is_err());
        assert!(index.take_ocr_writer().is_none());
        assert_eq!(run().unwrap().read, 0);
    }

    #[test]
    fn ocr_sample_never_excludes_unsampled_jobs() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let conn = index.conn();
        assert_eq!(ocr_sample(&conn).unwrap(), OcrSample::TypeFirst);
        // All pending files are between the sampled regions. Even when the
        // sample is fully current, check both version fields and missing rows.
        conn.execute_batch(
            "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < 400)
             INSERT INTO files(id, path, name, parent, ext, kind, size, mtime, ctime,
                               first_gen, seen_gen, changed_gen, stamp)
             SELECT i, '/' || i, i, '/',
                    CASE WHEN i IN (8, 9) THEN 'pdf' WHEN i BETWEEN 10 AND 15 THEN 'jpg' ELSE 'zip' END,
                    1, 24576, i, 1, 1, 1, 1, x'01' FROM ids;
             UPDATE files SET size = 83886081 WHERE id = 8;
             UPDATE files SET cloud = 1 WHERE id = 13;
             UPDATE files SET stamp = NULL WHERE id = 14;
             UPDATE files SET size = 41943041 WHERE id = 15;
             INSERT INTO content(id, mtime, size, ocr)
             SELECT id, mtime - (id = 10), size - (id = 11), 1 FROM files
             WHERE id NOT BETWEEN 12 AND 15 AND id NOT BETWEEN 7 AND 9;",
        )
        .unwrap();
        let ids = || {
            pending_jobs(&conn, true, true, None)
                .unwrap()
                .into_iter()
                .map(|job| job.version.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(ocr_sample(&conn).unwrap(), OcrSample::VersionFirst);
        assert_eq!(ids(), [9, 12, 11, 10]);
        // Clusters at both ends, including the latest writes, must not
        // pick the version-first plan. Job order must stay the same.
        conn.execute("DELETE FROM content WHERE id BETWEEN 16 AND 390", [])
            .unwrap();
        assert_eq!(ocr_sample(&conn).unwrap(), OcrSample::One("zip".into()));
        assert_eq!(ids(), [9, 12, 11, 10]);
    }

    #[test]
    fn sparse_ocr_sample_requires_a_majority_of_the_rows_found() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("index.db")).unwrap();
        let conn = index.conn();
        // Each probe reaches the same two rows. Three matches out of six
        // are a tie, and six matches are a majority despite the short sample.
        conn.execute_batch(
            "INSERT INTO files(id, path, name, parent, ext, kind, size, mtime, ctime,
                               first_gen, seen_gen, changed_gen, stamp)
             VALUES (1, '/1', '1', '/', 'zip', 1, 24576, 1, 1, 1, 1, 1, x'01'),
                    (256, '/2', '2', '/', 'png', 1, 24576, 1, 1, 1, 1, 1, x'01'),
                    (257, '/3', '3', '/', 'jpg', 1, 24576, 1, 1, 1, 1, 1, x'01');
             INSERT INTO content(id, mtime, size)
             SELECT id, mtime, size FROM files WHERE id = 256;",
        )
        .unwrap();
        assert_eq!(
            ocr_sample(&conn).unwrap(),
            OcrSample::Two("jpg".into(), "png".into())
        );
        let jobs = pending_jobs(&conn, true, true, None).unwrap();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].version.id, 257);
        conn.execute(
            "INSERT INTO content(id, mtime, size) SELECT id, mtime, size FROM files WHERE id = 257",
            [],
        )
        .unwrap();
        assert_eq!(ocr_sample(&conn).unwrap(), OcrSample::VersionFirst);
        assert!(pending_jobs(&conn, true, true, None).unwrap().is_empty());
    }

    #[test]
    fn markup_separators_use_only_the_local_tag_name() {
        for (name, open, close) in [
            ("P", "", "\n"),
            ("Div", "", "\n"),
            ("li", "", "\n"),
            ("TR", "", "\n"),
            ("H1", "", "\n"),
            ("h2", "", "\n"),
            ("H3", "", "\n"),
            ("h4", "", "\n"),
            ("si", "", "\n"),
            ("Td", "", "\n"),
            ("roW", "", "\n"),
            ("Br", " ", "\n"),
            ("Tab", " ", " "),
            ("C", " ", " "),
            ("s", " ", " "),
            ("span", "", ""),
            ("h5", "", ""),
            ("bravo", "", ""),
            ("段", "", ""),
            ("p\r", "", ""),
            ("", "", ""),
        ] {
            for suffix in ["", "/", " a='x:br'", "\tx:p", "\nx:c"] {
                let tag = format!("x:文:{name}{suffix}");
                let markup = format!("a<{tag}>b</{tag}>c<//{tag}>d");
                assert_eq!(
                    strip_markup(&markup),
                    format!("a{open}b{close}c{close}d"),
                    "{markup:?}"
                );
            }
        }
    }

    #[test]
    fn markup_edge_entities_and_bare_angle_brackets() {
        // Never panics, whatever follows '&'.
        for x in ["&", "a&", "&#", "&#;", "&#x;", "&#xD800;", "&#99999999;", "&#x110000;", "&#-1;", "&\u{4e2d};", "&#x4e2d", "\u{4e2d}&amp"] {
            let _ = strip_markup(x);
        }
        assert_eq!(strip_markup("&#xD800; &#99999999;"), "&#xD800; &#99999999;");
        // Upper-case X is valid HTML too.
        assert_eq!(strip_markup("&#X4E2D;&#x4e2d;"), "\u{4e2d}\u{4e2d}");
        // A '<' that does not open a tag is text: it used to drop the rest of
        // the page (no '>' after it) or the words up to the next tag.
        assert_eq!(normalize(&strip_markup("<p>if a < b then stop</p><p>more words</p>")), "if a < b then stop more words");
        assert_eq!(normalize(&strip_markup("<p>3 <5 and 1 << 2</p>")), "3 <5 and 1 << 2");
        assert_eq!(normalize(&strip_markup("a <b and no tag after")), "a <b and no tag after");
    }

    #[test]
    fn shared_strings_match_markup_at_every_character_boundary() {
        // A part can end anywhere, even inside a run or an entity. Compare
        // before normalization so a missing or duplicated newline is visible.
        for (xml, expected) in [
            (
                concat!(
                    "<sst><si><t>甲&amp;乙</t></si><si><t>丙</t></si>",
                    "<si><r><t>co</t></r><r><t>st</t></r></si>",
                    "<si><r><t xml:space='preserve'> A </t></r><r><rPr/><t>&#x5E74;</t></r></si>",
                    "<!-- </t></si> --><x:si><x:t>報</x:t></x:si></sst>"
                ),
                "甲&乙\n丙\ncost\n A 年\n報\n",
            ),
            (
                concat!(
                    r#"<si><t>A</t></si><si><t xml:space="preserve"> 雪 &amp; </t></si>"#,
                    r#"<si><r><t xml:space="preserve"> B </t></r><r><t xml:space="preserve"> C</t></r></si>"#,
                    r#"<si><t>D</t><tab/><t xml:space="default">E</t></si>"#,
                    r#"<si><r><t>F</t></r></si><si><r><t>&amp;amp;&ampx;</t></r></si>"#,
                    r#"<si><r><rPr/><t xml:space="preserve"> G </t></r></si>"#
                ),
                "A\n 雪 & \n B  C\nD E\nF\n&amp;&ampx;\n G \n",
            ),
            (
                "<w:r><w:t>co</w:t></w:r><a:r><a:t>st</a:t></a:r><w:tab/><w:t xml:space='preserve'> 1</w:t>",
                "cost  1",
            ),
        ] {
            let mut out = String::new();
            for end in xml.char_indices().map(|(i, _)| i).chain([xml.len()]) {
                out.clear();
                append_shared_strings(&xml[..end], &mut out);
                assert_eq!(out, strip_markup(&xml[..end]), "cut at byte {end}");
            }
            assert_eq!(out, expected);
        }
    }

    #[test]
    fn markup_and_entities() {
        let x = "<w:p><w:r><w:t>租赁&amp;合同</w:t></w:r></w:p><w:p><w:t>第二段 &#x4E2D;</w:t></w:p>";
        assert_eq!(normalize(&strip_markup(x)), "租赁&合同 第二段 中");
        let h = "<html><style>p{}</style><p>Hello <b>world</b></p><script>var a</script></html>";
        assert_eq!(normalize(&strip_markup(h)), "Hello world");
        // Saved web pages: comments (often old markup) and typographic
        // entities.
        let h = "<p>Don&rsquo;t&nbsp;panic</p><!-- <div>old draft</div> a > b --><p>&ldquo;ok&rdquo; &mdash; done</p>";
        assert_eq!(normalize(&strip_markup(h)), "Don\u{2019}t panic \u{201c}ok\u{201d} \u{2014} done");
    }

    #[test]
    fn rtf() {
        let r = r"{\rtf1\ansi{\fonttbl\f0 Helvetica;}\f0 Hello\par \u20013?\u25991? text}";
        assert_eq!(normalize(&strip_rtf(r)), "Hello 中文 text");
    }

    #[test]
    fn snippets() {
        let body = "这是一份房屋租赁合同，租期三年，月租金 5000 元。";
        let s = snippet(body, &["租期".into()], 4).unwrap();
        assert!(s.contains("租期"), "{s}");
        assert!(s.starts_with('…'));
        assert_eq!(snippet("Quarterly Report", &["report".into()], 50).unwrap(), "Quarterly Report");
        assert!(snippet(body, &["不存在".into()], 4).is_none());
    }

    #[test]
    fn gb18030() {
        let (bytes, _, _) = encoding_rs::GB18030.encode("中文测试");
        assert_eq!(decode(bytes.into_owned()), "中文测试");
    }
}
