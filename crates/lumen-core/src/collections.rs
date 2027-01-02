//! Smart collections: files that gather themselves by what they are, not where
//! they live. Each collection is a fixed rule over the name and, for documents,
//! PDFs and images, the words inside them (OCR text included).

use crate::index::{FileRecord, Index};
use crate::kind::Kind;
use anyhow::Result;
use rusqlite::{types::Value, Connection, OptionalExtension, Statement};
use serde::Serialize;

pub struct Rule {
    pub id: &'static str,
    kinds: &'static [Kind],
    /// SQL LIKE patterns over the file name (ASCII is case-insensitive).
    names: &'static [&'static str],
    /// Phrases inside the text; any one is enough.
    phrases: &'static [&'static str],
}

use Kind::*;

pub const RULES: &[Rule] = &[
    Rule {
        id: "invoices",
        kinds: &[Pdf, Image, Document, Spreadsheet],
        names: &["%发票%", "%invoice%", "%receipt%", "%收据%", "%账单%", "%報銷%", "%报销%", "%領収書%"],
        phrases: &["发票代码", "发票号码", "价税合计", "電子發票", "invoice number", "invoice no", "amount due", "total due"],
    },
    Rule {
        id: "contracts",
        kinds: &[Pdf, Document, Image],
        names: &["%合同%", "%合約%", "%协议%", "%協議%", "%契約%", "%contract%", "%agreement%", "NDA%", "% NDA%", "%-NDA%"],
        phrases: &["本合同", "本合約", "甲方", "乙方", "双方协商", "this agreement", "hereinafter referred"],
    },
    Rule {
        id: "ids",
        kinds: &[Image, Pdf],
        names: &["%证件%", "%身份证%", "%身分證%", "%身份證%", "%护照%", "%護照%", "%驾照%", "%驾驶证%", "%户口%", "%passport%", "%id card%", "%id_card%", "%idcard%", "%visa%", "%签证%"],
        phrases: &["居民身份证", "國民身分證", "公民身份号码", "passport no", "中华人民共和国护照", "机动车驾驶证"],
    },
    Rule {
        id: "screenshots",
        kinds: &[Image],
        names: &["Screenshot%", "Screen Shot%", "截屏%", "屏幕快照%", "截图%", "CleanShot%", "スクリーンショット%"],
        phrases: &[],
    },
    Rule {
        id: "resumes",
        kinds: &[Pdf, Document],
        names: &["%简历%", "%簡歷%", "%resume%", "%résumé%", "CV%", "% CV%", "%-CV%", "%履歴書%"],
        phrases: &["工作经历", "教育背景", "work experience"],
    },
];

#[derive(Debug, Clone, Serialize)]
pub struct CollectionStat {
    pub id: &'static str,
    pub files: i64,
    pub bytes: i64,
    pub latest: i64,
}

const MIN_INDEXED_FILES: i64 = 1024;
const FILE_COUNT_SQL: &str = "SELECT count(*) FROM files";

#[derive(Clone, Copy)]
struct NameIndex {
    pending: i64,
    // Ten percent of the files in this snapshot.
    threshold: i64,
}

impl NameIndex {
    fn kind_limit(self) -> i64 {
        self.threshold.max(self.pending)
    }

    // For a few renames the extra join and LIKE checks cost more than
    // merging the IDs. Cap this shortcut even when 10% is a large batch.
    fn merge_all_pending(self) -> bool {
        self.pending < 256 && self.pending <= self.threshold
    }
}

#[derive(Default)]
struct NameSources {
    queries: Vec<String>,
    // Only these patterns can be missing from the current name indexes.
    pending_patterns: Vec<&'static str>,
}

// Only zero, the 10% cutoff and the pending queue size affect the plan.
// Stop at the first row beyond the larger cutoff. SQLite evaluates the
// exact count only if the offset probe ran out of rows for this kind.
fn summary_candidates(conn: &Connection, limit: i64) -> Result<[i64; RULES.len()]> {
    let mut count_kind = conn.prepare(
        "SELECT coalesce(
             (SELECT ?2 + 1 FROM files WHERE kind=?1 LIMIT 1 OFFSET ?2),
             (SELECT count(*) FROM files WHERE kind=?1)
         )",
    )?;
    let mut counts = [-1; Kind::ALL.len()];
    let mut candidates = [0; RULES.len()];
    for (rule, sum) in RULES.iter().zip(&mut candidates) {
        for &kind in rule.kinds {
            let n = &mut counts[kind as usize];
            if *n < 0 {
                *n = count_kind.query_row([kind.as_i64(), limit], |row| row.get(0))?;
            }
            *sum += *n;
            if *sum > limit {
                break;
            }
        }
    }
    Ok(candidates)
}

// A batch at either end of the library can have very different names
// from the rest. Seek once per ID range, skipping gaps without counting
// the same file twice. Only called for at least MIN_INDEXED_FILES rows.
fn mostly_ascii_names(conn: &Connection) -> Result<bool> {
    const SAMPLES: u64 = 16;
    let (first, last): (i64, i64) = conn.query_row(
        "SELECT (SELECT min(id) FROM files), (SELECT max(id) FROM files)",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    // An odd stride avoids always picking the same side of alternating
    // batches. The last range takes the remainder.
    let stride = (first.abs_diff(last) / SAMPLES) | 1;
    let mut probe = conn.prepare(
        "SELECT octet_length(name) = length(name) FROM files
         WHERE id BETWEEN ?1 AND ?2 ORDER BY id LIMIT 1",
    )?;
    let mut balance = 0;
    for i in 0..SAMPLES {
        let start = first.saturating_add_unsigned(i * stride);
        let end = if i + 1 == SAMPLES {
            last
        } else {
            start.saturating_add_unsigned(stride - 1)
        };
        if let Some(ascii) = probe.query_row([start, end], |row| row.get(0)).optional()? {
            balance += if ascii { 1 } else { -1 };
        }
    }
    Ok(balance > 0)
}

// Only after the initial backfill does cjk_pending cover every gap in
// files_cjk. Read the marker and queue in the same snapshot as the hits.
// Beyond half the table, repeated pending-name lookups can cost more
// than a scan, especially when most names contain CJK characters.
fn name_index(conn: &Connection, total: i64) -> Result<Option<NameIndex>> {
    if total < MIN_INDEXED_FILES {
        return Ok(None);
    }
    let pending: Option<i64> = conn
        .prepare_cached(
            "SELECT (SELECT count(*) FROM cjk_pending)
             FROM meta WHERE key='cjk_v1' AND value='1'",
        )?
        .query_row([], |row| row.get(0))
        .optional()?;
    Ok(pending
        .filter(|&n| n <= total / 2)
        .map(|pending| NameIndex {
            pending,
            threshold: total / 10,
        }))
}

// FTS5 builds a combined posting list for prefix matches. Look up a
// bounded number of completions on the same snapshot as the summary.
// The instance view can seek to one occurrence without counting them all.
fn summary_vocab(conn: &Connection) -> rusqlite::Result<Statement<'_>> {
    conn.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS temp.collection_terms
         USING fts5vocab(main, content_fts, 'instance')",
    )?;
    conn.prepare("SELECT term FROM temp.collection_terms WHERE term >= ?1 ORDER BY term LIMIT 1")
}

// Only expand simple English phrases. Keep the original MATCH expression
// for broad prefixes, tokens we cannot quote verbatim, or lookup failures.
fn exact_phrases(stmt: &mut Statement<'_>, phrase: &str) -> Option<Vec<String>> {
    // Bound both the number of new FTS cursors and the generated query size.
    const MAX_TERMS: usize = 4;
    const MAX_BYTES: usize = 64;
    let (head, prefix) = phrase.rsplit_once(' ')?;
    if !phrase.bytes().all(|b| b.is_ascii_lowercase() || b == b' ') || prefix.is_empty() {
        return None;
    }
    let mut lower = prefix.to_owned();
    let mut terms = Vec::new();
    loop {
        let mut rows = stmt.query([&lower]).ok()?;
        let Some(row) = rows.next().ok()? else { break };
        let token = row.get_ref(0).ok()?.as_str().ok()?;
        if !token.starts_with(prefix) {
            break;
        }
        if terms.len() == MAX_TERMS
            || token.len() > MAX_BYTES
            || !token.bytes().all(|b| b.is_ascii_alphanumeric())
        {
            return None;
        }
        terms.push(format!("\"{head} {token}\""));
        // unicode61 never emits NUL. Seek past every occurrence of this
        // token while still visiting longer words with the same prefix.
        lower.clear();
        lower.push_str(token);
        lower.push('\u{1}');
    }
    Some(terms)
}

impl Rule {
    // A LIKE match must contain each literal run. Use one run per pattern
    // as a candidate, then let LIKE check prefixes, wildcards and case.
    fn name_sources(&self, index: NameIndex, args: &mut Vec<Value>) -> NameSources {
        let mut long: Vec<String> = Vec::new();
        let mut short = Vec::new();
        let mut sources = NameSources::default();
        for pattern in self.names {
            let literal = pattern
                .split(['%', '_'])
                .max_by_key(|s| s.chars().count())
                .unwrap_or_default();
            let terms = if literal.chars().nth(2).is_some() {
                &mut long
            } else if !literal.is_empty() && literal.chars().all(crate::cjk::is_cjk) {
                if !index.merge_all_pending() {
                    sources.pending_patterns.push(*pattern);
                }
                &mut short
            } else {
                // Use the exact predicate of the files_cv partial index.
                // The final LIKE still checks every candidate, including
                // those from the trigram and CJK indexes.
                if *pattern == "CV%" {
                    sources
                        .queries
                        .push("SELECT id FROM files WHERE name GLOB '[Cc][Vv]*'".into());
                } else {
                    sources
                        .queries
                        .push("SELECT id FROM files WHERE name LIKE ?".into());
                    args.push(Value::Text((*pattern).into()));
                }
                continue;
            };
            // Long trigram phrases open a posting list for every overlapping
            // triple. Probe only the two ends, then check the full LIKE below.
            let quote = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
            let term = if literal.chars().count() >= 6 {
                let prefix = &literal[..literal.char_indices().nth(3).unwrap().0];
                let suffix = &literal[literal.char_indices().rev().nth(2).unwrap().0..];
                format!("({} AND {})", quote(prefix), quote(suffix))
            } else {
                quote(literal)
            };
            // Both name indexes fold ASCII case. Screenshot% and Screen Shot%
            // probe the same trigrams but still need separate LIKE checks.
            if !terms.iter().any(|other| other.eq_ignore_ascii_case(&term)) {
                terms.push(term);
            }
        }
        for (table, terms) in [("files_fts", long), ("files_cjk", short)] {
            if !terms.is_empty() {
                sources.queries.push(format!(
                    "SELECT rowid AS id FROM {table} WHERE {table} MATCH ?"
                ));
                args.push(Value::Text(format!("name : ({})", terms.join(" OR "))));
            }
        }
        sources
    }

    fn candidate_files(
        &self,
        mut sources: NameSources,
        index: NameIndex,
        args: &mut Vec<Value>,
    ) -> String {
        if !sources.pending_patterns.is_empty() {
            // Trigrams and literal scans are already current. Test only the
            // short CJK patterns on eligible, non-ASCII names before merging.
            let kinds = self.kind_filter();
            let names = Self::name_filter(&sources.pending_patterns, args);
            sources.queries.push(format!(
                "SELECT p.id FROM cjk_pending p CROSS JOIN files f ON f.id = p.id
                 WHERE octet_length(f.name) != length(f.name) AND {kinds} AND ({names})"
            ));
        } else if index.pending > 0 && index.merge_all_pending() {
            // Small queues can merge rowids without a second file lookup.
            sources
                .queries
                .push("SELECT id FROM cjk_pending".to_owned());
        }
        // A file may appear in several sources. Merge sorted rowids once. LIMIT -1
        // keeps SQLite from discarding the ordering inside the join.
        format!(
            "({} ORDER BY 1 LIMIT -1) hits CROSS JOIN files f ON f.id = hits.id",
            sources.queries.join(" UNION ")
        )
    }

    fn content_match(
        &self,
        enabled: bool,
        mut vocab: Option<&mut Statement<'_>>,
    ) -> Option<String> {
        if !enabled {
            return None;
        }
        let mut terms = Vec::new();
        for phrase in self.phrases {
            if let Some(exact) = vocab.as_deref_mut().and_then(|s| exact_phrases(s, phrase)) {
                terms.extend(exact);
            } else if let Some(expr) = crate::cjk::match_expr(phrase) {
                terms.push(expr);
            }
        }
        (!terms.is_empty()).then(|| terms.join(" OR "))
    }

    fn kind_filter(&self) -> String {
        let kinds = self
            .kinds
            .iter()
            .map(|k| k.as_i64().to_string())
            .collect::<Vec<_>>()
            .join(",");
        format!("f.kind IN ({kinds})")
    }

    fn name_filter(patterns: &[&str], args: &mut Vec<Value>) -> String {
        // Number the parameters so both branches can reuse them.
        patterns
            .iter()
            .map(|pattern| {
                args.push(Value::Text((*pattern).into()));
                format!("f.name LIKE ?{}", args.len())
            })
            .collect::<Vec<_>>()
            .join(" OR ")
    }

    fn ascii_first_filter(&self, args: &mut Vec<Value>) -> String {
        // SQLite LIKE folds ASCII case only. An ASCII name cannot match
        // a pattern containing a non-ASCII literal, even with '%' or '_'.
        let (ascii, other): (Vec<_>, Vec<_>) =
            self.names.iter().copied().partition(|p| p.is_ascii());
        if ascii.is_empty() || other.is_empty() {
            return Self::name_filter(self.names, args);
        }
        let ascii = Self::name_filter(&ascii, args);
        let other = Self::name_filter(&other, args);
        format!("{ascii} OR (octet_length(f.name) != length(f.name) AND ({other}))")
    }

    pub(crate) fn search_filter(&self, content: bool, args: &mut Vec<Value>) -> String {
        self.filter(self.content_match(content, None), args)
    }

    fn filter(&self, body: Option<String>, args: &mut Vec<Value>) -> String {
        let mut matches = Self::name_filter(self.names, args);
        if let Some(expr) = body {
            matches
                .push_str(" OR f.id IN (SELECT rowid FROM content_fts WHERE content_fts MATCH ?)");
            args.push(Value::Text(expr));
        }
        format!("{} AND ({matches})", self.kind_filter())
    }

    // Stream disjoint name and text matches into a summary or a page.
    // An IN subquery would materialize every matching body rowid.
    fn matching_rows(
        &self,
        columns: &str,
        from: &str,
        ascii_first: bool,
        body: Option<String>,
        args: &mut Vec<Value>,
    ) -> String {
        let kinds = self.kind_filter();
        let names = if ascii_first {
            self.ascii_first_filter(args)
        } else {
            Self::name_filter(self.names, args)
        };
        let mut sql = format!("SELECT {columns} FROM {from} WHERE {kinds} AND ({names})");
        if let Some(expr) = body {
            args.push(Value::Text(expr));
            sql.push_str(&format!(
                " UNION ALL SELECT {columns} FROM content_fts
                  CROSS JOIN files f ON f.id = content_fts.rowid
                  WHERE content_fts MATCH ? AND {kinds} AND NOT ({names})"
            ));
        }
        sql
    }

    // Probe raw hits without sorting or joining. Overlaps affect only
    // the plan. Pending names still need checking, so add them afterwards.
    fn sparse_candidates(
        &self,
        conn: &Connection,
        index: NameIndex,
        body: Option<&str>,
        args: &mut Vec<Value>,
    ) -> Result<Option<String>> {
        let sources = self.name_sources(index, args);
        let mut probe = sources.queries.join(" UNION ALL ");
        let name_params = args.len();
        if let Some(expr) = body {
            probe.push_str(" UNION ALL SELECT rowid FROM content_fts WHERE content_fts MATCH ?");
            args.push(Value::Text(expr.to_owned()));
        }
        probe.push_str(" LIMIT 1 OFFSET ?");
        args.push(Value::Integer(index.threshold));
        let dense = conn
            .prepare_cached(&probe)?
            .exists(rusqlite::params_from_iter(args.iter()))?;
        if dense {
            args.clear();
            return Ok(None);
        }
        args.truncate(name_params);
        Ok(Some(self.candidate_files(sources, index, args)))
    }

    // Stop as soon as the covering kind index has enough rows. A page
    // can use that index directly if the queue covers as many or more rows.
    fn page_candidates(
        &self,
        conn: &Connection,
        body: Option<&str>,
        args: &mut Vec<Value>,
    ) -> Result<Option<String>> {
        let total: i64 = conn
            .prepare_cached(FILE_COUNT_SQL)?
            .query_row([], |row| row.get(0))?;
        let Some(index) = name_index(conn, total)? else {
            return Ok(None);
        };
        let kinds = self.kind_filter();
        let sql = format!("SELECT 1 FROM files f WHERE {kinds} LIMIT 1 OFFSET ?");
        if !conn.prepare_cached(&sql)?.exists([index.kind_limit()])? {
            return Ok(None);
        }
        self.sparse_candidates(conn, index, body, args)
    }
}

pub fn rule(id: &str) -> Option<&'static Rule> {
    RULES.iter().find(|r| r.id == id)
}

impl Index {
    /// How many files each collection holds right now.
    pub fn collections(&self) -> Result<Vec<CollectionStat>> {
        let content = self.content_search_enabled();
        let key = if content {
            "collections"
        } else {
            "collections_names"
        };
        self.memo(key, |conn| {
            // Keep the planning statements local to this refresh on the small reader.
            let total: i64 = conn.query_row(FILE_COUNT_SQL, [], |row| row.get(0))?;
            let large = total >= MIN_INDEXED_FILES;
            let indexed = name_index(conn, total)?;
            let limit = indexed.map_or(total / 10, NameIndex::kind_limit);
            let candidates = summary_candidates(conn, limit)?;
            // Only sample when a large library needs a full name scan.
            // Length checks cost more than they save on mostly non-ASCII
            // names. Spread the sample across the file ID range.
            // The sample selects a predicate, never excludes rows.
            let ascii_scan = large
                && indexed.is_none()
                && candidates.iter().any(|&n| n > total / 10)
                && mostly_ascii_names(conn)?;
            let mut out = Vec::with_capacity(RULES.len());
            // A contentless FTS table still exposes rowids. Avoid opening
            // matching cursors and a vocabulary on an empty text index.
            let content = content
                && (!large
                    || conn
                        .prepare("SELECT 1 FROM content_fts LIMIT 1")?
                        .exists([])?);
            let mut vocab = if content && large {
                summary_vocab(conn).ok()
            } else {
                None
            };
            for (r, candidates) in RULES.iter().zip(candidates) {
                if candidates == 0 {
                    out.push(CollectionStat {
                        id: r.id,
                        files: 0,
                        bytes: 0,
                        latest: 0,
                    });
                    continue;
                }
                let body = r.content_match(content, vocab.as_mut());
                let mut args = Vec::new();
                let from = if candidates <= total / 10 {
                    "files f".to_owned()
                } else if let Some(index) = indexed.filter(|i| i.pending < candidates) {
                    if index.pending <= index.threshold {
                        let sources = r.name_sources(index, &mut args);
                        r.candidate_files(sources, index, &mut args)
                    } else {
                        // With a larger queue, avoid merging dense postings
                        // as well. The body is streamed separately either way.
                        r.sparse_candidates(conn, index, None, &mut args)?
                            .unwrap_or_else(|| "files f NOT INDEXED".to_owned())
                    }
                } else {
                    "files f NOT INDEXED".to_owned()
                };
                let ascii_first = ascii_scan && candidates > total / 10;
                let rows = r.matching_rows("f.size, f.mtime", &from, ascii_first, body, &mut args);
                let (files, bytes, latest) = conn.query_row(
                    &format!(
                        "SELECT count(*), coalesce(sum(size),0), coalesce(max(mtime),0)
                         FROM ({rows})"
                    ),
                    rusqlite::params_from_iter(args),
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )?;
                out.push(CollectionStat {
                    id: r.id,
                    files,
                    bytes,
                    latest,
                });
            }
            Ok(out)
        })
    }

    /// One collection's files, newest first, then by kind and file ID.
    pub fn collection(&self, id: &str, limit: usize, offset: usize) -> Result<Vec<FileRecord>> {
        let Some(r) = rule(id) else { return Ok(Vec::new()) };
        if limit == 0 {
            return Ok(Vec::new());
        }
        let body = r.content_match(self.content_search_enabled(), None);
        let mut args = Vec::new();
        // Keep the readiness check and both name indexes in the same snapshot.
        let mut guard = self.conn();
        let conn = guard.transaction()?;
        // An unbounded request already needs every match.
        let candidates = if limit == usize::MAX {
            None
        } else {
            r.page_candidates(&conn, body.as_deref(), &mut args)?
        };
        let rows = if let Some(from) = candidates {
            r.matching_rows(FileRecord::COLS, &from, false, body, &mut args)
        } else {
            let w = r.filter(body, &mut args);
            format!("SELECT {} FROM files f WHERE {w}", FileRecord::COLS)
        };
        // Break ties the same way as the kind index, even across name and body hits.
        let sql = format!(
            "SELECT {} FROM ({rows}) f ORDER BY f.mtime DESC, f.kind, f.id LIMIT ? OFFSET ?",
            FileRecord::COLS
        );
        args.push(Value::Integer(crate::index::sql_int(limit)));
        args.push(Value::Integer(crate::index::sql_int(offset)));
        let files = conn
            .prepare_cached(&sql)?
            .query_map(rusqlite::params_from_iter(args), FileRecord::from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        conn.commit()?;
        Ok(files)
    }
}

#[test]
fn name_sample_spans_batches_and_skips_empty_ranges() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE files(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
         WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<1024)
         INSERT INTO files SELECT i, CASE WHEN i<=8 OR i=1024 THEN 'a' ELSE '名' END FROM ids;",
    )
    .unwrap();
    assert!(!mostly_ascii_names(&conn).unwrap());
    conn.execute(
        "UPDATE files SET name=CASE name WHEN 'a' THEN '名' ELSE 'a' END",
        [],
    )
    .unwrap();
    assert!(mostly_ascii_names(&conn).unwrap());
    // Uniform alternation gives an 8/8 tie. One more ASCII vote breaks it.
    conn.execute(
        "UPDATE files SET name=CASE id%2 WHEN 1 THEN '名' ELSE 'a' END",
        [],
    )
    .unwrap();
    assert!(!mostly_ascii_names(&conn).unwrap());
    conn.execute("UPDATE files SET name='a' WHERE id=1", [])
        .unwrap();
    assert!(mostly_ascii_names(&conn).unwrap());
    // Two occupied ranges at the signed ID extremes have equal weight.
    conn.execute_batch(
        "UPDATE files SET id=9223372036854775807, name='a' WHERE id=1024;
         UPDATE files SET id=-9223372036854775808+(id-1), name='名' WHERE id<=1023;",
    )
    .unwrap();
    assert!(!mostly_ascii_names(&conn).unwrap());
}

#[test]
fn summary_probes_preserve_kind_cutoffs() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE files(kind INTEGER NOT NULL);
         CREATE INDEX by_kind ON files(kind);",
    )
    .unwrap();
    // Some rules share their first kind, others cross a cutoff only in
    // combination. A large unrelated kind affects the total but no rule.
    for (kind, n) in [
        (Audio, 80),
        (Spreadsheet, 3),
        (Image, 4),
        (Pdf, 6),
        (Document, 7),
    ] {
        for _ in 0..n {
            conn.execute("INSERT INTO files VALUES (?)", [kind.as_i64()])
                .unwrap();
        }
        for limit in 0..=21 {
            let estimates = summary_candidates(&conn, limit).unwrap();
            for (rule, estimate) in RULES.iter().zip(estimates) {
                let sql = format!("SELECT count(*) FROM files f WHERE {}", rule.kind_filter());
                let exact: i64 = conn.query_row(&sql, [], |row| row.get(0)).unwrap();
                assert_eq!(estimate.min(limit + 1), exact.min(limit + 1), "{}", rule.id);
            }
        }
    }
}
