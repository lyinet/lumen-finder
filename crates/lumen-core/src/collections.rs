//! Smart collections: files that gather themselves by what they are, not where
//! they live. Each collection is a fixed rule over the name and, for documents,
//! PDFs and images, the words inside them (OCR text included).

use crate::index::{FileRecord, Index};
use crate::kind::Kind;
use anyhow::Result;
use rusqlite::{types::Value, Connection};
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

impl Rule {
    // A LIKE match must contain each literal run. Use one run per pattern
    // as a candidate, then let LIKE check prefixes, wildcards and case.
    fn name_sources(&self, args: &mut Vec<Value>) -> Vec<String> {
        let mut long = Vec::new();
        let mut short = Vec::new();
        let mut sources = Vec::new();
        for pattern in self.names {
            let literal = pattern
                .split(['%', '_'])
                .max_by_key(|s| s.chars().count())
                .unwrap_or_default();
            let terms = if literal.chars().nth(2).is_some() {
                &mut long
            } else if !literal.is_empty() && literal.chars().all(crate::cjk::is_cjk) {
                &mut short
            } else {
                // CV% has no trigram or CJK token.
                sources.push("SELECT id FROM files WHERE name LIKE ?".to_owned());
                args.push(Value::Text((*pattern).into()));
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
            terms.push(term);
        }
        for (table, terms) in [("files_fts", long), ("files_cjk", short)] {
            if !terms.is_empty() {
                sources.push(format!(
                    "SELECT rowid AS id FROM {table} WHERE {table} MATCH ?"
                ));
                args.push(Value::Text(format!("name : ({})", terms.join(" OR "))));
            }
        }
        sources
    }

    fn candidate_files(sources: &[String]) -> String {
        // A name may match both indexes. Merge sorted rowids once. LIMIT -1
        // keeps SQLite from discarding the ordering inside the join.
        format!(
            "({} ORDER BY 1 LIMIT -1) hits CROSS JOIN files f ON f.id = hits.id",
            sources.join(" UNION ")
        )
    }

    fn content_match(&self, enabled: bool) -> Option<String> {
        if !enabled {
            return None;
        }
        let expr = self
            .phrases
            .iter()
            .filter_map(|p| crate::cjk::match_expr(p))
            .collect::<Vec<_>>()
            .join(" OR ");
        (!expr.is_empty()).then_some(expr)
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

    fn name_filter(&self, args: &mut Vec<Value>) -> String {
        // Number the parameters so both branches can reuse them.
        self.names
            .iter()
            .map(|pattern| {
                args.push(Value::Text((*pattern).into()));
                format!("f.name LIKE ?{}", args.len())
            })
            .collect::<Vec<_>>()
            .join(" OR ")
    }

    fn filter(&self, body: Option<String>, args: &mut Vec<Value>) -> String {
        let mut matches = self.name_filter(args);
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
        body: Option<String>,
        args: &mut Vec<Value>,
    ) -> String {
        let kinds = self.kind_filter();
        let names = self.name_filter(args);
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

    // Test the same size and kind thresholds as the summary, stopping
    // as soon as the covering kind index has enough rows.
    fn page_candidates(
        &self,
        conn: &Connection,
        body: Option<&str>,
        args: &mut Vec<Value>,
    ) -> Result<Option<String>> {
        if !crate::index::cjk_ready(conn)? {
            return Ok(None);
        }
        let total: i64 = conn
            .prepare_cached("SELECT count(*) FROM files")?
            .query_row([], |row| row.get(0))?;
        let threshold = total / 10;
        let kinds = self.kind_filter();
        let sql = format!("SELECT 1 FROM files f WHERE {kinds} LIMIT 1 OFFSET ?");
        if total < 1024 || !conn.prepare_cached(&sql)?.exists([threshold])? {
            return Ok(None);
        }

        // For dense hits the kind index can stop when the page fills. Probe
        // raw hits without sorting or joining. Overlaps affect only the plan.
        let sources = self.name_sources(args);
        let mut probe = sources.join(" UNION ALL ");
        let name_params = args.len();
        if let Some(expr) = body {
            probe.push_str(" UNION ALL SELECT rowid FROM content_fts WHERE content_fts MATCH ?");
            args.push(Value::Text(expr.to_owned()));
        }
        probe.push_str(" LIMIT 1 OFFSET ?");
        args.push(Value::Integer(threshold));
        let dense = conn
            .prepare_cached(&probe)?
            .exists(rusqlite::params_from_iter(args.iter()))?;
        if dense {
            args.clear();
            return Ok(None);
        }
        args.truncate(name_params);
        Ok(Some(Self::candidate_files(&sources)))
    }
}

pub fn rule(id: &str) -> Option<&'static Rule> {
    RULES.iter().find(|r| r.id == id)
}

impl Index {
    /// How many files each collection holds right now.
    pub fn collections(&self) -> Result<Vec<CollectionStat>> {
        let content = self.content_search_enabled();
        self.memo(if content { "collections" } else { "collections_names" }, |conn| {
            // The covering kind index gives cheap counts. For common kinds
            // following it in mtime order evicts the small reader's pages.
            let mut counts = [0i64; Kind::ALL.len()];
            let mut total = 0;
            {
                let mut stmt = conn.prepare("SELECT kind, count(*) FROM files GROUP BY kind")?;
                let mut rows = stmt.query([])?;
                while let Some(row) = rows.next()? {
                    let count: i64 = row.get(1)?;
                    total += count;
                    if let Some(kind) = Kind::from_i64(row.get(0)?) {
                        counts[kind as usize] = count;
                    }
                }
            }
            // Avoid FTS setup on small indexes. A pending or legacy CJK
            // index can miss short names, so keep the literal scan there.
            let indexed = total >= 1024 && crate::index::cjk_ready(conn)?;
            let mut out = Vec::with_capacity(RULES.len());
            for r in RULES {
                let candidates: i64 = r.kinds.iter().map(|&k| counts[k as usize]).sum();
                if candidates == 0 {
                    out.push(CollectionStat { id: r.id, files: 0, bytes: 0, latest: 0 });
                    continue;
                }
                let body = r.content_match(content);
                let mut args = Vec::new();
                let from = if candidates <= total / 10 {
                    "files f".to_owned()
                } else if indexed {
                    Rule::candidate_files(&r.name_sources(&mut args))
                } else {
                    "files f NOT INDEXED".to_owned()
                };
                let rows = r.matching_rows("f.size, f.mtime", &from, body, &mut args);
                let (files, bytes, latest) = conn.query_row(
                    &format!(
                        "SELECT count(*), coalesce(sum(size),0), coalesce(max(mtime),0)
                         FROM ({rows})"
                    ),
                    rusqlite::params_from_iter(args),
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )?;
                out.push(CollectionStat { id: r.id, files, bytes, latest });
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
        let body = r.content_match(self.content_search_enabled());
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
            r.matching_rows(FileRecord::COLS, &from, body, &mut args)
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
