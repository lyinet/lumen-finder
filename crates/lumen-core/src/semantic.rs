//! Local semantic search: find a file by what it is about ("北海道的雪景视频",
//! "the slides from the funding pitch") rather than by the words in its name.
//!
//! Every file gets one sentence vector built from its name, its folder and the
//! first lines of its text. Vectors come from an [`Embedder`]; on macOS that is
//! the bundled helper (`lumen-ocr embed`), which uses Apple's NaturalLanguage
//! sentence embeddings: on device, no model to download, nothing leaves the
//! Mac. Apple ships one model per language, so a file is embedded with the
//! Chinese model when its text has Chinese in it and with the English model
//! otherwise, and a query is embedded with both.
//!
//! Vectors are stored quantized to i8 (one f32 scale + N bytes). Search
//! scans a bounded snapshot or streams larger indexes from SQLite. Both
//! paths retain only the requested page while scoring.

use crate::index::{get_meta_i64, set_meta, FileRecord, Index};
use crate::kind::Kind;
use crate::version::Version;
use anyhow::Result;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

/// Which of Apple's sentence models a vector came from. Vectors are only
/// comparable within one model.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Model {
    Zh = 0,
    En = 1,
}

impl Model {
    fn tag(self) -> &'static str {
        match self {
            Model::Zh => "zh",
            Model::En => "en",
        }
    }
    fn from_i64(v: i64) -> Option<Model> {
        match v {
            0 => Some(Model::Zh),
            1 => Some(Model::En),
            _ => None,
        }
    }
    /// The model for a piece of text: Chinese when it has any Han characters.
    pub fn for_text(text: &str) -> Model {
        if text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c) || ('\u{3400}'..='\u{4dbf}').contains(&c)) {
            Model::Zh
        } else {
            Model::En
        }
    }
}

/// Turns sentences into vectors. One call per batch; `None` for a sentence the
/// model could not embed (empty, or that language's model is missing).
pub trait Embedder: Send + Sync {
    fn embed(&self, items: &[(Model, String)]) -> Result<Vec<Option<Vec<f32>>>>;
    /// Interactive queries are independent of a cancelled indexing pass.
    fn embed_cancellable(&self, items: &[(Model, String)], _cancel: &AtomicBool) -> Result<Vec<Option<Vec<f32>>>> {
        self.embed(items)
    }
    fn signature_cancellable(&self, model: Model, _cancel: &AtomicBool) -> Option<String> {
        self.signature(model)
    }
    /// Which backend each model uses right now (e.g. "sentence:512", or
    /// "none"). When it changes, that model's vectors are rebuilt: vectors
    /// from different backends are not comparable, and a model that just
    /// became available should get a chance at files it skipped before.
    fn signature(&self, _model: Model) -> Option<String> {
        None
    }
    /// Forget any cached signature so the next call looks again.
    fn refresh(&self) {}
}

static EMBEDDER: RwLock<Option<Arc<dyn Embedder>>> = RwLock::new(None);

/// Use this embedder for indexing and queries, or None to turn semantic
/// search off.
pub fn set_embedder(e: Option<Arc<dyn Embedder>>) {
    *EMBEDDER.write().unwrap() = e;
}

/// Use the macOS helper (`lumen-ocr embed`) when it exists.
pub fn set_embed_helper(path: Option<PathBuf>) {
    set_embedder(path.filter(|p| p.exists()).map(|bin| {
        Arc::new(HelperEmbedder::new(bin)) as Arc<dyn Embedder>
    }));
}

pub fn available() -> bool {
    EMBEDDER.read().unwrap().is_some()
}

fn embedder() -> Option<Arc<dyn Embedder>> {
    EMBEDDER.read().unwrap().clone()
}

/// `lumen-ocr embed`: reads `zh\t<text>` / `en\t<text>` lines on stdin and
/// writes one line per input: the vector as comma-separated floats, or an
/// empty line when it has none.
struct HelperEmbedder {
    bin: PathBuf,
    /// embed-info output, read once per indexing pass (see `refresh`).
    info: Mutex<Option<String>>,
    /// The Swift helper already speaks a line-oriented streaming protocol.
    /// Keep one process for sequential batches and interactive queries.
    session: Mutex<Option<EmbedSession>>,
}

struct EmbedSession {
    child: std::process::Child,
    requests: SyncSender<String>,
    answers: Receiver<Option<Vec<f32>>>,
}

impl EmbedSession {
    fn spawn(bin: &std::path::Path) -> Result<Self> {
        use std::io::{BufRead, BufReader, Write};
        use std::process::{Command, Stdio};

        let mut cmd = Command::new(bin);
        cmd.arg("embed").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        crate::pace::background_command(&mut cmd);
        let mut child = cmd.spawn()?;
        let mut stdin = child.stdin.take().expect("piped stdin");
        let mut stdout = BufReader::new(child.stdout.take().expect("piped stdout"));
        let (requests, batches) = sync_channel::<String>(1);
        let (tx, answers) = sync_channel(1);
        let session = Self { child, requests, answers };
        // Keep both blocking operations off the caller. Even a helper that
        // never reads stdin must be killable when the pipe fills. One line
        // in flight also prevents the two pipes from filling each other.
        std::thread::Builder::new().spawn(move || {
            let mut line = Vec::new();
            for batch in batches {
                for input in batch.split_inclusive('\n') {
                    line.clear();
                    if stdin.write_all(input.as_bytes()).is_err()
                        || stdout.read_until(b'\n', &mut line).is_err()
                        || !line.ends_with(b"\n")
                    {
                        return;
                    }
                    // An invalid line consumes exactly one answer.
                    if tx.send(parse_vec(&String::from_utf8_lossy(&line))).is_err() {
                        return;
                    }
                }
            }
        })?;
        Ok(session)
    }

    fn embed(&self, items: &[(Model, String)], deadline: Instant, cancel: &AtomicBool) -> Result<Vec<Option<Vec<f32>>>> {
        anyhow::ensure!(self.requests.try_send(embed_input(items)).is_ok(), "embed helper disconnected");
        let mut out = Vec::with_capacity(items.len());
        while out.len() < items.len() {
            anyhow::ensure!(!cancel.load(Ordering::Acquire), "embedding cancelled");
            let left = deadline.saturating_duration_since(Instant::now());
            anyhow::ensure!(!left.is_zero(), "embed helper timed out after {} of {}", out.len(), items.len());
            match self.answers.recv_timeout(left.min(Duration::from_millis(50))) {
                Ok(v) => out.push(v),
                Err(RecvTimeoutError::Disconnected) => {
                    anyhow::bail!("embed helper exited after {} of {} answers", out.len(), items.len())
                }
                Err(RecvTimeoutError::Timeout) => continue,
            }
        }
        Ok(out)
    }
}

impl Drop for EmbedSession {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl HelperEmbedder {
    fn new(bin: PathBuf) -> Self {
        Self { bin, info: Mutex::new(None), session: Mutex::new(None) }
    }

    fn embed_with_timeout(
        &self,
        items: &[(Model, String)],
        timeout: Duration,
        cancel: &AtomicBool,
    ) -> Result<Vec<Option<Vec<f32>>>> {
        if items.is_empty() {
            return Ok(Vec::new());
        }
        let deadline = Instant::now() + timeout;
        // A cancelled index pass must not wait for an interactive query.
        let mut session = loop {
            anyhow::ensure!(!cancel.load(Ordering::Acquire), "embedding cancelled");
            anyhow::ensure!(Instant::now() < deadline, "embed helper timed out waiting for session");
            match self.session.try_lock() {
                Ok(guard) => break guard,
                Err(std::sync::TryLockError::Poisoned(e)) => break e.into_inner(),
                Err(std::sync::TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(10)),
            }
        };
        if session.as_mut().is_some_and(|s| !matches!(s.child.try_wait(), Ok(None))) {
            *session = None;
        }
        if session.is_none() {
            *session = Some(EmbedSession::spawn(&self.bin)?);
        }
        let result = session.as_ref().unwrap().embed(items, deadline, cancel);
        if result.is_err() {
            // Discard partial answers together with the process.
            *session = None;
        }
        result
    }

    /// `lumen-ocr embed-info`: "zh\t<backend>" lines. This is also when the
    /// helper asks macOS for a missing language model.
    fn info(&self, cancel: &AtomicBool) -> Option<String> {
        // embed-info returns just two short lines but can block on a model
        // download. Keep it cancellable even before the first vector batch.
        let mut child = std::process::Command::new(&self.bin)
            .arg("embed-info")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .ok()?;
        let deadline = Instant::now() + EMBED_TIMEOUT;
        while child.try_wait().ok()?.is_none() {
            if cancel.load(std::sync::atomic::Ordering::Acquire) || Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let out = child.wait_with_output().ok()?;
        out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
    }
}

impl Embedder for HelperEmbedder {
    fn refresh(&self) {
        *self.info.lock().unwrap() = None;
        *self.session.lock().unwrap() = None;
    }
    fn signature(&self, model: Model) -> Option<String> {
        self.signature_cancellable(model, &AtomicBool::new(false))
    }
    fn signature_cancellable(&self, model: Model, cancel: &AtomicBool) -> Option<String> {
        let mut cache = self.info.lock().unwrap();
        if cache.is_none() {
            *cache = self.info(cancel);
        }
        let info = cache.as_ref()?;
        info.lines().find_map(|l| l.strip_prefix(model.tag()).and_then(|r| r.strip_prefix('\t'))).map(|s| s.trim().to_string())
    }

    fn embed(&self, items: &[(Model, String)]) -> Result<Vec<Option<Vec<f32>>>> {
        self.embed_cancellable(items, &AtomicBool::new(false))
    }
    fn embed_cancellable(&self, items: &[(Model, String)], cancel: &AtomicBool) -> Result<Vec<Option<Vec<f32>>>> {
        self.embed_with_timeout(items, EMBED_TIMEOUT, cancel)
    }
}

/// One batch through the helper may take this long. A helper that hangs
/// (a language model download that never finishes) used to stall semantic
/// indexing for good: nothing could cancel it.
const EMBED_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

fn embed_input(items: &[(Model, String)]) -> String {
    let mut input = String::new();
    for (m, t) in items {
        // One sentence per line: no line or paragraph separators inside it.
        let clean: String =
            t.chars().map(|c| if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') { ' ' } else { c }).collect();
        input.push_str(m.tag());
        input.push('\t');
        input.push_str(clean.trim());
        input.push('\n');
    }
    input
}

fn parse_vec(line: &str) -> Option<Vec<f32>> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    // All or nothing: skipping one bad number shifted every dimension after it.
    let v: Vec<f32> = line.split(',').map(|x| x.trim().parse().ok().filter(|f: &f32| f.is_finite())).collect::<Option<_>>()?;
    (v.len() >= 8).then_some(v)
}

// ------------------------------------------------------------ vectors ----

// `!(n > 1e-9)` on purpose: it is also true for NaN, which `n <= 1e-9` is not.
#[allow(clippy::neg_cmp_op_on_partial_ord)]
fn normalize(v: &mut [f32]) -> bool {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if !(n > 1e-9) {
        return false;
    }
    v.iter_mut().for_each(|x| *x /= n);
    true
}

/// Unit vector → 4-byte scale + one i8 per dimension.
pub(crate) fn quantize(v: &[f32]) -> Vec<u8> {
    let max = v.iter().fold(0f32, |m, x| m.max(x.abs())).max(1e-9);
    let scale = max / 127.0;
    let mut out = Vec::with_capacity(4 + v.len());
    out.extend_from_slice(&scale.to_le_bytes());
    out.extend(v.iter().map(|x| ((x / scale).round().clamp(-127.0, 127.0) as i8) as u8));
    out
}

fn dequant_dot(blob: &[u8], q: &[f32]) -> f32 {
    if blob.len() != 4 + q.len() {
        return 0.0;
    }
    dot_batch([blob], [q])[0]
}

// Interleave independent accumulators on one thread. Never split a single
// sum into partial sums, which would change rounding and close rankings.
fn dot_batch<const N: usize>(blobs: [&[u8]; N], queries: [&[f32]; N]) -> [f32; N] {
    let dims = queries[0].len();
    for row in 0..N {
        assert_eq!(blobs[row].len(), dims + 4);
        assert_eq!(queries[row].len(), dims);
    }
    let mut sums = [0.0; N];
    for i in 0..dims {
        for row in 0..N {
            sums[row] += blobs[row][i + 4] as i8 as f32 * queries[row][i];
        }
    }
    for (sum, blob) in sums.iter_mut().zip(blobs) {
        *sum *= f32::from_le_bytes(blob[..4].try_into().unwrap());
    }
    sums
}

// Score independent rows in parallel lanes, never reassociating the
// additions for one file. Keep the on-disk and cached blob layout intact.
const DOT_ROWS: usize = 16;
// Let a full batch span long runs without buffering an unbounded number of files.
const DOT_FILES: usize = 64 * DOT_ROWS;

fn cached_dots(blobs: &[&[u8]], query: &[f32]) -> [f32; DOT_ROWS] {
    debug_assert!(blobs.len() <= DOT_ROWS);
    debug_assert!(blobs.iter().all(|blob| blob.len() == query.len() + 4));
    #[cfg(target_arch = "x86_64")]
    if blobs.len() == DOT_ROWS && std::is_x86_feature_detected!("avx2") {
        if std::is_x86_feature_detected!("avx512f") {
            // SAFETY: the runtime check above guarantees AVX-512F support.
            return unsafe { avx512_dots(blobs, query) };
        }
        // SAFETY: the runtime check above guarantees AVX2 support.
        return unsafe { avx2_dots(blobs, query) };
    }
    portable_dots(blobs, query)
}

fn portable_dots(blobs: &[&[u8]], query: &[f32]) -> [f32; DOT_ROWS] {
    let mut sums = [0.0; DOT_ROWS];
    // Eight rows also cover partial blocks before a repeat or end of input.
    for (group, out) in blobs.chunks(8).zip(sums.chunks_exact_mut(8)) {
        if group.len() == 8 {
            out.copy_from_slice(&block_dots::<8>(group, query));
            continue;
        }
        for (src, dst) in group.chunks(2).zip(out.chunks_exact_mut(2)) {
            if src.len() == 2 {
                dst.copy_from_slice(&dot_batch([src[0], src[1]], [query; 2]));
            } else {
                dst[0] = dequant_dot(src[0], query);
            }
        }
    }
    sums
}

// Transpose one tile in registers. Each unpack doubles the number of
// rows represented in a lane, leaving the columns in dimension order.
#[cfg(target_arch = "x86_64")]
#[inline]
#[target_feature(enable = "sse2")]
fn transpose_tile(tile: [[u8; 16]; DOT_ROWS]) -> [std::arch::x86_64::__m128i; 16] {
    use std::arch::x86_64::*;
    // SAFETY: by-value conversion of initialized 16-byte rows. Every bit
    // pattern is valid for __m128i, and no pointer is reinterpreted.
    let mut lanes: [__m128i; 16] = unsafe { std::mem::transmute(tile) };
    macro_rules! unpack {
        ($stride:expr, $lo:ident, $hi:ident) => {{
            let input = lanes;
            for (j, pair) in lanes.chunks_exact_mut(2).enumerate() {
                // Pair the two halves of each group of 2 * stride rows.
                let k = j + (j / $stride) * $stride;
                pair[0] = $lo(input[k], input[k + $stride]);
                pair[1] = $hi(input[k], input[k + $stride]);
            }
        }};
    }
    unpack!(1, _mm_unpacklo_epi8, _mm_unpackhi_epi8);
    unpack!(2, _mm_unpacklo_epi16, _mm_unpackhi_epi16);
    unpack!(4, _mm_unpacklo_epi32, _mm_unpackhi_epi32);
    unpack!(8, _mm_unpacklo_epi64, _mm_unpackhi_epi64);
    lanes
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
fn avx2_dots(blobs: &[&[u8]], query: &[f32]) -> [f32; DOT_ROWS] {
    block_dots(blobs, query)
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
fn avx512_dots(blobs: &[&[u8]], query: &[f32]) -> [f32; DOT_ROWS] {
    use std::arch::x86_64::*;
    let words: [_; DOT_ROWS] = std::array::from_fn(|row| blobs[row][4..].as_chunks::<16>().0);
    let (chunks, tail) = query.as_chunks::<16>();
    let mut acc = _mm512_setzero_ps();
    for (i, xs) in chunks.iter().enumerate() {
        let cols = transpose_tile(std::array::from_fn(|row| words[row][i]));
        for (&x, bytes) in xs.iter().zip(cols) {
            let values = _mm512_cvtepi32_ps(_mm512_cvtepi8_epi32(bytes));
            acc = _mm512_add_ps(acc, _mm512_mul_ps(values, _mm512_set1_ps(x)));
        }
    }
    // SAFETY: one initialized 16-lane float vector in row order.
    let sums = unsafe { std::mem::transmute::<__m512, [f32; DOT_ROWS]>(acc) };
    finish_dots(sums, blobs, tail)
}

// The AVX2 and portable paths split each unaligned row into four-byte words.
#[inline(always)]
fn block_dots<const N: usize>(blobs: &[&[u8]], query: &[f32]) -> [f32; N] {
    debug_assert_eq!(blobs.len(), N);
    let mut sums = [0.0; N];
    let words: [_; N] = std::array::from_fn(|row| blobs[row][4..].as_chunks::<4>().0);
    let mut chunks = query.chunks_exact(4);
    for (i, xs) in chunks.by_ref().enumerate() {
        let mut packed = [0; N];
        for row in 0..N {
            packed[row] = i32::from_le_bytes(words[row][i]);
        }
        for (byte, &x) in xs.iter().enumerate() {
            for row in 0..N {
                sums[row] += (packed[row] >> (8 * byte)) as i8 as f32 * x;
            }
        }
    }
    finish_dots(sums, blobs, chunks.remainder())
}

#[inline(always)]
fn finish_dots<const N: usize>(mut sums: [f32; N], blobs: &[&[u8]], tail: &[f32]) -> [f32; N] {
    for (sum, blob) in sums.iter_mut().zip(blobs) {
        for (&b, &x) in blob[blob.len() - tail.len()..].iter().zip(tail) {
            *sum += b as i8 as f32 * x;
        }
        *sum *= f32::from_le_bytes(blob[..4].try_into().unwrap());
    }
    sums
}

/// The sentence Lumen embeds for a file: a readable name, where it lives and
/// what it starts with.
pub fn describe(name: &str, parent: &str, body: Option<&str>) -> String {
    let stem = name.rsplit_once('.').map(|(s, _)| s).unwrap_or(name);
    let mut words = String::new();
    let mut prev_lower = false;
    for c in stem.chars() {
        if matches!(c, '_' | '-' | '.' | '+') {
            words.push(' ');
            prev_lower = false;
            continue;
        }
        // "droneShotCoast" → "drone Shot Coast"
        if c.is_uppercase() && prev_lower {
            words.push(' ');
        }
        prev_lower = c.is_lowercase();
        words.push(c);
    }
    let folders: Vec<&str> = parent.rsplit('/').filter(|s| !s.is_empty()).take(2).collect();
    let mut s = words.split_whitespace().collect::<Vec<_>>().join(" ");
    if !folders.is_empty() {
        s.push_str(" · ");
        s.push_str(&folders.into_iter().rev().collect::<Vec<_>>().join(" "));
    }
    if let Some(b) = body {
        let head: String = b.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(240).collect();
        if !head.is_empty() {
            s.push_str(" · ");
            s.push_str(&head);
        }
    }
    s
}

// ------------------------------------------------------------ indexing ----

#[derive(Debug, Clone, Serialize)]
pub struct SemanticProgress {
    pub done: u64,
    pub total: u64,
    pub finished: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SemanticReport {
    pub embedded: u64,
    pub failed: u64,
    pub elapsed_ms: u64,
    pub cancelled: bool,
}

const BATCH: usize = 128;

// Keep the caches separate across toggles and across processes. Legacy
// vectors may contain text even if no content row is present today.
fn vector_table(content: bool) -> &'static str {
    if content { "vectors" } else { "name_vectors" }
}

/// Embed every file whose vector is missing or older than the file.
pub fn index_semantic(
    index: &Index,
    cancel: Arc<AtomicBool>,
    mut on_progress: impl FnMut(&SemanticProgress),
) -> Result<SemanticReport> {
    let started = Instant::now();
    let mut report = SemanticReport { embedded: 0, failed: 0, elapsed_ms: 0, cancelled: false };
    let content = index.content_search_enabled();
    let table = vector_table(content);
    // A clear, reset or concurrent model pass must fence in-flight vectors
    // even when the file and all text inputs are unchanged.
    let mut revision = get_meta_i64(&index.conn(), "vec_rev")?.unwrap_or(0);
    let Some(emb) = embedder() else {
        on_progress(&SemanticProgress { done: 0, total: 0, finished: true });
        return Ok(report);
    };
    let mut conn = index.writer()?;
    if !crate::pace::wait(&cancel) {
        report.cancelled = true;
        return Ok(report);
    }
    emb.refresh();
    for model in [Model::Zh, Model::En] {
        let sig = emb.signature_cancellable(model, &cancel);
        if cancel.load(std::sync::atomic::Ordering::Acquire) {
            report.cancelled = true;
            report.elapsed_ms = started.elapsed().as_millis() as u64;
            return Ok(report);
        }
        let Some(sig) = sig else { continue };
        let key = format!("vec_sig_{}", model.tag());
        let old: Option<String> =
            conn.query_row("SELECT value FROM meta WHERE key = ?1", [&key], |r| r.get(0)).ok();
        if old.as_deref() != Some(sig.as_str()) {
            log::info!("semantic: {} model is now {sig} (was {old:?}); rebuilding its vectors", model.tag());
            let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            if get_meta_i64(&tx, "vec_rev")?.unwrap_or(0) != revision {
                report.cancelled = true;
                drop(tx);
                on_progress(&SemanticProgress { done: 0, total: 0, finished: true });
                return Ok(report);
            }
            tx.execute("DELETE FROM vectors WHERE model = ?1", [model as i64])?;
            tx.execute("DELETE FROM name_vectors WHERE model = ?1", [model as i64])?;
            set_meta(&tx, &key, &sig)?;
            revision = bump_rev(&tx)?;
            tx.commit()?;
        }
    }
    let (body, join) = if content {
        ("substr(c.body, 1, 600)", "LEFT JOIN content c ON c.id = f.id AND c.body <> '' AND c.size = f.size AND c.mtime = f.mtime")
    } else {
        ("NULL", "")
    };
    // Empty vectors are failed attempts. Keep them out of the usable count,
    // but include them in the next semantic pass so Retry can recover a
    // transient model/helper failure.
    let jobs: Vec<(Version, String, String, Option<String>)> = {
        let mut stmt = conn.prepare(&format!(
            "SELECT f.id, f.path, f.size, f.mtime, f.cloud, f.stamp, f.name, f.parent, {body}
             FROM files f
             LEFT JOIN {table} v ON v.id = f.id
             {join}
             WHERE f.stamp IS NOT NULL AND (v.id IS NULL OR length(v.vec) = 0 OR v.mtime <> f.mtime OR v.size <> f.size)
             ORDER BY f.mtime DESC",
        ))?;
        let rows = stmt.query_map([], |r| Ok((Version::from_row(r)?, r.get(6)?, r.get(7)?, r.get(8)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let total = jobs.len() as u64;
    let mut done = 0u64;
    on_progress(&SemanticProgress { done, total, finished: total == 0 });
    for chunk in jobs.chunks(BATCH) {
        if !crate::pace::wait(&cancel) || index.content_search_enabled() != content {
            report.cancelled = true;
            break;
        }
        let items: Vec<(Model, String)> = chunk
            .iter()
            .map(|(_, name, parent, body)| {
                let text = describe(name, parent, body.as_deref());
                (Model::for_text(&text), text)
            })
            .collect();
        let vecs = match emb.embed_cancellable(&items, &cancel) {
            Ok(v) => v,
            Err(_) if cancel.load(std::sync::atomic::Ordering::Acquire) => {
                report.cancelled = true;
                break;
            }
            Err(e) => {
                log::warn!("embedding failed: {e}");
                report.failed += chunk.len() as u64;
                done += chunk.len() as u64;
                on_progress(&SemanticProgress { done, total, finished: false });
                continue;
            }
        };
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if cancel.load(std::sync::atomic::Ordering::Relaxed)
            || index.content_search_enabled() != content
            || get_meta_i64(&tx, "vec_rev")?.unwrap_or(0) != revision
            || !embedder().is_some_and(|current| Arc::ptr_eq(&current, &emb))
        {
            report.cancelled = true;
            break;
        }
        {
            let mut put = tx.prepare_cached(&format!(
                "INSERT OR REPLACE INTO {table}(id, mtime, size, model, vec) VALUES (?1, ?2, ?3, ?4, ?5)",
            ))?;
            // Extraction may have supplied text while a name-only job
            // was with the model. Check the actual inputs as well as the file.
            let mut same = tx.prepare_cached(&format!(
                "SELECT 1 FROM files f {join}
                 WHERE f.id = ?1 AND f.name = ?2 AND f.parent = ?3 AND {body} IS ?4",
            ))?;
            for (((version, name, parent, body), (model, _)), v) in chunk.iter().zip(&items).zip(vecs) {
                if !version.validate(&tx)? || !same.exists(params![version.id, name, parent, body])? {
                    continue;
                }
                // A file with no vector still gets a row (empty blob) so it is
                // not retried on every pass.
                let blob = match v.and_then(|mut v| normalize(&mut v).then_some(v)) {
                    Some(v) => {
                        report.embedded += 1;
                        quantize(&v)
                    }
                    None => {
                        report.failed += 1;
                        Vec::new()
                    }
                };
                put.execute(params![version.id, version.mtime, version.size, *model as i64, blob])?;
            }
        }
        revision = bump_rev(&tx)?;
        tx.commit()?;
        done += chunk.len() as u64;
        on_progress(&SemanticProgress { done, total, finished: false });
    }
    on_progress(&SemanticProgress { done, total, finished: true });
    report.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(report)
}

fn bump_rev(conn: &Connection) -> rusqlite::Result<i64> {
    let rev = get_meta_i64(conn, "vec_rev")?.unwrap_or(0) + 1;
    set_meta(conn, "vec_rev", rev)?;
    Ok(rev)
}

/// How many files have a usable vector.
pub fn semantic_count(index: &Index) -> Result<i64> {
    vector_count(&index.conn(), index.content_search_enabled())
}

pub(crate) fn vector_count(conn: &Connection, content: bool) -> Result<i64> {
    let table = vector_table(content);
    Ok(conn.query_row(&format!("SELECT count(*) FROM {table} WHERE length(vec) > 0"), [], |r| r.get(0))?)
}

// ------------------------------------------------------------- search ----

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct SemanticRequest {
    pub query: String,
    pub kinds: Vec<Kind>,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct SemanticHit {
    #[serde(flatten)]
    pub file: FileRecord,
    /// Hybrid relevance, 0–1. It combines local semantic similarity with
    /// title and folder keyword evidence.
    pub score: f32,
    /// Auditable components of `score`. These are numeric signals only, so
    /// the response never returns extracted document or OCR text.
    pub evidence: SemanticEvidence,
}

#[derive(Debug, Clone, Serialize)]
pub struct SemanticEvidence {
    /// Cosine similarity from the on-device language model, before blending.
    pub semantic: f32,
    /// Title, pinyin and folder evidence from the local index, before blending.
    pub keyword: f32,
}

#[derive(Debug, Clone, Serialize)]
pub struct SemanticResponse {
    pub hits: Vec<SemanticHit>,
    /// Files with a vector, so the UI can say "still learning your files".
    pub indexed: i64,
    pub took_us: u64,
}

/// A dedicated read-only handle keeps sequential scans out of the main
/// search page cache. A new handle gets a fresh identity even at the same
/// path: SQLite data_version values are local to a connection.
pub(crate) struct Reader {
    conn: Connection,
    identity: Arc<()>,
}

impl Drop for Reader {
    fn drop(&mut self) {
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if cache
            .as_ref()
            .is_some_and(|c| Arc::ptr_eq(&self.identity, &c.owner))
        {
            *cache = None;
        }
    }
}

impl Index {
    pub(crate) fn clear_semantic_cache(&self) {
        self.semantic_reader
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
    }
}

struct Cache {
    owner: Arc<()>,
    revision: i64,
    data_version: i64,
    content: bool,
    indexed: i64,
    // None remembers the streaming decision for this snapshot.
    rows: Option<CachedRows>,
}

// Only one index may retain vectors in this process, even with several
// handles open. Release the previous allocation before building another.
static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
const SEMANTIC_CACHE_BYTES: i64 = 32 * 1024 * 1024;
const MAX_SEMANTIC_HITS: usize = 200;
// Limit random lookups on large indexes to one full page of candidates.
const MAX_POINT_LOOKUPS: usize = MAX_SEMANTIC_HITS;

struct CachedRows {
    vectors: Vec<u8>,
    files: Vec<CachedFile>,
    has_model: [bool; 2],
}

#[derive(Clone, Copy)]
struct CachedCandidate<'a> {
    file: &'a CachedFile,
    keyword_group: i64,
}

impl CachedRows {
    fn for_model(&self, model: Model) -> impl Iterator<Item = (CachedCandidate<'_>, &[u8])> {
        let mut groups = [0; crate::search::KEYWORD_SLOTS];
        let mut start = 0;
        let mut blob = &[][..];
        self.files.iter().filter_map(move |file| {
            let end = file.end as usize;
            let begin = std::mem::replace(&mut start, end);
            if file.model != model {
                return None;
            }
            // Resolve repeats before applying filters. The file that
            // introduced this vector may be outside the requested scope.
            if begin != end {
                blob = &self.vectors[begin..end];
            }
            // Update each slot before filtering, even when the file that
            // replaced a previous group in this slot will be skipped.
            let group = &mut groups[file.keyword_slot as usize];
            if !file.same_keywords {
                *group = file.id;
            }
            let candidate = CachedCandidate {
                file,
                keyword_group: *group,
            };
            Some((candidate, blob))
        })
    }
}

struct CachedFile {
    id: i64,
    mtime: i64,
    model: Model,
    // End of the packed buffer after this file. An unchanged offset
    // reuses the last blob of this model.
    end: u32,
    keyword_slot: u8,
    // Matches the previous file in this model and slot up to ASCII digits.
    same_keywords: bool,
    keywords: crate::search::CachedKeywords,
}

fn select_vectors(table: &str) -> String {
    format!(
        "SELECT v.id, v.model, v.vec, f.name, f.name_py, f.parent, f.mtime
         FROM {table} v JOIN files f ON f.id = v.id WHERE length(v.vec) > 0"
    )
}

fn load_snapshot(conn: &Connection, table: &str, budget: i64) -> Result<(i64, Option<CachedRows>)> {
    // The INTEGER PRIMARY KEY bounds the row count, even with gaps. Read
    // the two ends of the B-tree in the same snapshot as the join. The
    // larger endpoint width is only a hint, verified before each copy.
    let (first, last, width): (i64, i64, i64) = conn.query_row(
        &format!(
            "SELECT coalesce((SELECT min(id) FROM {table}), 1),
                    coalesce((SELECT max(id) FROM {table}), 0),
                    coalesce(max((SELECT length(vec) FROM {table} ORDER BY id LIMIT 1),
                                 (SELECT length(vec) FROM {table} ORDER BY id DESC LIMIT 1)), 0)"
        ),
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let span = last.saturating_sub(first).saturating_add(1);
    let estimate = span.saturating_mul(width);
    let trial = if width > 0 && estimate <= budget {
        match load_rows(conn, table, span, estimate, budget, Some(width))? {
            RowLoad::Ready(count, rows) => return Ok((count, Some(rows))),
            other => other,
        }
    } else {
        RowLoad::Retry
    };

    let (indexed, bytes) = conn.query_row(
        &format!(
            "SELECT count(*), coalesce(sum(length(vec)), 0) FROM {table} WHERE length(vec) > 0"
        ),
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    // Don't repeat a join that exhausted the text budget.
    if matches!(trial, RowLoad::OverBudget) && (indexed, bytes) == (span, estimate) {
        return Ok((indexed, None));
    }
    let rows = match load_rows(conn, table, indexed, bytes, budget, None)? {
        RowLoad::Ready(_, rows) => Some(rows),
        RowLoad::OverBudget => None,
        RowLoad::Retry => unreachable!("exact vector totals need no width estimate"),
    };
    Ok((indexed, rows))
}

enum RowLoad {
    Ready(i64, CachedRows),
    OverBudget,
    Retry,
}

fn load_rows(
    conn: &Connection,
    table: &str,
    indexed: i64,
    vector_bytes: i64,
    budget: i64,
    width: Option<i64>,
) -> Result<RowLoad> {
    let mut remaining = budget - vector_bytes - indexed * std::mem::size_of::<CachedFile>() as i64;
    if remaining < 0 {
        return Ok(RowLoad::OverBudget);
    }
    let mut vectors = Vec::with_capacity(vector_bytes as usize);
    let mut unread = vector_bytes;
    let mut files: Vec<CachedFile> = Vec::with_capacity(indexed as usize);
    let mut last_file = [[None; crate::search::KEYWORD_SLOTS]; 2];
    let mut last = [0..0, 0..0];
    // Count nonempty vectors in the same pass, even across ID gaps. A
    // missing file or unknown model still costs a row and its raw bytes.
    // Unlike the streaming query, keep orphans and use the nullable file ID.
    let mut stmt = conn.prepare(&format!(
        "SELECT f.id, v.model, v.vec, f.name, f.name_py, f.parent, f.mtime
         FROM {table} v LEFT JOIN files f ON f.id = v.id WHERE length(v.vec) > 0"
    ))?;
    let mut rows = stmt.query([])?;
    let mut nonempty = 0;
    while let Some(r) = rows.next()? {
        nonempty += 1;
        let raw = r.get_ref(2)?;
        // Verify the width before skipping any row. Fall back to SQLite's
        // exact lengths for unexpected storage types, including orphan rows.
        if let Some(limit) = width {
            if !matches!(raw, rusqlite::types::ValueRef::Blob(b) if b.len() as i64 <= limit) {
                return Ok(RowLoad::Retry);
            }
        }
        let Some(id) = r.get::<_, Option<i64>>(0)? else {
            continue;
        };
        let Some(model) = Model::from_i64(r.get(1)?) else {
            continue;
        };
        let name = r.get_ref(3)?.as_str()?;
        let name_py = r.get_ref(4)?.as_str()?;
        let parent = r.get_ref(5)?.as_str()?;
        remaining -= (name.len() + name_py.len() + parent.len()) as i64;
        if remaining < 0 {
            return Ok(RowLoad::OverBudget);
        }
        let blob = raw.as_blob()?;
        unread -= blob.len() as i64;
        let previous = &mut last[model as usize];
        if &vectors[previous.clone()] != blob {
            *previous = vectors.len()..vectors.len() + blob.len();
            vectors.extend_from_slice(blob);
        }
        let keywords = crate::search::CachedKeywords::new(name, name_py, parent);
        let keyword_slot = keywords.slot();
        let same_keywords = last_file[model as usize][keyword_slot]
            .replace(files.len())
            .is_some_and(|i| keywords.same_except_digits(&files[i].keywords));
        files.push(CachedFile {
            id,
            mtime: r.get(6)?,
            model,
            end: vectors.len() as u32,
            keyword_slot: keyword_slot as u8,
            same_keywords,
            keywords,
        });
    }
    // A shorter vector or a skipped row can leave part of the estimate
    // unused. Release it without rereading the joined rows.
    if unread != 0 {
        vectors.shrink_to_fit();
        files.shrink_to_fit();
    }
    // Only nonempty blobs reach this loop, so an untouched range means
    // the model has no rows. Avoid a second full scan of a one-model index.
    let has_model = last.map(|range| !range.is_empty());
    Ok(RowLoad::Ready(
        nonempty,
        CachedRows {
            vectors,
            files,
            has_model,
        },
    ))
}

#[derive(Debug)]
struct ScoreCandidate {
    score: f32,
    semantic: f32,
    keyword: f32,
    rank: crate::search::TitleRank,
    mtime: i64,
    id: i64,
}

impl PartialEq for ScoreCandidate {
    fn eq(&self, other: &Self) -> bool {
        self.score.total_cmp(&other.score) == std::cmp::Ordering::Equal
            && self.rank == other.rank
            && self.mtime == other.mtime
            && self.id == other.id
    }
}

impl Eq for ScoreCandidate {}

impl Ord for ScoreCandidate {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.score
            .total_cmp(&other.score)
            .then_with(|| other.rank.cmp(&self.rank))
            .then_with(|| self.mtime.cmp(&other.mtime))
            .then_with(|| other.id.cmp(&self.id))
    }
}

impl PartialOrd for ScoreCandidate {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

/// Below this similarity a match is noise.
const MIN_SCORE: f32 = 0.30;

/// Meaning remains the dominant signal. A quarter of the score is reserved
/// for exact title, pinyin and folder evidence, which keeps a clearly named
/// Chinese file above an accidental body-only neighbour without turning
/// semantic search into another keyword search.
pub(crate) const SEMANTIC_WEIGHT: f32 = 0.75;
pub(crate) const KEYWORD_WEIGHT: f32 = 0.25;

struct Scorer<'a> {
    words: &'a crate::search::Relevance,
    queries: &'a [Option<Vec<f32>>; 2],
    own: Model,
    allowed: Option<&'a std::collections::HashSet<i64>>,
    limit: usize,
    best: BinaryHeap<Reverse<ScoreCandidate>>,
    // SQLite invalidates the borrowed blob on the next step. Keep just
    // the last vector and dot per model, never the file rank.
    last_dot: [(Vec<u8>, f32); 2],
}

impl<'a> Scorer<'a> {
    fn cutoff(&self) -> f32 {
        if self.best.len() == self.limit {
            self.best.peek().unwrap().0.score
        } else {
            MIN_SCORE
        }
    }

    fn query(&self, id: i64, model: Model, blob: &[u8]) -> Option<&'a [f32]> {
        if self.allowed.is_some_and(|ids| !ids.contains(&id)) {
            return None;
        }
        let q = self.queries[model as usize].as_ref()?;
        // A dimension mismatch has zero similarity. Even a perfect
        // title contributes only 0.25, below MIN_SCORE. Never copy such a blob.
        if blob.len() != q.len() + 4 {
            return None;
        }
        Some(q)
    }

    fn similarity(&mut self, id: i64, model: Model, blob: &[u8]) -> Option<f32> {
        let q = self.query(id, model, blob)?;
        let (last, dot) = &mut self.last_dot[model as usize];
        if last.as_slice() != blob {
            *dot = dequant_dot(blob, q);
            last.clear();
            last.extend_from_slice(blob);
        }
        let value = *dot;
        self.adjusted(model, value)
    }

    fn adjusted(&self, model: Model, mut semantic: f32) -> Option<f32> {
        if model != self.own {
            semantic *= 0.85;
        }
        // Even perfect keyword evidence cannot rescue a weaker row.
        // Keep equality: a tie can still win on title, time or ID.
        if semantic * SEMANTIC_WEIGHT + KEYWORD_WEIGHT < self.cutoff() {
            return None;
        }
        Some(semantic)
    }

    fn consider_cached(
        &mut self,
        ranker: &mut crate::search::CachedRanker<'_>,
        candidate: CachedCandidate<'_>,
        dot: f32,
    ) {
        let file = candidate.file;
        if let Some(semantic) = self.adjusted(file.model, dot) {
            let (rank, keyword) = ranker.rank_group(
                file.keyword_slot as usize,
                candidate.keyword_group,
                &file.keywords,
            );
            self.offer(file.id, semantic, rank, keyword, file.mtime);
        }
    }

    fn scan_cached(&mut self, rows: &CachedRows) {
        let mut ranker = self.words.cached_ranker();
        // The query's own language has no cross-language penalty. Scoring
        // it first can raise the cutoff before we visit the other model.
        let other = match self.own {
            Model::Zh => Model::En,
            Model::En => Model::Zh,
        };
        for model in [self.own, other] {
            if !rows.has_model[model as usize] {
                continue;
            }
            let Some(query) = self.queries[model as usize].as_deref() else {
                continue;
            };
            let allowed = self.allowed;
            let width = query.len() + 4;
            let candidates = rows.for_model(model).filter(|(candidate, blob)| {
                blob.len() == width && allowed.is_none_or(|ids| ids.contains(&candidate.file.id))
            });
            let mut last = (&[][..], 0.0);
            // If even the packed bytes of both models cannot fill a dot
            // batch, score long runs directly instead of staging the files.
            if rows.files.len() >= DOT_FILES && rows.vectors.len() / DOT_ROWS < width {
                for (file, blob) in candidates {
                    if !std::ptr::eq(blob, last.0) {
                        last = (blob, dequant_dot(blob, query));
                    }
                    self.consider_cached(&mut ranker, file, last.1);
                }
                continue;
            }
            let mut candidates = candidates.peekable();
            let Some(&(first, blob)) = candidates.peek() else {
                continue;
            };
            // Initialize the scratch space once per model. Only the filled
            // prefixes are read, including when the final batch is partial.
            let mut files = [(first, 0); DOT_FILES];
            let mut blobs = [blob; DOT_ROWS];
            while let Some((file, blob)) = candidates.next() {
                // The previous batch may have ended partway through a run.
                if std::ptr::eq(blob, last.0) {
                    self.consider_cached(&mut ranker, file, last.1);
                    continue;
                }
                // Repeats share a dot lane, but keep every candidate in scan
                // order for text evidence, cutoff updates and tie-breaking.
                files[0] = (file, 0);
                blobs[0] = blob;
                let mut count = 1;
                let mut n = 1;
                while n < DOT_ROWS && count < DOT_FILES {
                    let Some((file, blob)) = candidates.next() else {
                        break;
                    };
                    if !std::ptr::eq(blob, blobs[n - 1]) {
                        blobs[n] = blob;
                        n += 1;
                    }
                    files[count] = (file, n - 1);
                    count += 1;
                }
                let dots = cached_dots(&blobs[..n], query);
                for &(file, lane) in &files[..count] {
                    self.consider_cached(&mut ranker, file, dots[lane]);
                }
                last = (blobs[n - 1], dots[n - 1]);
            }
        }
    }

    fn scan_row(&mut self, r: &rusqlite::Row<'_>) -> Result<()> {
        let id = r.get(0)?;
        let Some(model) = Model::from_i64(r.get(1)?) else {
            return Ok(());
        };
        if let Some(semantic) = self.similarity(id, model, r.get_ref(2)?.as_blob()?) {
            self.consider(
                id,
                semantic,
                r.get_ref(3)?.as_str()?,
                r.get_ref(4)?.as_str()?,
                r.get_ref(5)?.as_str()?,
                r.get(6)?,
            );
        }
        Ok(())
    }

    fn consider(
        &mut self,
        id: i64,
        semantic: f32,
        name: &str,
        key: &str,
        parent: &str,
        mtime: i64,
    ) {
        let (rank, keyword) = self.words.semantic_rank(name, key, parent);
        self.offer(id, semantic, rank, keyword, mtime);
    }

    fn offer(
        &mut self,
        id: i64,
        semantic: f32,
        rank: crate::search::TitleRank,
        keyword: f32,
        mtime: i64,
    ) {
        let score = (semantic * SEMANTIC_WEIGHT + keyword * KEYWORD_WEIGHT).min(1.0);
        if score < self.cutoff() {
            return;
        }
        let candidate = Reverse(ScoreCandidate {
            score,
            semantic,
            keyword,
            rank,
            mtime,
            id,
        });
        if self.best.len() < self.limit {
            self.best.push(candidate);
        } else if candidate < *self.best.peek().unwrap() {
            *self.best.peek_mut().unwrap() = candidate;
        }
    }
}

pub fn semantic_search(index: &Index, req: &SemanticRequest) -> Result<SemanticResponse> {
    semantic_search_scoped(index, req, None)
}

pub fn semantic_search_scoped(
    index: &Index,
    req: &SemanticRequest,
    paths: Option<&[String]>,
) -> Result<SemanticResponse> {
    let started = Instant::now();
    let limit = if req.limit == 0 {
        40
    } else {
        req.limit.min(MAX_SEMANTIC_HITS)
    };
    let mut filters = crate::search::parse(&req.query);
    filters.exact_paths = paths.map(serde_json::to_string).transpose()?;
    let words = crate::search::Relevance::new(&filters);
    let query = std::mem::take(&mut filters.terms).join(" ");
    let empty = |indexed| SemanticResponse {
        hits: vec![],
        indexed,
        took_us: started.elapsed().as_micros() as u64,
    };
    let Some(emb) = embedder() else {
        return Ok(empty(semantic_count(index)?));
    };
    if query.is_empty() {
        return Ok(empty(semantic_count(index)?));
    }
    // Both models: a Chinese query can still match an English file name when
    // the English model knows the words, and vice versa.
    let qv = emb.embed(&[(Model::Zh, query.clone()), (Model::En, query.clone())])?;
    let mut qs: [Option<Vec<f32>>; 2] = [None, None];
    for (slot, v) in qs.iter_mut().zip(qv) {
        *slot = v.and_then(|mut v| normalize(&mut v).then_some(v));
    }
    // Querying the model of the query's own language counts fully; the other
    // model is a weaker signal.
    let own = Model::for_text(&query);

    // All writers, including Index::conn, are external to this read-only
    // connection. Check its version, filters, scores and files in one WAL snapshot.
    let mut slot = index
        .semantic_reader
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let reader = match slot.as_mut() {
        Some(reader) => reader,
        None => slot.insert(Reader {
            conn: crate::index::open_semantic_reader(index.path())?,
            identity: Arc::new(()),
        }),
    };
    let conn = reader.conn.transaction()?;
    let content = index.content_search_enabled();
    let table = vector_table(content);
    let revision = get_meta_i64(&conn, "vec_rev")?.unwrap_or(0);
    let data_version: i64 = conn.query_row("PRAGMA data_version", [], |r| r.get(0))?;
    let allowed = crate::search::semantic_filter(&conn, &filters, &req.kinds)?;
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let current = cache.as_ref().is_some_and(|c| {
        Arc::ptr_eq(&reader.identity, &c.owner)
            && c.revision == revision
            && c.data_version == data_version
            && c.content == content
    });
    if !current {
        *cache = None;
        let (indexed, rows) = load_snapshot(&conn, table, SEMANTIC_CACHE_BYTES)?;
        *cache = Some(Cache {
            owner: reader.identity.clone(),
            revision,
            data_version,
            content,
            indexed,
            rows,
        });
    }
    let snapshot = cache.as_ref().unwrap();
    let indexed = snapshot.indexed;
    let mut scores = Scorer {
        words: &words,
        queries: &qs,
        own,
        allowed: allowed.as_ref(),
        limit,
        best: BinaryHeap::with_capacity(limit),
        last_dot: Default::default(),
    };
    if let Some(rows) = &snapshot.rows {
        scores.scan_cached(rows);
        drop(cache);
    } else {
        drop(cache);
        let sql = select_vectors(table);
        // Selective filters already give us row IDs. Avoid reading the
        // entire vector table for a handful of matches on a large index.
        if let Some(ids) = allowed
            .as_ref()
            .filter(|ids| ids.len() <= MAX_POINT_LOOKUPS)
        {
            let mut stmt = conn.prepare(&format!("{sql} AND v.id = ?1"))?;
            for id in ids {
                if let Some(row) = stmt.query([id])?.next()? {
                    scores.scan_row(row)?;
                }
            }
        } else {
            let mut stmt = conn.prepare(&sql)?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                scores.scan_row(row)?;
            }
        }
    }

    let mut get = conn.prepare(&format!(
        "SELECT {} FROM files f WHERE f.id = ?1",
        FileRecord::COLS
    ))?;
    let mut hits = Vec::with_capacity(scores.best.len());
    for Reverse(hit) in scores.best.into_sorted_vec() {
        hits.push(SemanticHit {
            file: get.query_row([hit.id], FileRecord::from_row)?,
            score: hit.score,
            evidence: SemanticEvidence {
                semantic: hit.semantic,
                keyword: hit.keyword,
            },
        });
    }
    Ok(SemanticResponse {
        hits,
        indexed,
        took_us: started.elapsed().as_micros() as u64,
    })
}

/// Drop every vector (when the user turns the feature off, or the model
/// changes after a macOS upgrade).
pub fn clear_vectors(index: &Index) -> Result<()> {
    let mut conn = index.writer()?;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    tx.execute("DELETE FROM vectors", [])?;
    tx.execute("DELETE FROM name_vectors", [])?;
    bump_rev(&tx)?;
    tx.commit()?;
    index.clear_semantic_cache();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describes_files() {
        assert_eq!(
            describe("droneShot_coast-2019.mp4", "/Users/lin/Movies/旅行", None),
            "drone Shot coast 2019 · Movies 旅行"
        );
        assert_eq!(describe("年终总结.key", "/a", Some("今年  营收\n增长")), "年终总结 · a · 今年 营收 增长");
    }

    #[test]
    fn quantized_dot_is_close() {
        let mut a = vec![0.3, -0.2, 0.9, 0.1];
        let mut b = vec![0.25, -0.1, 0.8, 0.3];
        normalize(&mut a);
        normalize(&mut b);
        let exact: f32 = a.iter().zip(&b).map(|(x, y)| x * y).sum();
        let approx = dequant_dot(&quantize(&a), &b);
        assert!((exact - approx).abs() < 0.01, "{exact} vs {approx}");
    }

    #[test]
    fn paired_dots_keep_scalar_order_and_each_vectors_scale() {
        let a = quantize(&[0.5, -0.1, -0.5, 0.25, -0.25]);
        let b = quantize(&[-0.3, 0.4, 0.3, 1.0, 0.0]);
        let queries: [&[f32]; 2] = [&[1.0, 1e-8, 1.0, 0.2, -0.1], &[0.3, 0.1, 0.2, -0.5, 1.0]];
        let blobs = [a.as_slice(), b.as_slice()];
        let dots = dot_batch(blobs, queries);
        for ((bytes, q), actual) in blobs.into_iter().zip(queries).zip(dots) {
            let mut sum = 0.0f32;
            for (b, x) in bytes[4..].iter().zip(q) {
                sum += *b as i8 as f32 * x;
            }
            let scale = f32::from_le_bytes(bytes[..4].try_into().unwrap());
            assert_eq!(actual.to_bits(), (sum * scale).to_bits());
        }
    }

    #[test]
    fn cached_dots_preserve_every_scalar_bit_in_full_and_partial_blocks() {
        for dims in [
            0, 1, 2, 3, 4, 5, 8, 15, 16, 17, 31, 32, 33, 510, 512, 1024, 1027,
        ] {
            let q: Vec<_> = (0..dims).map(|i| (i % 29) as f32 / 17.0 - 0.8).collect();
            let bytes: [_; DOT_ROWS] = std::array::from_fn(|row| {
                let mut blob = ((row + 1) as f32 / 127.0).to_le_bytes().to_vec();
                blob.extend((0..dims).map(|i| (i * 89 + row * 23 + 128) as u8));
                blob
            });
            let blobs = bytes.each_ref().map(Vec::as_slice);
            for n in 0..=DOT_ROWS {
                let dots = cached_dots(&blobs[..n], &q);
                // Exercise AVX2 separately on hosts that select AVX-512F.
                #[cfg(target_arch = "x86_64")]
                if n == DOT_ROWS && std::is_x86_feature_detected!("avx2") {
                    // SAFETY: AVX2 was detected above.
                    let narrow = unsafe { avx2_dots(&blobs, &q) };
                    assert_eq!(narrow.map(f32::to_bits), dots.map(f32::to_bits));
                }
                // Always exercise the portable fallback.
                let portable = portable_dots(&blobs[..n], &q);
                for row in 0..DOT_ROWS {
                    let expected = if row < n {
                        dequant_dot(blobs[row], &q)
                    } else {
                        0.0
                    };
                    for value in [dots[row], portable[row]] {
                        assert_eq!(
                            value.to_bits(),
                            expected.to_bits(),
                            "dims={dims} n={n} row={row}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn cached_blocks_and_streaming_agree_after_filters_and_dimension_changes() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE files(id INTEGER PRIMARY KEY, name, name_py, parent, mtime);
             CREATE TABLE vectors(id INTEGER PRIMARY KEY, model, vec);
             INSERT INTO vectors VALUES
                (1,1,x'0000803f0100'), (2,0,x'0000803f0001'),
                (3,1,x'0000803f0100'), (4,1,x'00'),
                (5,1,x'0000803f0101'), (6,0,x'0000803f0001'),
                (7,0,x'0000803f000001'), (8,1,x'0000803f0100'),
                (9,1,x'0000803f0100'), (10,0,x'0000803f000001');
             INSERT INTO files SELECT id, CASE WHEN id=9 THEN 'snow.txt' ELSE 'a' END,
                '', '/docs', id FROM vectors;",
        )
        .unwrap();
        // Interleave both models, then cross full blocks and partial tails.
        // The small scale keeps the best title in the original fixture.
        for id in 11..=84 {
            let mut blob = 0.01f32.to_le_bytes().to_vec();
            blob.extend([id, 0]);
            db.execute(
                "INSERT INTO vectors VALUES (?1, ?1 % 2, ?2)",
                params![id, blob],
            )
            .unwrap();
            db.execute(
                "INSERT INTO files VALUES (?1,'snow-' || ?1 || '.txt','','/docs',?1)",
                [id],
            )
            .unwrap();
        }
        // Two full 16-row batches plus a tail, with a per-vector scale
        // and three dimensions beyond the last 16-byte tile.
        for id in 85..=120 {
            let mut blob = (0.01 + (id % 3) as f32 * 0.001).to_le_bytes().to_vec();
            blob.extend((0..35).map(|i| ((id + i) % 23) as u8));
            db.execute("INSERT INTO vectors VALUES (?1, 0, ?2)", params![id, blob])
                .unwrap();
            db.execute("INSERT INTO files VALUES (?1,'b','','/docs',?1)", [id])
                .unwrap();
        }
        // Interleave a second series. "slow" and "snow" have the same
        // initial and lengths, so they replace each other in one slot.
        db.execute_batch(
            "UPDATE files SET name = 'note-' || id || '.txt' WHERE id IN (15, 23);
             UPDATE files SET name = 'slow-' || id || '.txt' WHERE id IN (17, 19);
             UPDATE files SET parent = '/doca' WHERE id IN (25, 29);
             UPDATE files SET parent = '/docb' WHERE id IN (27, 31);",
        )
        .unwrap();
        let bytes: i64 = db
            .query_row("SELECT sum(length(vec)) FROM vectors", [], |r| r.get(0))
            .unwrap();
        let (indexed, cached) = load_snapshot(&db, "vectors", 16384).unwrap();
        assert_eq!(indexed, 120);
        let cached = cached.unwrap();
        // IDs 3, 6 and 9 reuse six bytes each. ID 10 reuses ID 7's seven.
        assert_eq!(cached.vectors.len(), bytes as usize - 3 * 6 - 7);
        // Skip the leaders of the numbered and plain runs. IDs 3 and 8
        // share a vector and text, while ID 9 shares only the vector.
        let groups: Vec<_> = cached
            .for_model(Model::En)
            .filter(|(c, _)| matches!(c.file.id, 3 | 8 | 9 | 13 | 19 | 23 | 29 | 31 | 83))
            .map(|(c, _)| (c.file.id, c.keyword_group))
            .collect();
        assert_eq!(
            groups,
            [
                (3, 1),
                (8, 1),
                (9, 9),
                (13, 11),
                (19, 17),
                (23, 15),
                (29, 25),
                (31, 27),
                (83, 21)
            ]
        );
        // Exercise both batch boundaries against the streaming oracle below.
        // Runs of 65 fill all dot lanes. A longer run then crosses the
        // file cap, and the last few distinct vectors leave a partial batch.
        let mut end = 120i64;
        // The two wide runs take the direct path even with all the
        // shorter, dimension-mismatched vectors in the same cache.
        for group in 0..DOT_ROWS + 7 {
            let (count, dims) = match group {
                0..DOT_ROWS => (65, 35),
                n if n == DOT_ROWS + 1 => (DOT_FILES + 3, 35),
                n if n >= DOT_ROWS + 5 => (DOT_FILES / 2, 256),
                _ => (2, 35),
            };
            let mut blob = 0.001f32.to_le_bytes().to_vec();
            blob.resize(4 + dims, 90 + group as u8);
            for _ in 0..count {
                end += 1;
                db.execute("INSERT INTO vectors VALUES (?1, 0, ?2)", params![end, blob])
                    .unwrap();
                db.execute(
                    "INSERT INTO files VALUES (?1, 'note-' || ?1, '', '/docs', ?1 % 7)",
                    [end],
                )
                .unwrap();
            }
        }
        let (indexed, cached) = load_snapshot(&db, "vectors", SEMANTIC_CACHE_BYTES).unwrap();
        assert_eq!(indexed, end);
        let cached = cached.unwrap();
        assert!(cached.vectors.len() < DOT_ROWS * (256 + 4));
        let words = crate::search::Relevance::new(&crate::search::parse("snow"));
        let numbered = crate::search::Relevance::new(&crate::search::parse("snow-79"));
        let folder = crate::search::Relevance::new(&crate::search::parse("snow doca"));
        // Exclude first occurrences of vectors and numbered titles.
        let subset = (3..=end)
            .filter(|&id| !matches!(id, 8 | 11 | 12 | 17 | 21) && id % 5 != 0)
            .collect();
        for zh in [
            Some(vec![0.0, 1.0]),
            Some(vec![0.6, 0.0, 0.8]),
            Some(vec![1.0 / 6.0; 35]),
            Some(vec![1.0 / 32.0; 256]),
            None,
        ] {
            let queries = [zh, Some(vec![0.8, -0.6])];
            for (allowed, own) in [
                (None, Model::En),
                (Some(&subset), Model::En),
                (None, Model::Zh),
                (Some(&subset), Model::Zh),
            ] {
                // Only file 79 matches the numbered stem. Reusing the
                // first surviving title in its run would lose that match.
                for (words, limit, first) in [
                    (&words, 1, 9),
                    (&words, 10, 9),
                    (&words, 120, 9),
                    (&words, end as usize, 9),
                    (&numbered, 1, 79),
                    (&numbered, 120, 79),
                    // Only one of the interleaved folders contributes evidence.
                    (&folder, 120, 9),
                ] {
                    let run = |packed| {
                        let mut scores = Scorer {
                            words,
                            queries: &queries,
                            own,
                            allowed,
                            limit,
                            best: BinaryHeap::with_capacity(limit),
                            last_dot: Default::default(),
                        };
                        if packed {
                            scores.scan_cached(&cached);
                        } else {
                            let mut stmt = db.prepare(&select_vectors("vectors")).unwrap();
                            let mut rows = stmt.query([]).unwrap();
                            while let Some(row) = rows.next().unwrap() {
                                scores.scan_row(row).unwrap();
                            }
                        }
                        scores
                            .best
                            .into_sorted_vec()
                            .into_iter()
                            .map(|Reverse(h)| {
                                (
                                    h.id,
                                    h.rank,
                                    h.score.to_bits(),
                                    h.semantic.to_bits(),
                                    h.keyword.to_bits(),
                                )
                            })
                            .collect::<Vec<_>>()
                    };
                    let packed = run(true);
                    assert_eq!(packed, run(false));
                    if own == Model::En {
                        assert_eq!(packed[0].0, first);
                    }
                }
            }
        }
    }

    #[test]
    fn top_k_keeps_cutoff_ties_and_exact_evidence() {
        let words = crate::search::Relevance::new(&crate::search::parse("snow"));
        let queries = [Some(vec![-1.0]), Some(vec![1.0])];
        let mut scores = Scorer {
            words: &words,
            queries: &queries,
            own: Model::En,
            allowed: None,
            limit: 2,
            best: BinaryHeap::with_capacity(2),
            last_dot: Default::default(),
        };
        let same = quantize(&[1.0]);
        assert_eq!(scores.similarity(1, Model::En, &same), Some(1.0));
        assert_eq!(scores.similarity(1, Model::Zh, &same), None);
        assert_eq!(scores.similarity(2, Model::En, &same), Some(1.0));
        // A low similarity alone does not disqualify an exact title.
        assert!(scores
            .similarity(1, Model::En, &quantize(&[0.05]))
            .is_none());
        let weak = scores.similarity(2, Model::En, &quantize(&[0.10])).unwrap();
        scores.consider(2, weak, "snow.txt", "", "", 10);
        assert_eq!(scores.best.peek().unwrap().0.keyword, 1.0);
        for (id, time) in [(7, 10), (5, 20), (1, 10), (3, 20), (2, 5)] {
            scores.consider(id, 0.9, "note", "", "", time);
            assert!(scores.best.len() <= 2);
        }
        let hits = scores.best.into_sorted_vec();
        assert_eq!((hits[0].0.id, hits[1].0.id), (3, 5));
        assert_eq!((hits[0].0.semantic, hits[0].0.keyword), (0.9, 0.0));
    }

    #[test]
    fn snapshot_checks_the_count_and_raw_size_before_reusing_rows() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE files(id INTEGER PRIMARY KEY, name, name_py, parent, mtime);
             CREATE TABLE vectors(id INTEGER PRIMARY KEY, model, vec);
             INSERT INTO files VALUES (1,'雪','','',1),(2,'a','','',2);",
        )
        .unwrap();
        let file_bytes = std::mem::size_of::<CachedFile>() as i64;
        let load = |budget| load_snapshot(&db, "vectors", budget).unwrap();
        let (indexed, empty) = load(0);
        assert_eq!((indexed, empty.unwrap().files.len()), (0, 0));

        db.execute_batch("INSERT INTO vectors VALUES (1,0,x'11'),(2,0,x'11');")
            .unwrap();
        // Repeats share storage, but both vectors count against admission.
        let budget = 2 * file_bytes + 4 + 2;
        let (indexed, cached) = load(budget);
        let rows = cached.unwrap();
        assert_eq!((indexed, rows.files.len(), rows.vectors.len()), (2, 2, 1));
        assert!(load(budget - 1).1.is_none());

        // Sampling the wider end can predict streaming even though an
        // exact fit exists. Check both orders and release excess capacity.
        for id in [2, 1] {
            db.execute(
                "UPDATE vectors SET vec = CASE WHEN id = ?1 THEN x'223344' ELSE x'11' END",
                [id],
            )
            .unwrap();
            let (indexed, cached) = load(budget + 2);
            let rows = cached.unwrap();
            assert_eq!((indexed, rows.files.len(), rows.vectors.len()), (2, 2, 4));
            assert!(load(budget + 1).1.is_none());
            assert_eq!(load(4096).1.unwrap().vectors.len(), 4);
        }

        // Neither end reveals a wider vector in the middle. Never publish
        // the partial join when it runs out of reserved bytes.
        db.execute_batch(
            "UPDATE vectors SET vec = CASE WHEN id=2 THEN x'223344' ELSE x'11' END;
             INSERT INTO vectors VALUES (3,0,x'11');
             INSERT INTO files VALUES (3,'b','','',3);",
        )
        .unwrap();
        let budget = 3 * file_bytes + 5 + 5;
        assert_eq!(load(budget).1.unwrap().vectors.len(), 5);
        assert!(load(budget - 1).1.is_none());

        // Empty vectors do not count. Orphans and unknown models count
        // towards admission and indexed, but yield no candidates.
        db.execute_batch(
            "UPDATE vectors SET vec = CASE WHEN id=3 THEN x'' ELSE x'11' END;
             INSERT INTO vectors VALUES (4,0,x'11'),(5,2,x'11');
             INSERT INTO files VALUES (5,'c','','',5);",
        )
        .unwrap();
        let budget = 4 * file_bytes + 4 + 4;
        let (indexed, cached) = load(budget);
        assert_eq!((indexed, cached.unwrap().files.len()), (4, 2));
        assert!(load(budget - 1).1.is_none());
        assert_eq!(load(4096).0, 4);
        db.execute("UPDATE vectors SET vec = x''", []).unwrap();
        let (indexed, empty) = load(0);
        assert_eq!((indexed, empty.unwrap().files.len()), (0, 0));
    }

    #[test]
    fn trial_counts_nonempty_vectors_before_skipping_unusable_files() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE files(id INTEGER PRIMARY KEY, name, name_py, parent, mtime);
             CREATE TABLE vectors(id INTEGER PRIMARY KEY, model, vec);
             INSERT INTO files VALUES (0,'a','','',1),(2,'b','','',2),
                                      (4,'c','','',3),(5,'d','','',4);
             INSERT INTO vectors VALUES (0,0,x'11'),(2,0,x''),(3,0,x'22'),
                                        (4,9,x'33'),(5,0,x'11');",
        )
        .unwrap();
        // ID 1 is absent, 2 is empty, 3 is an orphan and 4 has no known model.
        let trial = || load_rows(&db, "vectors", 6, 6, 4096, Some(1)).unwrap();
        let RowLoad::Ready(count, rows) = trial() else {
            panic!("a sparse snapshot within the reservation should finish in one pass");
        };
        assert_eq!(count, 4);
        assert_eq!(rows.files.iter().map(|f| f.id).collect::<Vec<_>>(), [0, 5]);
        assert_eq!(rows.vectors, [0x11]);
        let budget = 4 * std::mem::size_of::<CachedFile>() as i64 + 4 + 2;
        for id in [3, 4] {
            db.execute(
                "UPDATE vectors SET vec = zeroblob(1024) WHERE id = ?1",
                [id],
            )
            .unwrap();
            assert!(matches!(trial(), RowLoad::Retry));
            let (count, rows) = load_snapshot(&db, "vectors", budget + 1022).unwrap();
            assert_eq!(count, 4);
            assert!(rows.is_none());
            let (_, rows) = load_snapshot(&db, "vectors", budget + 1023).unwrap();
            assert_eq!(rows.unwrap().files.len(), 2);
            db.execute("UPDATE vectors SET vec = x'11' WHERE id = ?1", [id])
                .unwrap();
        }
    }

    #[test]
    fn snapshot_handles_gaps_and_extreme_ids_without_counting_the_span() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE files(id INTEGER PRIMARY KEY, name, name_py, parent, mtime);
             CREATE TABLE vectors(id INTEGER PRIMARY KEY, model, vec);
             INSERT INTO files VALUES (1,'a','','',1),(3,'b','','',3);
             INSERT INTO vectors VALUES (1,0,x'11'),(3,1,x'22');",
        )
        .unwrap();
        let budget = 2 * std::mem::size_of::<CachedFile>() as i64 + 4;
        let check = || {
            for limit in [budget - 1, budget, 4096] {
                let (indexed, rows) = load_snapshot(&db, "vectors", limit).unwrap();
                assert_eq!(indexed, 2);
                assert_eq!(rows.is_some(), limit >= budget);
                if let Some(rows) = rows {
                    assert_eq!(rows.files.len(), 2);
                    assert_eq!(rows.has_model, [true, true]);
                }
            }
        };
        check();
        for table in ["files", "vectors"] {
            db.execute(
                &format!("UPDATE {table} SET id = CASE WHEN id=1 THEN ?1 ELSE ?2 END"),
                params![i64::MIN, i64::MAX],
            )
            .unwrap();
        }
        check();
    }

    #[test]
    fn packed_cache_counts_utf8_bytes_and_never_publishes_a_prefix() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE files(id PRIMARY KEY, name, name_py, parent, mtime);
             CREATE TABLE vectors(id PRIMARY KEY, model, vec);
             INSERT INTO files VALUES (1,'雪','','/a',5),(2,'花','hua','/b',7);
             INSERT INTO vectors VALUES (1,0,x'11'),(2,1,x'2233');",
        )
        .unwrap();
        let budget = 2 * std::mem::size_of::<CachedFile>() as i64 + 3 + 5 + 8;
        assert!(load_snapshot(&db, "vectors", budget - 1)
            .unwrap()
            .1
            .is_none());
        let rows = load_snapshot(&db, "vectors", budget).unwrap().1.unwrap();
        assert_eq!(rows.files.len(), 2);
        assert_eq!(rows.has_model, [true, true]);
        let mut start = 0;
        for file in rows.files {
            let expected: &[u8] = if file.id == 1 { &[0x11] } else { &[0x22, 0x33] };
            assert_eq!(&rows.vectors[start..file.end as usize], expected);
            start = file.end as usize;
        }
        for (model, expected) in [(0, [true, false]), (1, [false, true]), (2, [false, false])] {
            db.execute("UPDATE vectors SET model = ?1", [model])
                .unwrap();
            let rows = load_snapshot(&db, "vectors", budget).unwrap().1.unwrap();
            assert_eq!(rows.has_model, expected);
        }
    }

    #[cfg(unix)]
    fn test_helper(dir: &std::path::Path, script: &str) -> HelperEmbedder {
        use std::os::unix::fs::PermissionsExt;
        let bin = dir.join("helper");
        std::fs::write(&bin, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        HelperEmbedder::new(bin)
    }

    #[cfg(unix)]
    #[test]
    fn cancelling_stops_model_discovery_and_embedding_before_timeout() {
        let dir = tempfile::tempdir().unwrap();
        let helper = test_helper(dir.path(), "exec sleep 30");
        for discover in [true, false] {
            let cancel = Arc::new(AtomicBool::new(false));
            let signal = cancel.clone();
            let stop = std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(100));
                signal.store(true, std::sync::atomic::Ordering::Release);
            });
            let start = Instant::now();
            if discover {
                assert!(helper.signature_cancellable(Model::En, &cancel).is_none());
            } else {
                let items = [(Model::En, "sample".repeat(200_000))];
                assert!(helper.embed_cancellable(&items, &cancel).is_err());
                assert!(helper.session.lock().unwrap().is_none());
            }
            assert!(start.elapsed() < std::time::Duration::from_secs(5));
            stop.join().unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_hanging_helper_times_out_and_the_next_batch_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let helper = test_helper(dir.path(), r#"
            if [ ! -f "$0.started" ]; then
                : > "$0.started"
                exec sleep 30
            fi
            IFS= read -r line
            printf '1,0,0,0,0,0,0,0\n'
        "#);
        let cancel = AtomicBool::new(false);
        let t = Instant::now();
        let items = [(Model::En, "a".repeat(1 << 20))];
        let err = helper.embed_with_timeout(&items, Duration::from_millis(500), &cancel).unwrap_err();
        assert!(err.to_string().contains("timed out"));
        assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());
        assert!(helper.session.lock().unwrap().is_none());
        let items = [(Model::En, "retry".into())];
        assert!(helper.embed_with_timeout(&items, Duration::from_secs(5), &cancel).unwrap()[0].is_some());
    }

    #[cfg(unix)]
    #[test]
    fn helper_answers_are_read_leniently_but_vectors_strictly() {
        let dir = tempfile::tempdir().unwrap();
        let helper = test_helper(dir.path(), r#"
            IFS= read -r line; printf '1,0,0,0,0,0,0,0\n'
            IFS= read -r line; printf '\377\n'
            IFS= read -r line; printf '1,x,0,0,0,0,0,0,0\n'
            IFS= read -r line; printf '\n'
            IFS= read -r line; printf '0,1,0,0,0,0,0,0\n'
        "#);
        let items: Vec<_> = (0..5).map(|i| (Model::En, format!("s{i}"))).collect();
        let v = helper.embed_with_timeout(&items, Duration::from_secs(5), &AtomicBool::new(false)).unwrap();
        assert_eq!(v.iter().map(Option::is_some).collect::<Vec<_>>(), [true, false, false, false, true]);
    }

    #[cfg(unix)]
    #[test]
    fn a_helper_that_answers_then_hangs_is_not_waited_for() {
        let dir = tempfile::tempdir().unwrap();
        let helper = test_helper(dir.path(), "IFS= read -r line\nprintf '1,0,0,0,0,0,0,0\\n'\nexec sleep 30");
        let t = Instant::now();
        let items = [(Model::En, "a".into())];
        let r = helper.embed_with_timeout(&items, Duration::from_millis(500), &AtomicBool::new(false));
        drop(helper);
        assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());
        assert!(r.unwrap()[0].is_some());
    }

    #[cfg(unix)]
    #[test]
    fn streaming_helper_reuses_one_process_until_refresh() {
        let dir = tempfile::tempdir().unwrap();
        let helper = test_helper(dir.path(), r#"
            n=0
            while IFS= read -r line; do
                n=$((n+1))
                printf '%d,0,0,0,0,0,0,0\n' "$n"
            done
        "#);
        let items = [(Model::En, "first\npart".into()), (Model::Zh, "第二\u{2028}行\t".into())];
        assert_eq!(embed_input(&items), "en\tfirst part\nzh\t第二 行\n");
        let first = |v: &Option<Vec<f32>>| v.as_ref().unwrap()[0];
        let out = helper.embed(&items).unwrap();
        assert_eq!((first(&out[0]), first(&out[1])), (1.0, 2.0));
        assert_eq!(first(&helper.embed(&items[..1]).unwrap()[0]), 3.0);
        helper.refresh();
        assert!(helper.session.lock().unwrap().is_none());
        assert_eq!(first(&helper.embed(&items[..1]).unwrap()[0]), 1.0);
    }

    #[cfg(unix)]
    #[test]
    fn truncated_answer_discards_the_entire_session() {
        let dir = tempfile::tempdir().unwrap();
        let helper = test_helper(dir.path(), r#"
            IFS= read -r line; printf '1,0,0,0,0,0,0,0\n'
            IFS= read -r line; printf '2,0,0,0,0,0,0,0'
        "#);
        let items = [(Model::En, "a".into()), (Model::En, "b".into())];
        assert!(helper.embed(&items).is_err());
        assert!(helper.session.lock().unwrap().is_none());
        assert_eq!(helper.embed(&items[..1]).unwrap()[0].as_ref().unwrap()[0], 1.0);
    }

    #[test]
    fn picks_model() {
        assert_eq!(Model::for_text("北海道 snow"), Model::Zh);
        assert_eq!(Model::for_text("drone shot"), Model::En);
    }
}
