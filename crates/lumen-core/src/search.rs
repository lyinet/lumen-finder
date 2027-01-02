//! Search: free text (names, pinyin, folders) plus inline filters.
//!
//! Query language, all optional and combinable:
//!
//! ```text
//! 合同 2024            words, in any order, all must match (pinyin works: "hetong", "ht")
//! kind:video  类型:视频  only one kind (also: doc, music, pdf, photo, ebook, zip…)
//! ext:pdf               one extension
//! in:Downloads          folder path contains (in:"Application Support" for spaces)
//! >100mb  <=2gb         strict or inclusive size bounds (b, kb, mb, gb, tb)
//! after:2024-03 before:2025   modified date bounds (YYYY, YYYY-MM, YYYY-MM-DD)
//! "exact phrase"        quoted text kept together
//! name:合同             match the name only, never the words inside files
//! cloud:dropbox 云盘:百度  synced by one service (icloud, dropbox, onedrive,
//!                       gdrive, box, baidu, nutstore, or the start of any
//!                       ~/Library/CloudStorage folder name); cloud:any, cloud:none
//! ```
//!
//! Every word matches a file's name, pinyin or folder, or, for documents Lumen
//! has read, the text inside it. Accents do not matter in names (v0.9):
//! "resume" finds "Résumé.png" and "café" finds "Cafe.txt".

use crate::index::{FileRecord, Index};
use crate::kind::Kind;
use anyhow::Result;
use rusqlite::types::Value;
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{BTreeMap, BinaryHeap};

mod cache;
pub(crate) use cache::SearchCache;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Sort {
    #[default]
    Relevance,
    Recent,
    Oldest,
    Largest,
    Name,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SearchRequest {
    pub query: String,
    /// Kinds chosen with the UI chips; combined with any kind: in the text.
    pub kinds: Vec<Kind>,
    pub sort: Sort,
    pub limit: usize,
    pub offset: usize,
    /// Match file names and folders only, not the words inside documents.
    pub names_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<crate::config::ConditionGroup>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchResponse {
    pub hits: Vec<FileRecord>,
    pub total: i64,
    /// How many matches each kind has, ignoring the kind filter: drives the
    /// counts on the filter chips.
    pub kind_counts: BTreeMap<String, i64>,
    /// Main window only. Counts respect all criteria except the result toggle.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_counts: Option<[i64; 6]>,
    pub took_us: u64,
}

// The six positions are shared with resultTypes in app/ui/result-types.js.
// This display classification never changes which files the scanner indexes.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ResultType {
    Documents, Images, Audio, Video, Code, Other, All,
}

impl ResultType {
    fn accepts(self, index: usize) -> bool {
        self == Self::All || self as usize == index
    }
}

// Only suffixes that can be indexed need disambiguating. HTML is stored as
// document, TS as video and CMakeLists.txt as text. Use the same expression
// for grouping, sorted candidates and the page predicate.
fn result_type_sql() -> &'static str {
    static SQL: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
        use ResultType::*;
        let mut sql = format!(
            "CASE WHEN f.ext IN ('htm','html','xhtml','ts') OR
             (f.ext='txt' AND f.name='CMakeLists.txt' COLLATE NOCASE) THEN {}",
            Code as usize
        );
        for kind in Kind::ALL {
            let group = match kind {
                Kind::Document | Kind::Spreadsheet | Kind::Presentation | Kind::Pdf | Kind::Ebook => Documents,
                Kind::Image => Images,
                Kind::Audio => Audio,
                Kind::Video => Video,
                Kind::Archive | Kind::Design => Other,
            };
            sql.push_str(&format!(" WHEN f.kind={} THEN {}", kind.as_i64(), group as usize));
        }
        sql + &format!(" ELSE {} END", Other as usize)
    });
    &SQL
}

/// A dynamic collection card needs neither a result page nor filter chips.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct CollectionSummary {
    pub total: i64,
    pub latest: i64,
}

#[derive(Debug, Default, PartialEq)]
pub(crate) struct Parsed {
    result_type: Option<ResultType>,
    pub terms: Vec<String>,
    /// Terms that must match the name (name:…), never the content.
    pub name_terms: Vec<String>,
    pub kinds: Vec<Kind>,
    pub exts: Vec<String>,
    pub folders: Vec<String>,
    /// Provider ids from cloud:… (see `config::provider_alias`).
    pub clouds: Vec<String>,
    pub min_size: Option<i64>,
    pub max_size: Option<i64>,
    pub after: Option<i64>,
    pub before: Option<i64>,
    pub group: Option<crate::config::ConditionGroup>,
}

/// Use the same quoting, aliases and normalization as the executed saved rule.
pub fn folder_filters(query: &str) -> Vec<String> {
    parse(query).folders
}

pub(crate) fn parse(q: &str) -> Parsed {
    let mut p = Parsed::default();
    // Names and text are stored precomposed: a query pasted in decomposed
    // form (copied from a file name) must match them too.
    let q = crate::nfc(q);
    for tok in tokenize(&q) {
        let (quoted, tok) = match tok {
            Tok::Quoted(s) => (true, s),
            Tok::Word(s) => (false, s),
        };
        if quoted {
            if !tok.is_empty() {
                p.terms.push(tok);
            }
            continue;
        }
        let lower = tok.to_lowercase();
        if let Some((key, val)) = lower.split_once([':', '：']) {
            if !val.is_empty() {
                match key {
                    "kind" | "type" | "类型" | "類型" | "is" => {
                        if let Some(k) = Kind::parse(val) {
                            p.kinds.push(k);
                            continue;
                        }
                    }
                    "name" | "名" | "文件名" | "檔名" | "檔案名稱" => {
                        let orig = tok.split_once([':', '：']).map(|x| x.1).unwrap_or(val).to_string();
                        p.name_terms.push(orig);
                        continue;
                    }
                    "ext" | "后缀" | "後綴" | "副檔名" => {
                        p.exts.push(val.trim_start_matches('.').to_string());
                        continue;
                    }
                    "in" | "folder" | "在" | "資料夾" => {
                        p.folders.push(tok.split_once([':', '：']).map(|x| x.1).unwrap_or(val).to_string());
                        continue;
                    }
                    "cloud" | "云盘" | "雲碟" | "雲端" | "雲端硬碟" | "云" | "雲" => {
                        p.clouds.push(crate::config::provider_alias(val));
                        continue;
                    }
                    "after" | "since" | "之后" | "之後" => {
                        if let Some(t) = parse_date(val, false) {
                            p.after = Some(p.after.map_or(t, |old| old.max(t)));
                            continue;
                        }
                    }
                    "before" | "until" | "之前" => {
                        if let Some(t) = parse_date(val, true) {
                            p.before = Some(p.before.map_or(t, |old| old.min(t)));
                            continue;
                        }
                    }
                    _ => {}
                }
            }
        }
        if let Some(rest) = lower.strip_prefix(['>', '＞']) {
            if let Some(n) = size_bound(rest, true) {
                p.min_size = Some(p.min_size.map_or(n, |old| old.max(n)));
                continue;
            }
        }
        if let Some(rest) = lower.strip_prefix(['<', '＜']) {
            if let Some(n) = size_bound(rest, false) {
                p.max_size = Some(p.max_size.map_or(n, |old| old.min(n)));
                continue;
            }
        }
        p.terms.push(tok);
    }
    p
}

enum Tok {
    Word(String),
    Quoted(String),
}

fn tokenize(q: &str) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quote = false;
    let mut keyed = false;
    for c in q.chars() {
        match c {
            '"' | '“' | '”' => {
                if in_quote {
                    let t = std::mem::take(&mut cur);
                    out.push(if keyed { Tok::Word(t) } else { Tok::Quoted(t) });
                    keyed = false;
                } else if cur.ends_with([':', '：']) {
                    // in:"Application Support", name:"q3 report": the quoted
                    // text is the filter's value, spaces and all. Before, the
                    // key was left as a bare word ("in:") that matched nothing.
                    keyed = true;
                } else if !cur.is_empty() {
                    out.push(Tok::Word(std::mem::take(&mut cur)));
                }
                in_quote = !in_quote;
            }
            c if c.is_whitespace() && !in_quote => {
                if !cur.is_empty() {
                    out.push(Tok::Word(std::mem::take(&mut cur)));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(if in_quote && !keyed { Tok::Quoted(cur) } else { Tok::Word(cur) });
    }
    out
}

/// Convert to an inclusive integer range once. For example, <1.5 bytes
/// permits one byte, while <1 byte permits only a zero-byte placeholder.
fn size_bound(s: &str, lower: bool) -> Option<i64> {
    let inclusive = s.strip_prefix(['=', '＝']);
    let s = inclusive.unwrap_or(s);
    let idx = s.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(s.len());
    let (num, unit) = s.split_at(idx);
    let n: f64 = num.parse().ok()?;
    let mul = match unit.trim() {
        "" | "b" => 1.0,
        "k" | "kb" => 1024.0,
        "m" | "mb" => 1024.0 * 1024.0,
        "g" | "gb" => 1024.0 * 1024.0 * 1024.0,
        "t" | "tb" => 1024.0f64.powi(4),
        _ => return None,
    };
    let bytes = n * mul;
    if bytes >= i64::MAX as f64 {
        return None;
    }
    Some(match (lower, inclusive.is_some()) {
        (true, false) => bytes.floor() as i64 + 1,
        (true, true) => bytes.ceil() as i64,
        (false, false) => bytes.ceil() as i64 - 1,
        (false, true) => bytes.floor() as i64,
    })
}

/// YYYY, YYYY-MM or YYYY-MM-DD (also with / or .), local-agnostic UTC days.
/// `end` gives the first second after the period, for exclusive upper bounds.
fn parse_date(s: &str, end: bool) -> Option<i64> {
    let parts: Vec<&str> = s.split(['-', '/', '.']).collect();
    let y: i64 = parts.first()?.parse().ok()?;
    if parts.len() > 3 || !(1970..=2100).contains(&y) {
        return None;
    }
    let m: i64 = parts.get(1).map(|v| v.parse().ok()).unwrap_or(Some(1))?;
    let d: i64 = parts.get(2).map(|v| v.parse().ok()).unwrap_or(Some(1))?;
    let days = match m {
        2 if y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return None,
    };
    if !(1..=days).contains(&d) {
        return None;
    }
    let start = days_from_civil(y, m, d) * 86_400;
    if !end {
        return Some(start);
    }
    Some(match parts.len() {
        1 => days_from_civil(y + 1, 1, 1) * 86_400,
        2 => {
            let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
            days_from_civil(ny, nm, 1) * 86_400
        }
        _ => start + 86_400,
    })
}

/// Howard Hinnant's days-from-civil.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn like_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    o.push('%');
    for c in s.chars() {
        if matches!(c, '%' | '_' | '\\') {
            o.push('\\');
        }
        o.push(c);
    }
    o.push('%');
    o
}

fn fts_quote(s: &str) -> String {
    // FTS5 reads a NUL as the end of the query: "a\0b" was a syntax error.
    format!("\"{}\"", s.replace('\0', "").replace('"', "\"\""))
}

/// `s` as literal text inside a LIKE pattern.
fn like_lit(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '%' | '_' | '\\') {
            o.push('\\');
        }
        o.push(c);
    }
    o
}

/// Path patterns of the files one provider syncs (see `config::provider_of`,
/// which this mirrors).
fn provider_patterns(id: &str) -> Vec<String> {
    let storage = |name: &str| {
        let n = like_lit(name);
        [format!("%/Library/CloudStorage/{n}/%"), format!("%/Library/CloudStorage/{n}-%"), format!("%/Library/CloudStorage/{n} %")]
    };
    let mut out = Vec::new();
    if id == "icloud" || id == "any" {
        out.push("%/Library/Mobile Documents/com~apple~CloudDocs/%".to_string());
    }
    if id == "any" {
        out.push("%/Library/CloudStorage/%".to_string());
    }
    let home = crate::index::home().map(|h| like_lit(&h.to_string_lossy()));
    for d in crate::config::PROVIDERS.iter().filter(|d| id == "any" || d.id == id) {
        if id != "any" {
            for s in d.storage {
                out.extend(storage(s));
            }
        }
        if let Some(home) = &home {
            out.extend(d.home.iter().map(|h| format!("{home}/{}/%", like_lit(h))));
        }
    }
    if out.is_empty() {
        // Any other File Provider app, by the start of its folder's name.
        out.push(format!("%/Library/CloudStorage/{}%", like_lit(id)));
    }
    out
}

/// The characters an unknown provider's id leaves out of its folder name
/// besides the account part (`config::provider_of` keeps letters and digits
/// only): "pCloud Drive" is `pclouddrive`, "My.Cloud_Sync" `mycloudsync`.
const ID_DROPS: [char; 3] = [' ', '.', '_'];

/// `f.path` with `ID_DROPS` taken out, so the folder name reads as its id.
fn path_without_drops() -> String {
    ID_DROPS.iter().fold("f.path".to_string(), |e, c| format!("replace({e}, '{c}', '')"))
}

fn cloud_where(id: &str) -> (String, Vec<Value>) {
    let known = matches!(id, "any" | "none" | "icloud") || crate::config::PROVIDERS.iter().any(|d| d.id == id);
    if !known {
        // Nothing to match by (`cloud:%`, `cloud:.`): no service is called that.
        if !id.chars().any(char::is_alphanumeric) {
            return ("0".into(), Vec::new());
        }
        // Another File Provider app, by the start of its folder's name as
        // typed ("cloud:pcloud") or as the result's id spells it, without
        // spaces, dots and underscores ("cloud:pclouddrive" for
        // "pCloud Drive"; before, the id a result showed found nothing).
        let squeezed: String = id.chars().filter(|c| !ID_DROPS.contains(c)).collect();
        let sql = format!(
            "(f.path LIKE ? ESCAPE '\\' OR (f.path LIKE '%/Library/CloudStorage/%' AND {} LIKE ? ESCAPE '\\'))",
            path_without_drops()
        );
        let args = vec![
            Value::Text(format!("%/Library/CloudStorage/{}%", like_lit(id))),
            Value::Text(format!("%/Library/CloudStorage/{}%", like_lit(&squeezed))),
        ];
        return (sql, args);
    }
    let pats = provider_patterns(if id == "none" { "any" } else { id });
    let any = vec!["f.path LIKE ? ESCAPE '\\'"; pats.len()].join(" OR ");
    let sql = if id == "none" { format!("NOT ({any})") } else { format!("({any})") };
    (sql, pats.into_iter().map(Value::Text).collect())
}

#[derive(Default)]
struct Where {
    sql: Vec<String>,
    args: Vec<Value>,
    /// Ranked queries can stream a unique MATCH or intersect fully indexed
    /// words before looking up files. Literal fallbacks keep their OR clauses.
    indexed_sources: Vec<String>,
    word_clauses: usize,
}

#[derive(Clone, Copy, PartialEq)]
enum Field {
    Any,
    Name,
    Folder,
}

// SQLite LIKE only ignores ASCII case. At most two characters miss the
// trigram index, so there are at most four upper/lower combinations.
fn short_patterns(term: &str) -> Vec<String> {
    let mut forms = vec![String::new()];
    for c in term.chars() {
        let upper = c.to_uppercase().to_string();
        let lower = c.to_lowercase().to_string();
        if !c.is_ascii() && upper != lower {
            let n = forms.len();
            forms.extend_from_within(..);
            for s in &mut forms[..n] {
                s.push_str(&upper);
            }
            for s in &mut forms[n..] {
                s.push_str(&lower);
            }
        } else {
            for s in &mut forms {
                s.push(c);
            }
        }
    }
    forms.iter().map(|s| like_escape(s)).collect()
}

fn short_cjk(term: &str) -> bool {
    matches!(term.chars().take(3).count(), 1 | 2) && term.chars().all(crate::cjk::is_cjk)
}

impl Where {
    fn word(&mut self, term: &str, field: Field, content: bool, cjk_ready: bool) {
        // SQLite text matching stops at NUL. Never turn a pasted NUL
        // or a lone combining mark into a match-all pattern.
        let folded = crate::fold(term);
        if term.contains('\0') || folded.is_empty() {
            self.sql.push("0".into());
            return;
        }
        let mut ors: Vec<String> = Vec::new();
        let mut sources = Vec::new();
        let mut matches = Vec::new();
        let alternate = (folded != term.to_lowercase() && field != Field::Folder).then_some(folded.as_str());
        for t in std::iter::once(term).chain(alternate) {
            if t.chars().nth(2).is_some() {
                let columns = match field {
                    Field::Any => "",
                    Field::Name => "{name name_py} : ",
                    Field::Folder => "parent : ",
                };
                sources.push("SELECT rowid FROM files_fts WHERE files_fts MATCH ?");
                matches.push(Value::Text(format!("{columns}{}", fts_quote(t))));
            } else if cjk_ready && t.chars().all(crate::cjk::is_cjk) {
                let columns = match field {
                    Field::Any => "",
                    Field::Name => "name : ",
                    Field::Folder => "parent : ",
                };
                sources.push("SELECT rowid FROM files_cjk WHERE files_cjk MATCH ?");
                matches.push(Value::Text(format!("{columns}{}", fts_quote(t))));
            } else if t.chars().all(crate::cjk::is_cjk) {
                // Legacy or pending rows must be searchable before backfill.
                if field != Field::Folder {
                    ors.push("instr(f.name, ?) > 0".into());
                    self.args.push(Value::Text(t.into()));
                }
                if field != Field::Name {
                    ors.push("instr(f.parent, ?) > 0".into());
                    self.args.push(Value::Text(t.into()));
                }
            } else {
                for pat in short_patterns(t) {
                    if field != Field::Folder {
                        ors.push("f.name LIKE ? ESCAPE '\\'".into());
                        self.args.push(Value::Text(pat.clone()));
                        ors.push("f.name_py LIKE ? ESCAPE '\\'".into());
                        self.args.push(Value::Text(pat.clone()));
                    }
                    if field != Field::Name {
                        ors.push("f.parent LIKE ? ESCAPE '\\'".into());
                        self.args.push(Value::Text(pat));
                    }
                }
            }
        }
        if content {
            if let Some(expr) = crate::cjk::match_expr(term) {
                sources.push("SELECT rowid FROM content_fts WHERE content_fts MATCH ?");
                matches.push(Value::Text(expr));
            }
        }
        if !sources.is_empty() {
            let source = sources.join(" UNION ALL ");
            // Don't build a second copy of each subquery if the intersection
            // would exceed bundled SQLite's 500-term compound SELECT limit.
            if ors.is_empty() && self.word_clauses == 1 && sources.len() == 1 {
                // A single MATCH already emits unique rowids. Keep IN for a
                // lone word with alternatives (name plus body or accents).
                self.indexed_sources.push(source.clone());
            } else if ors.is_empty() && (2..=500).contains(&self.word_clauses) {
                // SQLite groups compound SELECTs left to right. Keep every
                // alternative (including body and folded text) inside its word.
                self.indexed_sources
                    .push(format!("SELECT rowid FROM ({source})"));
            }
            // IN already deduplicates rowids. Feed it a single list so even
            // a match in several fields needs only one files lookup.
            ors.push(format!("f.id IN ({source})"));
            self.args.extend(matches);
        }
        self.sql.push(format!("({})", ors.join(" OR ")));
    }

    fn ranked_sql(&self, join: &str) -> String {
        // The words precede all filters, in the same order as their bindings.
        // A literal fallback needs its original OR clause.
        let mut clauses = self.sql.as_slice();
        let mut parts = Vec::new();
        let from = if !self.indexed_sources.is_empty()
            && self.indexed_sources.len() == self.word_clauses
        {
            clauses = &clauses[self.word_clauses..];
            // LIMIT -1 keeps SQLite from dropping the ordering of a joined
            // subquery. It can then merge sorted FTS rowids without temporary
            // trees. Keep files on the lookup side of the join.
            let mut source = self.indexed_sources.join(" INTERSECT ");
            if self.word_clauses > 1 {
                source.push_str(" ORDER BY 1 LIMIT -1");
            }
            format!("({source}) hits CROSS JOIN files f ON f.id = hits.rowid")
        } else {
            "files f".into()
        };
        // Keep broad bounds from driving the query instead of FTS rowids.
        for clause in clauses {
            parts.push(
                clause
                    .replace("f.mtime ", "+f.mtime ")
                    .replace("f.size ", "+f.size "),
            );
        }
        if parts.is_empty() {
            format!("FROM {from} {join}")
        } else {
            format!("FROM {from} {join} WHERE {}", parts.join(" AND "))
        }
    }
}

fn build_where(
    conn: &rusqlite::Connection,
    p: &Parsed,
    extra_kinds: &[Kind],
    with_kinds: bool,
    content: bool,
) -> Result<Where> {
    let mut w = build_words(conn, p, content)?;
    add_filters(conn, &mut w, p, extra_kinds, with_kinds, content)?;
    Ok(w)
}

fn build_words(conn: &rusqlite::Connection, p: &Parsed, content: bool) -> Result<Where> {
    // Read readiness inside the same snapshot as candidates and facets.
    let cjk_ready = p
        .terms
        .iter()
        .chain(&p.name_terms)
        .chain(&p.folders)
        .any(|t| short_cjk(t))
        && crate::index::cjk_ready(conn)?;
    let mut w = Where {
        word_clauses: p.terms.len() + p.name_terms.len() + p.folders.len(),
        ..Default::default()
    };
    for t in &p.terms {
        w.word(t, Field::Any, content, cjk_ready);
    }
    for t in &p.name_terms {
        w.word(t, Field::Name, false, cjk_ready);
    }
    for folder in &p.folders {
        w.word(folder, Field::Folder, false, cjk_ready);
    }
    Ok(w)
}

pub fn valid_condition_group(group: &crate::config::ConditionGroup) -> bool {
    valid_group(group, 0)
}

// Limit imported expressions as well as UI-created ones to eight leaf rules.
fn valid_group(group: &crate::config::ConditionGroup, depth: usize) -> bool {
    use crate::config::CollectionCondition::*;
    if !matches!(group.mode.as_str(), "intersection" | "union" | "difference") {
        return condition_sql(group).is_some();
    }
    depth < 3 && group.conditions.len() == 2 && group.conditions.iter().all(|item| {
        match item {
            Builtin { id } => crate::collections::rule(id).is_some(),
            Rule { name, query, kinds, group } => {
                !name.trim().is_empty() && name.chars().count() <= 120
                    && !name.contains(['\r', '\n', '\0'])
                    && !query.contains('\0') && query.chars().count() <= 2000
                    && kinds.len() <= Kind::ALL.len()
                    && (!query.trim().is_empty() || !kinds.is_empty() || group.is_some())
                    && group.as_ref().is_none_or(|g| valid_group(g, depth + 1))
            }
            _ => false,
        }
    })
}

// Match both operands against the same indexed row in the same transaction.
// Filtering before sorting/paging avoids truncating either side or duplicating
// a file that matched both. Kinds inside a source also apply to facet counts.
fn add_group(
    conn: &rusqlite::Connection,
    w: &mut Where,
    group: &crate::config::ConditionGroup,
    content: bool,
) -> Result<()> {
    use crate::config::CollectionCondition::*;
    if let Some((clause, args)) = condition_sql(group) {
        w.sql.push(clause);
        w.args.extend(args);
        return Ok(());
    }
    if !valid_condition_group(group) {
        w.sql.push("0".into());
        return Ok(());
    }
    let join = match group.mode.as_str() {
        "intersection" => " AND ",
        "union" => " OR ",
        "difference" => " AND NOT ",
        _ => unreachable!(),
    };
    let mut parts = Vec::new();
    for item in &group.conditions {
        let sql = match item {
            Builtin { id } => crate::collections::rule(id).unwrap().search_filter(content, &mut w.args),
            Rule { query, kinds, group, .. } => {
                let mut parsed = parse(query);
                parsed.group = group.clone();
                let operand = build_where(conn, &parsed, kinds, true, content)?;
                w.args.extend(operand.args);
                if operand.sql.is_empty() { "1".into() } else { operand.sql.join(" AND ") }
            }
            _ => unreachable!(),
        };
        parts.push(format!("({sql})"));
    }
    w.sql.push(format!("({})", parts.join(join)));
    Ok(())
}

// Every range is a single, parenthesized OR operand. Bind user text as
// literal substrings, including SQL wildcard characters.
fn condition_sql(group: &crate::config::ConditionGroup) -> Option<(String, Vec<Value>)> {
    use crate::config::CollectionCondition::*;
    let join = match group.mode.as_str() {
        "and" => " AND ",
        "or" => " OR ",
        _ => return None,
    };
    if !(1..=32).contains(&group.conditions.len()) {
        return None;
    }
    let mut clauses = Vec::new();
    let mut args = Vec::new();
    for condition in &group.conditions {
        match condition {
            Rule { .. } | Builtin { .. } => return None,
            Extension { value } => {
                let ext = value.strip_prefix('.').unwrap_or(value);
                if ext.is_empty()
                    || value.len() > 255
                    || !ext
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_+-".contains(&b))
                {
                    return None;
                }
                clauses.push("f.ext = ?".to_string());
                args.push(Value::Text(ext.to_ascii_lowercase()));
            }
            Name { value } | Path { value } => {
                if value.trim().is_empty()
                    || value.chars().count() > 255
                    || value.chars().any(char::is_control)
                {
                    return None;
                }
                let field = if matches!(condition, Name { .. }) {
                    "name"
                } else {
                    "parent"
                };
                clauses.push(format!("instr(lower(f.{field}), ?) > 0"));
                args.push(Value::Text(crate::nfc(value).to_ascii_lowercase()));
            }
            Size { min, max } | Modified { min, max } => {
                let date = matches!(condition, Modified { .. });
                let parse = |s: &str| {
                    if date {
                        if s.len() != 10
                            || s.as_bytes()[4] != b'-'
                            || s.as_bytes()[7] != b'-'
                            || !s
                                .bytes()
                                .enumerate()
                                .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
                        {
                            return None;
                        }
                        parse_date(s, false)
                    } else if s.len() <= 16 && s.bytes().all(|b| b.is_ascii_digit()) {
                        s.parse::<i64>()
                            .ok()
                            .filter(|n| *n <= 9_007_199_254_740_991)
                    } else {
                        None
                    }
                };
                if min.is_empty() && max.is_empty() {
                    return None;
                }
                let lo = if min.is_empty() {
                    i64::MIN
                } else {
                    parse(min)?
                };
                let hi = if max.is_empty() {
                    i64::MAX
                } else {
                    parse(max)? + if date { 86_399 } else { 0 }
                };
                if lo > hi {
                    return None;
                }
                let field = if date { "mtime" } else { "size" };
                clauses.push(format!("(f.{field} BETWEEN ? AND ?)"));
                args.extend([Value::Integer(lo), Value::Integer(hi)]);
            }
        }
    }
    Some((format!("({})", clauses.join(join)), args))
}

fn add_filters(
    conn: &rusqlite::Connection,
    w: &mut Where,
    p: &Parsed,
    extra_kinds: &[Kind],
    with_kinds: bool,
    content: bool,
) -> Result<()> {
    if with_kinds {
        let mut kinds: Vec<Kind> = p.kinds.clone();
        kinds.extend_from_slice(extra_kinds);
        kinds.sort_by_key(|k| k.as_i64());
        kinds.dedup();
        if !kinds.is_empty() {
            let marks = vec!["?"; kinds.len()].join(",");
            w.sql.push(format!("f.kind IN ({marks})"));
            w.args.extend(kinds.iter().map(|k| Value::Integer(k.as_i64())));
        }
    }
    if let Some(group) = &p.group {
        add_group(conn, w, group, content)?;
    }
    if !p.exts.is_empty() {
        let marks = vec!["?"; p.exts.len()].join(",");
        w.sql.push(format!("f.ext IN ({marks})"));
        w.args.extend(p.exts.iter().map(|e| Value::Text(e.clone())));
    }
    for c in &p.clouds {
        let (sql, args) = cloud_where(c);
        w.sql.push(sql);
        w.args.extend(args);
    }
    if let Some(n) = p.min_size {
        w.sql.push("f.size >= ?".into());
        w.args.push(Value::Integer(n));
    }
    if let Some(n) = p.max_size {
        w.sql.push("f.size <= ?".into());
        w.args.push(Value::Integer(n));
    }
    if let Some(t) = p.after {
        w.sql.push("f.mtime >= ?".into());
        w.args.push(Value::Integer(t));
    }
    if let Some(t) = p.before {
        w.sql.push("f.mtime < ?".into());
        w.args.push(Value::Integer(t));
    }
    Ok(())
}

fn request_filters(req: &SearchRequest) -> Parsed {
    let mut parsed = parse(&req.query);
    parsed.group = req.group.clone();
    parsed.kinds.extend_from_slice(&req.kinds);
    parsed.kinds.sort_by_key(|k| k.as_i64());
    parsed.kinds.dedup();
    parsed
}

fn collection_summary(conn: &rusqlite::Connection, key: &cache::Key) -> Result<CollectionSummary> {
    let w = build_where(conn, &key.parsed, &[], true, key.content)?;
    let from = if w.word_clauses > 0 {
        w.ranked_sql("")
    } else if w.sql.is_empty() {
        "FROM files f".into()
    } else {
        // Keep the ordinary kind, size and date indexes available for browsing.
        format!("FROM files f WHERE {}", w.sql.join(" AND "))
    };
    let sql = format!("SELECT count(*), coalesce(max(f.mtime), 0) {from}");
    let mut stmt = conn.prepare_cached(&sql)?;
    Ok(
        stmt.query_row(rusqlite::params_from_iter(w.args.iter()), |row| {
            Ok(CollectionSummary {
                total: row.get(0)?,
                latest: row.get(1)?,
            })
        })?,
    )
}

// Only share the word scan. Metadata-only rules benefit from their own indexes.
fn can_group(a: &cache::Key, b: &cache::Key) -> bool {
    let (p, q) = (&a.parsed, &b.parsed);
    if p.terms.is_empty() && p.name_terms.is_empty() && p.folders.is_empty() {
        return a == b;
    }
    a.content == b.content
        && p.terms == q.terms
        && p.name_terms == q.name_terms
        && p.folders == q.folders
}

fn filtered_summaries(
    conn: &rusqlite::Connection,
    group: &[(usize, cache::Key)],
) -> Result<Vec<CollectionSummary>> {
    let first = &group[0].1;
    let words = build_words(conn, &first.parsed, first.content)?;
    let mut columns = Vec::with_capacity(group.len());
    let mut args = Vec::new();
    for (_, key) in group {
        let mut filters = Where::default();
        add_filters(conn, &mut filters, &key.parsed, &[], true, key.content)?;
        if filters.sql.is_empty() {
            columns.push("count(*), coalesce(max(f.mtime), 0)".into());
        } else {
            let clause = filters.sql.join(" AND ");
            columns.push(format!(
                "count(*) FILTER (WHERE {clause}), coalesce(max(f.mtime) FILTER (WHERE {clause}), 0)"
            ));
            // Both FILTER expressions precede the MATCH bindings in the FROM clause.
            args.extend_from_slice(&filters.args);
            args.extend(filters.args);
        }
    }
    let sql = format!("SELECT {} {}", columns.join(", "), words.ranked_sql(""));
    args.extend(words.args);
    let mut stmt = conn.prepare_cached(&sql)?;
    Ok(stmt.query_row(rusqlite::params_from_iter(args), |row| {
        (0..group.len())
            .map(|i| {
                Ok(CollectionSummary {
                    total: row.get(2 * i)?,
                    latest: row.get(2 * i + 1)?,
                })
            })
            .collect::<rusqlite::Result<Vec<_>>>()
    })?)
}

impl Index {
    /// Count custom collections in request order in one index snapshot.
    /// Sort and pagination only matter when opening a card. A failing rule
    /// leaves its own slot empty and does not hide the other collections.
    pub fn collection_summaries(
        &self,
        requests: &[SearchRequest],
    ) -> Result<Vec<Option<CollectionSummary>>> {
        if requests.is_empty() {
            return Ok(Vec::new());
        }
        let mut guard = self.conn();
        let conn = guard.transaction()?;
        let content = self.content_search_enabled();
        let version = cache::revision(&conn)?;
        let mut out = vec![None; requests.len()];
        // Bound pending keys and the width of a combined SELECT, even for
        // large imported lists. Never keep oversized rules in a group.
        const BATCH: usize = 32;
        for (batch, slots) in requests.chunks(BATCH).zip(out.chunks_mut(BATCH)) {
            let mut groups: Vec<Vec<(usize, cache::Key)>> = Vec::new();
            let mut repeats = Vec::new();
            for (i, req) in batch.iter().enumerate() {
                let key = cache::Key {
                    parsed: request_filters(req),
                    sort: Sort::Recent,
                    content: content && !req.names_only,
                };
                if !cache::eligible(req) {
                    slots[i] = collection_summary(&conn, &key).ok();
                    continue;
                }
                if let Some(summary) = self.lock_search_cache().summary(version, &key) {
                    slots[i] = Some(summary);
                    continue;
                }
                if let Some(group) = groups.iter_mut().find(|g| can_group(&g[0].1, &key)) {
                    if let Some((original, _)) = group.iter().find(|(_, k)| *k == key) {
                        repeats.push((i, *original));
                    } else {
                        group.push((i, key));
                    }
                } else {
                    groups.push(vec![(i, key)]);
                }
            }
            for group in groups {
                let combined = if group.len() > 1 {
                    filtered_summaries(&conn, &group).ok()
                } else {
                    None
                };
                for (j, (i, key)) in group.into_iter().enumerate() {
                    // Retry individually on SQL limits or a broken rule.
                    slots[i] = match &combined {
                        Some(values) => Some(values[j]),
                        None => collection_summary(&conn, &key).ok(),
                    };
                    if let Some(value) = slots[i] {
                        if !key.content || self.content_search_enabled() {
                            self.lock_search_cache().insert_summary(key, value);
                        }
                    }
                }
            }
            for (i, original) in repeats {
                slots[i] = slots[original];
            }
        }
        Ok(out)
    }

    pub fn search(&self, req: &SearchRequest) -> Result<SearchResponse> {
        Ok(self.search_measured(req, true)?.0)
    }

    pub fn search_results(&self, req: &SearchRequest, result_type: ResultType) -> Result<SearchResponse> {
        let limit = if req.limit == 0 { 60 } else { req.limit.min(500) };
        Ok(self.search_window(req, true, limit, limit, Some(result_type))?.0)
    }

    /// Use one read transaction for the displayed rows and the bounded
    /// history. A watcher update between pages must not invent removals.
    pub fn collection_search(&self, req: &SearchRequest) -> Result<SearchResponse> {
        let limit = crate::config::collection_history::MATCH_LIMIT;
        Ok(self.search_window(req, false, limit, 300, None)?.0)
    }

    /// For benchmarks and parity tests. The flag in the result reports a
    /// full page hit. Deriving a page from a ranking counts as a page
    /// miss. Bypassing the cache neither reads nor populates it.
    #[doc(hidden)]
    pub fn search_measured(
        &self,
        req: &SearchRequest,
        use_cache: bool,
    ) -> Result<(SearchResponse, bool)> {
        let limit = if req.limit == 0 { 60 } else { req.limit.min(500) };
        self.search_window(req, use_cache, limit, limit, None)
    }

    fn search_window(
        &self,
        req: &SearchRequest,
        use_cache: bool,
        limit: usize,
        snippet_limit: usize,
        result_type: Option<ResultType>,
    ) -> Result<(SearchResponse, bool)> {
        let started = std::time::Instant::now();
        let mut parsed = request_filters(req);
        parsed.result_type = result_type;

        // Ranking, row lookup and snippets must agree even if a watcher
        // commits a replacement between these queries.
        let mut guard = self.conn();
        let conn = guard.transaction()?;
        let content = self.content_search_enabled() && !req.names_only;
        let key = cache::Key {
            parsed,
            sort: req.sort,
            content,
        };
        let mut window = cache::OpenWindow::new(crate::index::now());
        let cacheable = use_cache && cache::eligible(req);
        let mut selection = None;
        if cacheable {
            let version = cache::revision(&conn)?;
            let mut cache = self.lock_search_cache();
            let cached = cache.get(version, &key, req.offset, limit, window.since);
            if let Some(mut response) = cached {
                drop(cache);
                let offline = cache::page_offline(crate::config::volume_offline);
                refresh_offline(&mut response.hits, offline);
                response.took_us = started.elapsed().as_micros() as u64;
                return Ok((response, true));
            }
            selection = cache.select(version, &key, req.offset, limit, window.since);
        }
        let p = &key.parsed;
        let has_words = !p.terms.is_empty() || !p.name_terms.is_empty();
        // SQLite NOCASE only folds ASCII. Use the same Unicode name sort
        // whether or not the query contains free text.
        let mut ordering = cache::Ranking::None;
        let mut reused = 0;
        let (mut hits, total, kind_counts, result_counts) = if let Some(page) = selection {
            // Inherit the original deadline, including off-page opens.
            window = page.window;
            let mut hits = page.prefix;
            reused = hits.len();
            let mut offline = cache::page_offline(crate::config::volume_offline);
            refresh_offline(&mut hits, &mut offline);
            append_records(&conn, &page.missing, &mut hits, |r| {
                FileRecord::from_row_with_offline(r, &mut offline)
            })?;
            (hits, page.total, page.kind_counts, page.result_counts)
        } else if has_words || req.sort == Sort::Name {
            let (found, ranked_rows) =
                ranked(&conn, &key, limit, req.offset, &mut window, cacheable)?;
            ordering = ranked_rows;
            found
        } else {
            browse(&conn, p, req.sort, limit, req.offset, content)?
        };
        let visible = hits.len().min(snippet_limit);
        let snippets_complete = if content && !p.terms.is_empty() && reused < visible {
            add_snippets(&conn, &mut hits[reused..visible], &p.terms)?
        } else {
            true
        };
        let mut response = SearchResponse {
            hits,
            total,
            kind_counts,
            result_counts,
            took_us: 0,
        };
        if cacheable && snippets_complete {
            let mut cache = self.lock_search_cache();
            if !content || self.content_search_enabled() {
                cache.insert(key, req.offset, limit, window, &response, ordering);
            }
        }
        response.took_us = started.elapsed().as_micros() as u64;
        Ok((response, false))
    }
}

type Found = (Vec<FileRecord>, i64, BTreeMap<String, i64>, Option<[i64; 6]>);

// Mount state may change without a commit to the index.
fn refresh_offline(hits: &mut [FileRecord], mut offline: impl FnMut(&str) -> bool) {
    for hit in hits {
        hit.offline = offline(&hit.path);
    }
}

fn kind_map(counts: impl IntoIterator<Item = (i64, i64)>) -> BTreeMap<String, i64> {
    counts
        .into_iter()
        .filter_map(|(k, n)| Kind::from_i64(k).map(|k| (k.slug().to_string(), n)))
        .collect()
}

/// Apply the very same hard constraints to semantic candidates. Only the
/// free text goes to the model. Do this before top-k, in the same snapshot.
pub(crate) fn semantic_filter(
    conn: &rusqlite::Connection,
    filters: &Parsed,
    kinds: &[Kind],
) -> Result<Option<std::collections::HashSet<i64>>> {
    debug_assert!(filters.terms.is_empty());
    let w = build_where(conn, filters, kinds, true, false)?;
    if w.sql.is_empty() {
        return Ok(None);
    }
    let sql = format!("SELECT f.id FROM files f WHERE {}", w.sql.join(" AND "));
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(w.args.iter()), |r| r.get(0))?;
    Ok(Some(rows.collect::<rusqlite::Result<_>>()?))
}

/// Keep the original weakest-term and total evidence ahead of component
/// matches. More complete components win only between otherwise tied titles.
pub(crate) type TitleRank = (u8, usize, Reverse<usize>);

fn separator(c: char) -> bool {
    matches!(
        c,
        '-' | '_' | '.' | '(' | ')' | '[' | ']' | '{' | '}' | '–' | '—' | '（' | '）' | '【' | '】'
    ) || c.is_whitespace()
}

/// A later occurrence may be a whole component even when the first
/// match is embedded in another word (for example, "cart-art").
fn title_match(title: &str, word: &str) -> Option<(u8, bool)> {
    let mut start = if title.starts_with(word) {
        0
    } else {
        title.find(word)?
    };
    let tier = if start == 0 { 1 } else { 2 };
    // Once a match is known, ASCII titles need only two byte checks.
    // Keep the same separator rules, including vertical tabs.
    let bytes = title.as_bytes();
    let ascii = title.is_ascii();
    loop {
        let end = start + word.len();
        let complete = if ascii {
            (start == 0 || separator(char::from(bytes[start - 1])))
                && (end == bytes.len() || separator(char::from(bytes[end])))
        } else {
            title[..start].chars().next_back().is_none_or(separator)
                && title[end..].chars().next().is_none_or(separator)
        };
        if complete {
            return Some((tier, true));
        }
        // Advance one scalar so overlapping matches in quoted text count.
        start += word.chars().next()?.len_utf8();
        let Some(next) = title[start..].find(word) else {
            return Some((tier, false));
        };
        start += next;
    }
}

// Bound repeated scans for multi-word queries. Longer paths and Unicode
// parents use a single lowercase copy shared by all terms of this candidate.
const SHORT_ASCII_PARENT: usize = 32;

fn folder_contains(parent: &str, word: &str, folded: &mut Option<String>) -> bool {
    if parent.len() > SHORT_ASCII_PARENT || !parent.is_ascii() {
        return folded
            .get_or_insert_with(|| parent.to_lowercase())
            .contains(word);
    }
    let Some((&first, rest)) = word.as_bytes().split_first() else {
        return true;
    };
    let Some(last) = parent.len().checked_sub(word.len()) else {
        return false;
    };
    // The query is already folded. Only consider starts that leave room
    // for the entire word, then compare the remaining bytes.
    let bytes = parent.as_bytes();
    memchr::memchr2_iter(first, first.to_ascii_uppercase(), &bytes[..=last])
        .any(|i| bytes[i + 1..i + word.len()].eq_ignore_ascii_case(rest))
}

const UNMATCHED: u8 = 7;

// A bit represents one or more adjacent UTF-8 byte pairs. Collisions
// can only cause extra work. A set bit never establishes a match.
fn pair_mask(text: &str) -> u64 {
    text.as_bytes().windows(2).fold(0, |mask, pair| {
        let hash = pair[0].to_ascii_lowercase().wrapping_mul(31) ^ pair[1].to_ascii_lowercase();
        mask | 1u64.wrapping_shl(hash.into())
    })
}

// Keep interleaved series of numbered files in a small, fixed working set.
pub(crate) const KEYWORD_SLOTS: usize = 32;

pub(crate) struct CachedKeywords {
    mask: u64,
    // One allocation per file. The semantic cache checks the 32 MiB
    // budget before constructing these UTF-8 byte offsets.
    text: Box<str>,
    name_end: u32,
    key_end: u32,
}

impl CachedKeywords {
    pub(crate) fn new(name: &str, key: &str, parent: &str) -> Self {
        // CJK-only queries see the original text. Other queries can
        // see lowercase text or the folded title stored with the pinyin.
        let both = |text: &str| {
            let raw = pair_mask(text);
            if text.is_ascii() {
                raw
            } else {
                raw | pair_mask(&text.to_lowercase())
            }
        };
        Self {
            mask: both(name) | pair_mask(key) | both(parent),
            text: [name, key, parent].concat().into_boxed_str(),
            name_end: name.len() as u32,
            key_end: (name.len() + key.len()) as u32,
        }
    }

    // Sample both ends so equal-length sibling folders can keep separate
    // series. A slot only selects a candidate, never establishes equality.
    pub(crate) fn slot(&self) -> usize {
        let edge = |byte: Option<&u8>| match byte {
            Some(&b) if !b.is_ascii_digit() => b as usize,
            _ => 0,
        };
        let bytes = self.text.as_bytes();
        let lengths = self.name_end as usize + self.key_end as usize + bytes.len();
        (lengths + edge(bytes.first()) + edge(bytes.last())) % KEYWORD_SLOTS
    }

    // Keep every field boundary and every non-digit byte in place. Replacing
    // an ASCII digit with another cannot change a digit-free match, its word
    // boundaries, the stem, or the split between folded title and pinyin.
    pub(crate) fn same_except_digits(&self, other: &Self) -> bool {
        if self.name_end != other.name_end
            || self.key_end != other.key_end
            || self.text.len() != other.text.len()
        {
            return false;
        }
        let same = |a: &[u8], b: &[u8]| {
            a.iter()
                .zip(b)
                .all(|(&x, &y)| x == y || (x.is_ascii_digit() && y.is_ascii_digit()))
        };
        // Skip unchanged spans of long paths, including across UTF-8 boundaries.
        let (left, tail) = self.text.as_bytes().as_chunks::<32>();
        let (right, other_tail) = other.text.as_bytes().as_chunks::<32>();
        left.iter().zip(right).all(|(x, y)| x == y || same(x, y)) && same(tail, other_tail)
    }
}

pub(crate) struct CachedRanker<'a> {
    words: &'a Relevance,
    masks: Vec<u64>,
    digit_free: bool,
    previous: [Option<(i64, TitleRank, f32)>; KEYWORD_SLOTS],
}

impl CachedRanker<'_> {
    // Each slot tracks its own group of files equal up to digit substitutions.
    // Only reuse text evidence. Vector scores and file tie-breakers vary.
    pub(crate) fn rank_group(
        &mut self,
        slot: usize,
        group: i64,
        file: &CachedKeywords,
    ) -> (TitleRank, f32) {
        if !self.digit_free {
            return self.rank(file);
        }
        if let Some((last, rank, keyword)) = self.previous[slot] {
            if last == group {
                return (rank, keyword);
            }
        }
        let (rank, keyword) = self.rank(file);
        self.previous[slot] = Some((group, rank, keyword));
        (rank, keyword)
    }

    fn rank(&self, file: &CachedKeywords) -> (TitleRank, f32) {
        // Every full term and every CJK pair must be absent to skip
        // scoring. Empty and single-byte terms have zero masks and
        // always reach the normal scorer, as does a query with no terms.
        if !self.masks.is_empty() && self.masks.iter().all(|&m| file.mask & m != m) {
            // Only full terms participate in title ties.
            let sum = usize::from(UNMATCHED) * self.words.terms.len();
            return ((UNMATCHED, sum, Reverse(0)), 0.0);
        }
        let (title_key, parent) = file.text.split_at(file.key_end as usize);
        let (name, key) = title_key.split_at(file.name_end as usize);
        self.words.semantic_rank(name, key, parent)
    }
}

/// Score the weakest term first, then the rest of the evidence. A word
/// found only inside the file must not promote a partial title above a
/// complete title just because the user typed the title word first.
pub(crate) struct Relevance {
    terms: Vec<String>,
    /// Full query terms plus overlapping CJK bigrams. A natural Chinese
    /// sentence rarely equals a filename, while its meaningful two-character
    /// pieces still provide useful title evidence for hybrid search.
    keyword_terms: std::cell::OnceCell<Vec<KeywordTerm>>,
    phrase: String,
    cjk_only: bool,
}

struct KeywordTerm {
    text: String,
    bigram: bool,
}

fn pinyin_tier(py: &str, word: &str) -> Option<u8> {
    if !py.contains(word) {
        return None;
    }
    let mut prefix = false;
    for part in py.split_ascii_whitespace() {
        if part == word {
            return Some(3);
        }
        prefix |= part.starts_with(word);
    }
    Some(if prefix { 4 } else { 5 })
}

impl Relevance {
    pub(crate) fn new(p: &Parsed) -> Self {
        let terms: Vec<_> = p
            .terms
            .iter()
            .chain(&p.name_terms)
            .map(|word| crate::fold(word))
            .collect();
        let phrase = terms.join(" ");
        let cjk_only = terms
            .iter()
            .all(|word| word.chars().all(crate::cjk::is_cjk));
        Self {
            terms,
            keyword_terms: Default::default(),
            phrase,
            cjk_only,
        }
    }

    // An empty list means semantic ranking can borrow the original terms.
    // Plain ranking never needs to check for or build overlapping pairs.
    fn keyword_terms(&self) -> &[KeywordTerm] {
        self.keyword_terms.get_or_init(|| {
            let expands = |term: &String| {
                term.chars().all(crate::cjk::is_cjk) && term.chars().nth(2).is_some()
            };
            if !self.terms.iter().any(expands) {
                return Vec::new();
            }
            let mut keyword_terms = Vec::new();
            for term in &self.terms {
                keyword_terms.push(KeywordTerm {
                    text: term.clone(),
                    bigram: false,
                });
                if expands(term) {
                    let chars: Vec<char> = term.chars().collect();
                    for pair in chars.windows(2) {
                        keyword_terms.push(KeywordTerm {
                            text: pair.iter().collect(),
                            bigram: true,
                        });
                    }
                }
            }
            keyword_terms
        })
    }

    pub(crate) fn rank(&self, name: &str, key: &str, parent: &str) -> TitleRank {
        self.rank_terms::<false>(
            name,
            key,
            parent,
            self.terms.iter().map(|s| (s.as_str(), false)),
        )
        .0
    }

    pub(crate) fn cached_ranker(&self) -> CachedRanker<'_> {
        let expanded = self.keyword_terms();
        let masks = if expanded.is_empty() {
            self.terms.iter().map(|s| pair_mask(s)).collect()
        } else {
            expanded.iter().map(|t| pair_mask(&t.text)).collect()
        };
        CachedRanker {
            words: self,
            masks,
            // The folded phrase also includes name: filters.
            digit_free: !self.phrase.bytes().any(|b| b.is_ascii_digit()),
            previous: [None; KEYWORD_SLOTS],
        }
    }

    /// The semantic heap needs both signals, even when only the title rank
    /// will break a tie. Match each original word once for both purposes.
    pub(crate) fn semantic_rank(&self, name: &str, key: &str, parent: &str) -> (TitleRank, f32) {
        let keywords = self.keyword_terms();
        if keywords.is_empty() {
            return self.rank_terms::<true>(
                name,
                key,
                parent,
                self.terms.iter().map(|term| (term.as_str(), false)),
            );
        }
        let terms = keywords.iter().map(|t| (t.text.as_str(), t.bigram));
        self.rank_terms::<true>(name, key, parent, terms)
    }

    fn rank_terms<'a, const HYBRID: bool>(
        &self,
        name: &str,
        key: &str,
        parent: &str,
        terms: impl Iterator<Item = (&'a str, bool)>,
    ) -> (TitleRank, f32) {
        let (folded, py) = key.split_once('\t').unwrap_or(("", key));
        let lower;
        let title = if self.cjk_only {
            name
        } else if !folded.is_empty() {
            folded
        } else if name
            .chars()
            .all(|c| (c.is_ascii() && !c.is_ascii_uppercase()) || crate::cjk::is_cjk(c))
        {
            name
        } else {
            lower = name.to_lowercase();
            lower.as_str()
        };
        // Defer splitting the extension until a possible stem match
        // (a dot after the phrase) or a prefix needs it for scoring.
        let stem = std::cell::LazyCell::new(|| title.rsplit_once('.').map_or(title, |(s, _)| s));
        if title == self.phrase
            || (title.as_bytes().get(self.phrase.len()) == Some(&b'.') && *stem == self.phrase)
        {
            let keyword = if self.terms.is_empty() { 0.0 } else { 1.0 };
            return ((0, 0, Reverse(0)), keyword);
        }

        let mut components = 0;
        let mut folder = None;
        let mut worst = 0;
        let mut sum = 0;
        let mut best = 0.0f32;
        let mut weighted = 0.0f32;
        let mut weight = 0.0f32;
        for (word, bigram) in terms {
            let matched = if bigram {
                title
                    .contains(word)
                    .then(|| (if title.starts_with(word) { 1 } else { 2 }, false))
            } else {
                title_match(title, word)
            };
            let tier = if let Some((tier, complete)) = matched {
                components += usize::from(complete);
                tier
            } else if self.cjk_only {
                if parent.contains(word) {
                    6
                } else {
                    UNMATCHED
                }
            } else if let Some(tier) = pinyin_tier(py, word) {
                tier
            } else if folder_contains(parent, word, &mut folder) {
                6
            } else {
                UNMATCHED
            };
            // Overlapping CJK pairs contribute to coverage only. Keep the
            // full terms in their original order for the title tie-break.
            if !bigram {
                worst = worst.max(tier);
                sum += tier as usize;
            }
            if HYBRID {
                // A mixed name can retain non-Han CJK characters in its
                // pinyin key. Only keyword evidence uses that key for CJK.
                let signal = if self.cjk_only && tier > 2 {
                    pinyin_tier(py, word).unwrap_or(tier)
                } else {
                    tier
                };
                let evidence = match signal {
                    _ if title == word => 1.0,
                    // Folding can leave an empty term. A prefix extending
                    // into the extension counts as a substring instead.
                    _ if word.is_empty() => 0.92,
                    1 if word.len() <= stem.len() => 0.92,
                    1 | 2 => 0.82,
                    3 => 0.72,
                    4 => 0.60,
                    5 => 0.48,
                    6 => 0.30,
                    _ => 0.0,
                };
                let term_weight = if bigram { 0.55 } else { 1.0 };
                best = best.max(evidence);
                weighted += evidence * term_weight;
                weight += term_weight;
            }
        }
        let coverage = if weight > 0.0 { weighted / weight } else { 0.0 };
        let keyword = (best * 0.65 + coverage * 0.35).min(1.0);
        ((worst, sum, Reverse(components)), keyword)
    }
}

// Every candidate in a query has the same variant. Smaller keys sort first,
// including the file ID as the final deterministic tie-breaker.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum RankKey {
    Relevance(TitleRank, Reverse<i64>, Reverse<i64>, Reverse<i64>),
    Recent(Reverse<i64>),
    Oldest(i64),
    Largest(Reverse<i64>),
    Name(String),
}

type Candidate = (RankKey, i64);

fn pack_tie(time: u32, id: u32) -> u64 {
    (u64::from(!time) << 32) | u64::from(id)
}

// Within one title rank and open history, only descending mtime and
// ascending ID distinguish rows. Keep both in one word so the panel can
// defer sorting just like it does for larger keys.
fn tied_keys(rows: &[Candidate]) -> Option<Vec<u64>> {
    let (RankKey::Relevance(title, opened, last, _), _) = rows.first()? else {
        return None;
    };
    let mut keys = Vec::with_capacity(rows.len());
    for (key, id) in rows {
        let RankKey::Relevance(rank, count, recent, mtime) = key else {
            return None;
        };
        if (rank, count, recent) != (title, opened, last) {
            return None;
        }
        let time = u32::try_from(mtime.0).ok()?;
        let id = u32::try_from(*id).ok()?;
        keys.push(pack_tie(time, id));
    }
    Some(keys)
}

fn tied_ids(rows: &[Candidate]) -> Option<Vec<i64>> {
    let mut keys = tied_keys(rows)?;
    keys.sort_unstable();
    Some(keys.into_iter().map(|key| i64::from(key as u32)).collect())
}

fn tied_window<T: Ord>(keys: &mut [T], skip: usize, len: usize) -> &[T] {
    let stop = skip + len;
    if stop < keys.len() {
        keys.select_nth_unstable(stop);
    }
    let keys = &mut keys[..stop];
    if skip != 0 {
        keys.select_nth_unstable(skip);
    }
    let window = &mut keys[skip..];
    window.sort_unstable();
    window
}

enum TopRows {
    Batch {
        end: usize,
        rows: Vec<Candidate>,
        partitioned: bool,
    },
    Heap {
        end: usize,
        rows: BinaryHeap<Candidate>,
    },
}

impl TopRows {
    // A second window lets us partition in batches. Bound the extra
    // storage to 8,192 keys and avoid buffering extra owned names.
    fn batch_limit(sort: Sort) -> usize {
        match sort {
            Sort::Name => 0,
            _ => 8192,
        }
    }

    fn new(end: usize, sort: Sort, cacheable: bool) -> Self {
        if cacheable && end <= Self::batch_limit(sort) {
            Self::Batch {
                end,
                rows: Vec::new(),
                partitioned: false,
            }
        } else {
            Self::Heap {
                end,
                rows: BinaryHeap::new(),
            }
        }
    }

    fn push(&mut self, candidate: Candidate) {
        match self {
            Self::Batch {
                end,
                rows,
                partitioned,
            } => {
                // Appending better candidates cannot worsen the cutoff.
                // Include the ID in the comparison to break ties.
                let pivot = *end - 1;
                if *partitioned && candidate >= rows[pivot] {
                    return;
                }
                rows.push(candidate);
                if rows.len() == *end * 2 {
                    rows.select_nth_unstable(pivot);
                    rows.truncate(*end);
                    *partitioned = true;
                }
            }
            Self::Heap { end, rows } => {
                if rows.len() < *end {
                    rows.push(candidate);
                } else if let Some(mut worst) = rows.peek_mut() {
                    if candidate < *worst {
                        *worst = candidate;
                    }
                }
            }
        }
    }

    // Before either final partition, try to cover the entire deep window
    // with one relevance group. The row at offset is only a guess. Count
    // every better and worse candidate to prove both boundaries.
    fn tied_batch(&self, offset: usize, limit: usize) -> Option<Vec<i64>> {
        let Self::Batch {
            end,
            rows,
            partitioned,
        } = self
        else {
            return None;
        };
        let end = (*end).min(rows.len());
        let len = end.checked_sub(offset)?;
        if len <= cache::MAIN_PAGE || offset.checked_div(limit)? < cache::RANK_PAGES {
            return None;
        }
        let split = |key: &RankKey| match *key {
            RankKey::Relevance(title, count, last, time) => Some(((title, count, last), time)),
            _ => None,
        };
        let (group, _) = split(&rows[offset].0)?;
        // Before the first partition, adjacent ranks often alternate in
        // mixed input. Skip the extra pass if the next row disagrees.
        if !partitioned && split(&rows[offset + 1].0)?.0 != group {
            return None;
        }
        let mut before = offset;
        let mut after = rows.len() - end;
        let mut used_bits = 0;
        let mut group_len = 0;
        for (key, id) in rows {
            let (prefix, mtime) = split(key)?;
            match prefix.cmp(&group) {
                std::cmp::Ordering::Less => before = before.checked_sub(1)?,
                std::cmp::Ordering::Greater => after = after.checked_sub(1)?,
                std::cmp::Ordering::Equal => {
                    group_len += 1;
                    used_bits |= mtime.0 | *id;
                }
            }
        }
        // Any negative or oversized value sets a high bit in the union.
        // Only narrow after checking the whole group, including skipped rows.
        if u32::try_from(used_bits).is_ok() {
            let mut packed = Vec::with_capacity(group_len);
            for (key, id) in rows {
                let (prefix, mtime) = split(key)?;
                if prefix == group {
                    packed.push(pack_tie(mtime.0 as u32, *id as u32));
                }
            }
            let window = tied_window(&mut packed, before, len);
            return Some(window.iter().map(|&key| i64::from(key as u32)).collect());
        }
        let mut keys = Vec::with_capacity(group_len);
        for (key, id) in rows {
            let (prefix, mtime) = split(key)?;
            if prefix == group {
                keys.push((mtime, *id));
            }
        }
        let window = tied_window(&mut keys, before, len);
        Some(window.iter().map(|&(_, id)| id).collect())
    }

    fn into_vec(self) -> Vec<Candidate> {
        match self {
            Self::Batch { end, mut rows, .. } => {
                if rows.len() > end {
                    rows.select_nth_unstable(end);
                    rows.truncate(end);
                }
                rows
            }
            Self::Heap { rows, .. } => rows.into_vec(),
        }
    }
}

// A lone MATCH streams unique file IDs. Adding a second source makes
// SQLite build a deduplicated IN list even when no document matches.
// Probe in the ranking's snapshot only when dropping the body branch can
// leave a single trigram MATCH. Keep short terms and folded alternatives
// on their usual paths, including the pending CJK fallback.
fn needs_body_index(conn: &rusqlite::Connection, p: &Parsed) -> Result<bool> {
    let [term] = p.terms.as_slice() else {
        return Ok(true);
    };
    if !p.name_terms.is_empty()
        || !p.folders.is_empty()
        || term.chars().nth(2).is_none()
        || term.contains('\0')
        || (!term.is_ascii() && crate::fold(term) != term.to_lowercase())
    {
        return Ok(true);
    }
    let Some(expr) = crate::cjk::match_expr(term) else {
        return Ok(false);
    };
    Ok(conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM content_fts WHERE content_fts MATCH ?)")?
        .query_row([expr], |r| r.get(0))?)
}

fn open_boost(
    row: &rusqlite::Row<'_>,
    count_col: usize,
    window: &mut cache::OpenWindow,
) -> rusqlite::Result<(i64, i64)> {
    match row.get(count_col + 1)? {
        Some(last) if window.recent(last) => Ok((row.get(count_col)?, last)),
        _ => Ok((0, 0)),
    }
}

// Matching IDs often arrive in rowid order. Remember only an interval
// proven empty in this snapshot, so jumps and reverse scans are safe too.
struct SparseOpens<'conn> {
    lookup: rusqlite::CachedStatement<'conn>,
    gap: std::ops::Range<i64>,
}

enum OpenHistory<'conn> {
    Empty,
    Joined,
    Sparse(SparseOpens<'conn>),
}

impl<'conn> OpenHistory<'conn> {
    fn read(conn: &'conn rusqlite::Connection, cacheable: bool) -> rusqlite::Result<Self> {
        use rusqlite::OptionalExtension;

        if !cacheable {
            let any = conn
                .prepare_cached("SELECT EXISTS(SELECT 1 FROM opens)")?
                .query_row([], |r| r.get::<_, bool>(0))?;
            return Ok(if any { Self::Joined } else { Self::Empty });
        }
        // Sample the first 16 gaps. Prefer the join if they average
        // fewer than eight IDs per open. The sample only chooses the
        // lookup strategy, even when later opens are clustered.
        const GAPS: i64 = 16;
        let sample = conn
            .prepare_cached(
                "SELECT id, (SELECT id FROM opens ORDER BY id LIMIT 1 OFFSET ?)
                 FROM opens ORDER BY id LIMIT 1",
            )?
            .query_row([GAPS], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?))
            })
            .optional()?;
        let Some((first, last)) = sample else {
            return Ok(Self::Empty);
        };
        if last.is_some_and(|id| id.saturating_sub(first) < GAPS * 8) {
            return Ok(Self::Joined);
        }
        Ok(Self::Sparse(SparseOpens {
            lookup: conn.prepare_cached(
                "SELECT id, count, last FROM opens WHERE id >= ? ORDER BY id LIMIT 2",
            )?,
            gap: i64::MIN..first,
        }))
    }
}

impl SparseOpens<'_> {
    fn boost(&mut self, id: i64, window: &mut cache::OpenWindow) -> rusqlite::Result<(i64, i64)> {
        if self.gap.contains(&id) {
            return Ok((0, 0));
        }
        let mut rows = self.lookup.query([id])?;
        let mut next = rows.next()?;
        let mut boost = (0, 0);
        if let Some(row) = next {
            if row.get::<_, i64>(0)? == id {
                boost = open_boost(row, 1, window)?;
                next = rows.next()?;
            }
        }
        // Only the candidate's own open may shorten the cache deadline.
        let end = next.map(|r| r.get(0)).transpose()?.unwrap_or(i64::MAX);
        self.gap = id.saturating_add(1)..end;
        Ok(boost)
    }
}

/// Searches with words. Matching a word means scanning names (or the
/// full-text index), so this makes that pass once: it reads every match's
/// sort keys and kind, counts the kinds, and loads only the requested records.
/// Before v0.8 the same scan ran three times
/// (page, total, chip counts), which at 300 000 files cost ~0.7 s.
fn ranked(
    conn: &rusqlite::Connection,
    key: &cache::Key,
    limit: usize,
    offset: usize,
    opens: &mut cache::OpenWindow,
    cacheable: bool,
) -> Result<(Found, cache::Ranking)> {
    let p = &key.parsed;
    let sort = key.sort;
    // Chip counts ignore the kind filter, so the pass does too and the kind
    // filter is applied to its rows below.
    let content = key.content && (!cacheable || needs_body_index(conn, p)?);
    let w = build_where(conn, p, &[], false, content)?;
    let words = std::cell::LazyCell::new(|| Relevance::new(p));
    // Read only the selected sort keys. SQLite lower() only handles ASCII,
    // so the Unicode name sort still folds names in Rust.
    let fields = match sort {
        Sort::Relevance if words.cjk_only => "f.mtime, f.name, NULL, f.parent",
        Sort::Relevance => "f.mtime, f.name, f.name_py, f.parent",
        Sort::Recent | Sort::Oldest => "f.mtime",
        Sort::Largest => "f.size",
        Sort::Name => "f.name",
    };
    let mut history = if sort == Sort::Relevance {
        OpenHistory::read(conn, cacheable)?
    } else {
        OpenHistory::Empty
    };
    let join_opens = matches!(history, OpenHistory::Joined);
    let (extra, join) = if join_opens {
        (", o.count, o.last", "LEFT JOIN opens o ON o.id = f.id")
    } else {
        ("", "")
    };
    let mut collect = cacheable && key.keep_range(offset, limit);
    // "See all" inherits the panel's ID window. Size it for main-window
    // scrolling, but only load the requested records.
    let panel = cacheable && sort == Sort::Relevance && offset == 0 && limit <= 8;
    let span = ranking_span(cacheable, panel, sort, offset, limit);
    let size = if collect { ", f.size" } else { "" };
    let mut result_counts = p.result_type.map(|_| [0; 6]);
    let category = if p.result_type.is_some() {
        format!(", {}", result_type_sql())
    } else {
        String::new()
    };
    let sql = format!(
        "SELECT f.id, f.kind, {fields}{extra}{size}{category} {}",
        w.ranked_sql(join)
    );
    let mut counts: BTreeMap<i64, i64> = BTreeMap::new();
    // offset is untrusted. Never allocate from it. An overflowing window
    // is beyond the last possible page, but counts must still be exact.
    let mut top = offset
        .checked_add(span)
        .or_else(|| offset.checked_add(limit))
        .map(|end| TopRows::new(end, sort, cacheable));
    let mut total = 0i64;
    let mut candidates = Vec::new();
    {
        let mut stmt = conn.prepare_cached(&sql)?;
        let category_column = stmt.column_count() - 1;
        let mut q = stmt.query(rusqlite::params_from_iter(w.args.iter()))?;
        while let Some(r) = q.next()? {
            let kind: i64 = r.get(1)?;
            *counts.entry(kind).or_default() += 1;
            if !p.kinds.is_empty() && !p.kinds.iter().any(|k| k.as_i64() == kind) {
                continue;
            }
            let mut category = 0;
            if let (Some(filter), Some(counts)) = (p.result_type, &mut result_counts) {
                category = r.get::<_, usize>(category_column)?;
                counts[category] += 1;
                if !filter.accepts(category) {
                    continue;
                }
            }
            total += 1;
            let Some(top) = top.as_mut() else { continue };
            let id = r.get::<_, i64>(0)?;
            let key = match sort {
                Sort::Relevance => {
                    let py = if words.cjk_only { "" } else { r.get_ref(4)?.as_str()? };
                    let tier = words.rank(r.get_ref(3)?.as_str()?, py, r.get_ref(5)?.as_str()?);
                    let (opened, last) = match &mut history {
                        OpenHistory::Empty => (0, 0),
                        OpenHistory::Joined => open_boost(r, 6, opens)?,
                        OpenHistory::Sparse(sparse) => sparse.boost(id, opens)?,
                    };
                    RankKey::Relevance(tier, Reverse(opened), Reverse(last), Reverse(r.get(2)?))
                }
                Sort::Recent => RankKey::Recent(Reverse(r.get(2)?)),
                Sort::Oldest => RankKey::Oldest(r.get(2)?),
                Sort::Largest => RankKey::Largest(Reverse(r.get(2)?)),
                Sort::Name => RankKey::Name(r.get_ref(2)?.as_str()?.to_lowercase()),
            };
            if collect {
                if candidates.len() < cache::MAX_RANKED {
                    if let (RankKey::Relevance(_, _, _, Reverse(mtime)), Ok(size)) =
                        (&key, r.get::<_, i64>(if join_opens { 8 } else { 6 }))
                    {
                        let row = cache::RankedRow {
                            id,
                            kind,
                            category,
                            size,
                            mtime: *mtime,
                        };
                        candidates.push((key, row));
                        continue;
                    }
                }
                // A partial ranking must never be reused as a complete set.
                collect = false;
                for (rank, row) in std::mem::take(&mut candidates) {
                    top.push((rank, row.id));
                }
            }
            top.push((key, id));
        }
    }
    if collect {
        candidates.sort_unstable_by(|(a, x), (b, y)| a.cmp(b).then_with(|| x.id.cmp(&y.id)));
        let ids = candidates
            .iter()
            .take(limit)
            .map(|(_, row)| row.id)
            .collect::<Vec<_>>();
        let mut hits = Vec::new();
        append_records(conn, &ids, &mut hits, FileRecord::from_row)?;
        let ordered = candidates.into_iter().map(|(_, row)| row).collect();
        return Ok((
            (hits, total, kind_map(counts), result_counts),
            cache::Ranking::Complete(ordered),
        ));
    }
    let load = |ids: Vec<i64>, tail: &mut [Candidate]| -> Result<_> {
        let mut hits = Vec::new();
        append_records(
            conn,
            &ids[..ids.len().min(limit)],
            &mut hits,
            FileRecord::from_row,
        )?;
        let ordering = if !tail.is_empty() {
            cache::Ranking::panel(ids, tail)
        } else if ids.len() > limit {
            cache::Ranking::Window(ids.into_boxed_slice())
        } else {
            cache::Ranking::None
        };
        Ok(((hits, total, kind_map(counts), result_counts), ordering))
    };
    if let Some(ids) = top.as_ref().and_then(|t| t.tied_batch(offset, limit)) {
        return load(ids, &mut []);
    }
    // Partition away previous pages and sort only the retained IDs.
    let mut rows = top.map(TopRows::into_vec).unwrap_or_default();
    let end = if panel {
        cache::MAIN_PAGE.min(rows.len())
    } else {
        rows.len()
    };
    let ids = if offset < rows.len() {
        if offset != 0 {
            rows.select_nth_unstable(offset);
        }
        if end < rows.len() {
            rows.select_nth_unstable(end);
        }
        let page = &mut rows[offset..end];
        let tied = if cacheable && page.len() > cache::MAIN_PAGE && page.len() > limit {
            tied_ids(page)
        } else {
            None
        };
        tied.unwrap_or_else(|| {
            page.sort_unstable();
            page.iter().map(|&(_, id)| id).collect()
        })
    } else {
        Vec::new()
    };
    load(ids, &mut rows[end..])
}

fn ranking_span(cacheable: bool, panel: bool, sort: Sort, offset: usize, limit: usize) -> usize {
    if !cacheable || limit == 0 || limit > cache::MAIN_PAGE {
        return limit;
    }
    if panel {
        return cache::PANEL_ROWS;
    }
    if offset / limit < cache::RANK_PAGES {
        return limit * cache::RANK_PAGES;
    }
    // Reusing a ranking promotes its page in the LRU, so the ID window
    // can outlive the other pages. Never switch to a heap to extend it.
    let room = TopRows::batch_limit(sort).saturating_sub(offset) / limit;
    limit * room.clamp(cache::DEEP_RANK_PAGES, cache::RANK_PAGES)
}

/// Filters without words (`kind:pdf >10mb`, or nothing at all): the indexes
/// on kind, mtime and size answer these without a scan.
fn browse(
    conn: &rusqlite::Connection,
    p: &Parsed,
    sort: Sort,
    limit: usize,
    offset: usize,
    content: bool,
) -> Result<Found> {
    let mut w = build_where(conn, p, &[], true, content)?;
    if let Some(filter) = p.result_type.filter(|f| *f != ResultType::All) {
        w.sql.push(format!("({}) = ?", result_type_sql()));
        w.args.push(Value::Integer(filter as i64));
    }
    let where_sql = if w.sql.is_empty() { "1".to_string() } else { w.sql.join(" AND ") };
    let order = match sort {
        Sort::Relevance | Sort::Recent => "f.mtime DESC",
        Sort::Oldest => "f.mtime ASC",
        Sort::Largest => "f.size DESC",
        Sort::Name => unreachable!("Unicode name ordering uses ranked"),
    };
    // SQLite's LIMIT/OFFSET are i64: a larger usize would not parse.
    let (limit, offset) = (limit.min(i64::MAX as usize), offset.min(i64::MAX as usize));
    let sql = format!(
        "SELECT {} FROM files f WHERE {where_sql} ORDER BY {order}, f.id ASC LIMIT {limit} OFFSET {offset}",
        FileRecord::COLS
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let hits = stmt
        .query_map(rusqlite::params_from_iter(w.args.iter()), FileRecord::from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);

    let wk = build_where(conn, p, &[], false, content)?;
    let wk_sql = if wk.sql.is_empty() { "1".to_string() } else { wk.sql.join(" AND ") };
    let mut result_counts = p.result_type.map(|_| [0; 6]);
    let category = if p.result_type.is_some() { result_type_sql() } else { "NULL" };
    let group = if p.result_type.is_some() { ", 3" } else { "" };
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT f.kind, count(*), {category} FROM files f WHERE {wk_sql} GROUP BY f.kind{group}"
    ))?;
    let mut rows = stmt.query(rusqlite::params_from_iter(wk.args.iter()))?;
    let mut counts = BTreeMap::<i64, i64>::new();
    let mut total = 0;
    while let Some(row) = rows.next()? {
        let kind = row.get(0)?;
        let n: i64 = row.get(1)?;
        *counts.entry(kind).or_default() += n;
        if !p.kinds.is_empty() && !p.kinds.iter().any(|k| k.as_i64() == kind) {
            continue;
        }
        if let (Some(filter), Some(counts)) = (p.result_type, &mut result_counts) {
            let index: usize = row.get(2)?;
            counts[index] += n;
            if !filter.accepts(index) {
                continue;
            }
        }
        total += n;
    }
    Ok((hits, total, kind_map(counts), result_counts))
}

/// Append records after any cached prefix, in the requested order.
fn append_records(
    conn: &rusqlite::Connection,
    ids: &[i64],
    hits: &mut Vec<FileRecord>,
    read: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<FileRecord>,
) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    // Drive primary-key lookups from the ranked IDs. An IN list would
    // build a temporary index and return rows in file ID order.
    let marks = vec!["(?)"; ids.len()].join(",");
    let mut stmt = conn.prepare_cached(&format!(
        "WITH page(id) AS (VALUES {marks})
         SELECT {} FROM page CROSS JOIN files f ON f.id = page.id",
        FileRecord::COLS
    ))?;
    let start = hits.len();
    hits.reserve(ids.len());
    let rows = stmt.query_map(rusqlite::params_from_iter(ids.iter()), read)?;
    hits.extend(rows.flatten());
    // SQL does not guarantee VALUES order. Repair only the new suffix
    // if the plan reordered it or a row could not be decoded.
    if !hits[start..].iter().map(|r| r.id).eq(ids.iter().copied()) {
        let mut by_id: std::collections::HashMap<_, _> =
            hits.drain(start..).map(|r| (r.id, r)).collect();
        hits.extend(ids.iter().filter_map(|id| by_id.remove(id)));
    }
    Ok(())
}

/// For hits whose name does not show why they matched, an excerpt of the
/// text around the first matching word. Keep best-effort results on a
/// snippet read error, but tell the cache to retry on the next request.
fn add_snippets(
    conn: &rusqlite::Connection,
    hits: &mut [FileRecord],
    terms: &[String],
) -> Result<bool> {
    let mut stmt = conn.prepare_cached("SELECT body, ocr FROM content WHERE id = ?1")?;
    let folded: Vec<_> = terms.iter().map(|t| crate::fold(t)).collect();
    // A common single-term title prefix needs neither a folded name
    // allocation nor a substring search. ASCII folds byte for byte.
    let prefix = match folded.as_slice() {
        [term] if term.is_ascii() => Some(term.as_bytes()),
        _ => None,
    };
    let mut complete = true;
    for h in hits.iter_mut() {
        if prefix.is_some_and(|term| {
            h.name
                .as_bytes()
                .get(..term.len())
                .is_some_and(|name| name.eq_ignore_ascii_case(term))
        }) {
            continue;
        }
        let name = crate::fold(&h.name);
        if folded.iter().all(|t| name.contains(t)) {
            continue;
        }
        match stmt.query_row([h.id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
        }) {
            Ok((body, ocr)) => {
                h.snippet = crate::content::snippet(&body, terms, 28);
                h.ocr = ocr && h.snippet.is_some();
            }
            Err(rusqlite::Error::QueryReturnedNoRows) => {}
            Err(_) => complete = false,
        }
    }
    Ok(complete)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_set_operations_check_saved_sources_at_write_time() {
        use crate::config::SavedSearch;
        let expected = SavedSearch {
            id: "a".into(), name: "Docs".into(), query: "guide".into(),
            ..Default::default()
        };
        let mut actual = expected.clone();
        actual.pinned = true;
        actual.use_count = 2;
        assert!(expected.matches_collection_source(&[actual.clone()]));
        assert!(!expected.matches_collection_source(&[]));
        assert!(!expected.matches_collection_source(&[actual.clone(), expected.clone()]));
        actual.query = "changed".into();
        assert!(!expected.matches_collection_source(&[actual]));
    }

    #[test]
    fn search_set_operations_cover_all_rows_and_preserve_operand_scope() {
        use crate::config::{CollectionCondition::*, ConditionGroup};
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE files (id INTEGER PRIMARY KEY, path, name, parent, ext, kind, size, mtime, cloud);
            CREATE VIRTUAL TABLE files_fts USING fts5(name);
            CREATE VIRTUAL TABLE content_fts USING fts5(body);
            INSERT INTO files_fts(rowid,name) VALUES (2,'invoice'),(3,'invoice');
            INSERT INTO content_fts(rowid,body) VALUES (1,'invoice');").unwrap();
        for (id, kind, size) in [(1, Kind::Pdf, 20), (2, Kind::Pdf, 25), (3, Kind::Image, 40), (4, Kind::Pdf, 5)] {
            db.execute("INSERT INTO files VALUES (?1, ?2, 'same', '/virtual', 'pdf', ?3, ?4, ?1, 0)",
                rusqlite::params![id, format!("/virtual/{id}/same"), kind.as_i64(), size]).unwrap();
        }
        let mut group = ConditionGroup {
            mode: "intersection".into(),
            conditions: vec![
                Rule {
                    name: "PDFs".into(), query: String::new(), kinds: vec![Kind::Pdf],
                    group: Some(ConditionGroup { mode: "and".into(), conditions: vec![
                        Size { min: "10".into(), max: String::new() },
                    ] }),
                },
                Rule { name: "Invoices".into(), query: "invoice".into(), kinds: vec![], group: None },
            ],
        };
        let page = |group: &ConditionGroup, content| {
            assert!(valid_condition_group(group));
            let encoded = serde_json::to_string(group).unwrap();
            let parsed = request_filters(&SearchRequest {
                group: Some(serde_json::from_str(&encoded).unwrap()), ..Default::default()
            });
            let (hits, total, _, _) = browse(&db, &parsed, Sort::Recent, 1, 0, content).unwrap();
            (total, hits.first().map(|hit| hit.id))
        };
        assert_eq!(page(&group, false), (1, Some(2)));
        assert_eq!(page(&group, true), (2, Some(2)));
        group.mode = "union".into();
        assert_eq!(page(&group, false), (3, Some(3)));
        group.mode = "difference".into();
        assert_eq!(page(&group, false), (1, Some(1)));
        assert_eq!(page(&group, true), (0, None));
        group.conditions.reverse();
        assert_eq!(page(&group, false), (1, Some(3)));
        group.conditions[0] = Builtin { id: "screenshots".into() };
        assert_eq!(page(&group, false), (0, None));
        // The matching row lies past the usual 2,048-file history window on
        // the right. Subtracting only the first page would leave it behind.
        db.execute("WITH RECURSIVE seq(i) AS (SELECT 5 UNION ALL SELECT i+1 FROM seq WHERE i<2100)
            INSERT INTO files SELECT i, '/virtual/' || i, 'Screenshot', '/virtual', 'png', ?1, 20, i, 0 FROM seq",
            [Kind::Image.as_i64()]).unwrap();
        group.conditions[1] = Rule {
            name: "All images".into(), query: String::new(), kinds: vec![Kind::Image], group: None,
        };
        assert_eq!(page(&group, false), (0, None));
        group.mode = "union".into();
        assert_eq!(page(&group, false), (2097, Some(2100)));
        group.conditions[0] = Builtin { id: "missing".into() };
        assert!(!valid_condition_group(&group));
        group.conditions.pop();
        assert!(!valid_condition_group(&group));
    }

    #[test]
    fn combined_conditions_bind_literal_names_and_inclusive_ranges() {
        use crate::config::{CollectionCondition::*, ConditionGroup};
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE files (name, parent, ext, size, mtime);
            INSERT INTO files VALUES ('A%_1', '/Docs', 'txt', 6, 1709251199),
             ('ABC1', '/Docs', 'txt', 7, 1709251200), ('ABC', '/Other', 'pdf', 4, 0);").unwrap();
        let mut group = ConditionGroup {
            mode: "and".into(),
            conditions: vec![
                Extension { value: ".TXT".into() },
                Name { value: "a%_".into() },
                Path { value: "docs".into() },
                Size { min: "6".into(), max: "6".into() },
                Modified { min: "2024-02-29".into(), max: "2024-02-29".into() },
            ],
        };
        let count = |g: &ConditionGroup| {
            let (sql, args) = condition_sql(g).unwrap();
            db.query_row(&format!("SELECT count(*) FROM files f WHERE {sql}"),
                rusqlite::params_from_iter(args), |r| r.get::<_, i64>(0)).unwrap()
        };
        assert_eq!(count(&group), 1);
        group.mode = "or".into();
        assert_eq!(count(&group), 2);
        group.conditions.push(Size { min: "7".into(), max: "6".into() });
        assert!(!valid_condition_group(&group));
    }

    #[test]
    fn tied_ids_preserve_unsigned_boundaries_and_full_rank_order() {
        let row = |time, id| {
            let title = (2, usize::MAX, Reverse(12));
            let key = RankKey::Relevance(title, Reverse(4), Reverse(-5), Reverse(time));
            (key, id)
        };
        let max = i64::from(u32::MAX);
        let mut rows = vec![
            row(0, 1),
            row(max, max),
            row(max / 2, 2),
            row(max, 0),
            row(max / 2 + 1, 3),
        ];
        let ids = tied_ids(&rows).unwrap();
        assert_eq!(ids, [0, max, 3, 2, 1]);
        rows.sort_unstable();
        assert!(ids.iter().copied().eq(rows.iter().map(|r| r.1)));
    }

    #[test]
    fn tied_ids_reject_a_single_different_or_out_of_range_row() {
        let row = |title, opens, last, time, id| {
            let key = RankKey::Relevance(title, Reverse(opens), Reverse(last), Reverse(time));
            (key, id)
        };
        let title = (1, 2, Reverse(3));
        let large = i64::from(u32::MAX) + 1;
        for other in [
            row((2, 2, Reverse(3)), 0, 0, 1, 3),
            row((1, 3, Reverse(3)), 0, 0, 1, 3),
            row((1, 2, Reverse(4)), 0, 0, 1, 3),
            row(title, 1, 0, 1, 3),
            row(title, 0, 1, 1, 3),
            row(title, 0, 0, -1, 3),
            row(title, 0, 0, large, 3),
            row(title, 0, 0, 1, -1),
            row(title, 0, 0, 1, large),
            (RankKey::Recent(Reverse(1)), 3),
        ] {
            let rows = [row(title, 0, 0, 1, 2), row(title, 0, 0, 2, 1), other];
            assert!(tied_ids(&rows).is_none());
        }
    }

    #[test]
    fn tied_batch_requires_both_edges_to_be_in_the_same_group() {
        // 96 skipped, 96 retained, 48 discarded. The guessed row is in
        // the middle group even when one edge crosses a group boundary.
        for (better, worse) in [(96, 48), (37, 19), (0, 0), (97, 0), (0, 49)] {
            let mut top = TopRows::new(192, Sort::Relevance, true);
            for i in 0..240 {
                let pos = (i + 24) % 240;
                let last = if pos < better {
                    8
                } else if pos >= 240 - worse {
                    6
                } else {
                    7
                };
                let time = [i64::MIN, -1, 0, 1 << 32, i64::MAX][i % 5];
                let id = if i % 2 == 0 {
                    i64::MIN + i as i64
                } else {
                    i64::MAX - i as i64
                };
                let title = (1, usize::MAX, Reverse(2));
                let key = RankKey::Relevance(title, Reverse(3), Reverse(last), Reverse(time));
                top.push((key, id));
            }
            assert!(top.tied_batch(96, 4).is_none());
            let actual = top.tied_batch(96, 3);
            if better > 96 || worse > 48 {
                assert!(actual.is_none());
            } else {
                let mut rows = top.into_vec();
                rows.sort_unstable();
                assert!(actual
                    .unwrap()
                    .into_iter()
                    .eq(rows[96..].iter().map(|r| r.1)));
            }
        }
    }

    #[test]
    fn deep_ties_check_both_fields_through_the_last_row() {
        let max = i64::from(u32::MAX);
        for (time, id) in [
            (1, 0),
            (1, max),
            (1, -1),
            (1, max + 1),
            (-1, 240),
            (max + 1, 240),
        ] {
            let mut top = TopRows::new(192, Sort::Relevance, true);
            let mut expected = Vec::new();
            let mut push = |time, id| {
                let title = (1, 1, Reverse(0));
                let key = RankKey::Relevance(title, Reverse(0), Reverse(0), Reverse(time));
                top.push((key, id));
                expected.push((Reverse(time), id));
            };
            for i in 1..240 {
                push([0, 1, max][i % 3], i as i64);
            }
            push(time, id);
            expected.sort_unstable();
            let actual = top.tied_batch(96, 3).unwrap();
            assert!(actual.into_iter().eq(expected[96..192].iter().map(|r| r.1)));
        }
    }

    #[test]
    fn mixed_neighbors_only_skip_the_speculative_pass() {
        let mut top = TopRows::new(192, Sort::Relevance, true);
        for id in 0..192 {
            let count = Reverse(i64::from(id == 97));
            let key = RankKey::Relevance((1, 1, Reverse(1)), count, Reverse(0), Reverse(0));
            top.push((key, id));
        }
        assert!(top.tied_batch(96, 3).is_none());
        let mut rows = top.into_vec();
        rows.sort_unstable();
        assert_eq!(rows[0].1, 97);
        assert_eq!(rows[96].1, 95);
    }

    #[test]
    fn tied_batch_respects_partial_windows_and_prior_partitions() {
        for count in [95, 96, 176, 177, 191, 192, 383, 384, 385, 1025] {
            let mut top = TopRows::new(192, Sort::Relevance, true);
            let mut all = Vec::new();
            for id in 1..=count {
                let time = Reverse((id * 13) % 47);
                let rank = RankKey::Relevance((2, 3, Reverse(0)), Reverse(0), Reverse(0), time);
                top.push((rank, id));
                all.push((time, id));
            }
            all.sort_unstable();
            let actual = top.tied_batch(96, 3);
            if count <= 176 {
                assert!(actual.is_none());
            } else {
                let expected = all.iter().skip(96).take(96).map(|r| r.1);
                assert!(actual.unwrap().into_iter().eq(expected));
            }
        }
    }

    #[test]
    fn deep_ranking_extends_only_within_the_batch_limit() {
        let span = |offset| ranking_span(true, false, Sort::Relevance, offset, 80);
        assert_eq!(span(2_559), 32 * 80);
        assert_eq!(span(2_560), 32 * 80);
        assert_eq!(span(5_632), 32 * 80);
        assert_eq!(span(5_633), 31 * 80);
        assert_eq!(span(6_832), 17 * 80);
        assert_eq!(span(6_833), 16 * 80);
        assert_eq!(span(6_912), 16 * 80);
        assert_eq!(span(6_913), 15 * 80);
        assert_eq!(span(7_552), 8 * 80);
        assert_eq!(span(7_553), 8 * 80);
        assert_eq!(span(usize::MAX), 8 * 80);
        assert_eq!(ranking_span(true, false, Sort::Name, 4_000, 80), 8 * 80);
        assert_eq!(ranking_span(true, false, Sort::Largest, 4_000, 60), 32 * 60);
        assert_eq!(ranking_span(true, false, Sort::Recent, 4_000, 81), 81);
        assert_eq!(ranking_span(false, false, Sort::Relevance, 4_000, 80), 80);
        assert_eq!(
            ranking_span(true, true, Sort::Relevance, 0, 8),
            cache::PANEL_ROWS
        );
    }

    #[test]
    fn history_sampling_keeps_the_join_for_dense_and_uncached_searches() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE opens(id INTEGER PRIMARY KEY, count INTEGER, last INTEGER)",
        )
        .unwrap();
        let read = |cached| OpenHistory::read(&conn, cached).unwrap();
        assert!(matches!(read(true), OpenHistory::Empty));
        for stride in [8, 7] {
            conn.execute("DELETE FROM opens", []).unwrap();
            for i in 0..=16 {
                conn.execute("INSERT INTO opens VALUES (?,1,0)", [i * stride])
                    .unwrap();
            }
            assert!(matches!(read(false), OpenHistory::Joined));
            assert_eq!(matches!(read(true), OpenHistory::Sparse(_)), stride == 8);
        }
    }

    #[test]
    fn open_gaps_handle_jumps_and_only_age_matching_files() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        let now = 4_000_000;
        let cutoff = now - 30 * 86_400;
        conn.execute_batch(
            "CREATE TABLE opens(id INTEGER PRIMARY KEY, count INTEGER, last INTEGER);
             PRAGMA reverse_unordered_selects = ON;",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO opens VALUES (-1,1,?1), (8,2,?2), (9,3,?2-1), (?3,4,?1)",
            [now, cutoff, i64::MAX],
        )
        .unwrap();
        let OpenHistory::Sparse(mut lookup) = OpenHistory::read(&conn, true).unwrap() else {
            panic!("expected sparse open history");
        };
        let mut window = cache::OpenWindow::new(now);
        for id in [0, 7, 3, 9, i64::MIN, 10] {
            assert_eq!(lookup.boost(id, &mut window).unwrap(), (0, 0));
        }
        assert!(window == cache::OpenWindow::new(now));
        for (id, count, last) in [(i64::MAX, 4, now), (-1, 1, now), (8, 2, cutoff)] {
            assert_eq!(lookup.boost(id, &mut window).unwrap(), (count, last));
        }
        let mut expected = cache::OpenWindow::new(now);
        assert!(expected.recent(cutoff));
        assert!(window == expected);
    }

    #[test]
    fn semantic_rank_keeps_keyword_evidence_separate_from_title_ties() {
        let cases = [
            ("resume", "Résumé.pdf", "resume.pdf\t", "", 1.0),
            ("plan", "Planet-Q3.pdf", "", "", 0.92),
            ("plan.p", "Plan.pdf", "", "", 0.82),
            ("plan", "Plan.v2.pdf", "", "", 0.92),
            ("plan.v2", "Plan.v2.pdf", "", "", 1.0),
            ("art", "cart-art.pdf", "", "", 0.82),
            ("ht", "合同.pdf", "htdraft ht", "", 0.72),
            ("he", "合同.pdf", "hetong ht", "", 0.60),
            ("ton", "合同.pdf", "hetong ht", "", 0.48),
            ("tax", "other.pdf", "", "/Tax", 0.30),
            ("雪", "other.pdf", "", "/docs", 0.0),
            // The pinyin field can join kana across a separator.
            ("カナ", "中カ-ナ.pdf", "zhongカナ zカナ", "", 0.48),
        ];
        for (query, name, key, parent, evidence) in cases {
            let words = Relevance::new(&parse(query));
            let (rank, keyword) = words.semantic_rank(name, key, parent);
            assert_eq!(rank, words.rank(name, key, parent), "{query}");
            assert_eq!(keyword, evidence * 0.65 + evidence * 0.35, "{query}");
        }

        // Two overlapping pairs, only the first present. Neither pair
        // should promote a partial match into a full title word.
        let words = Relevance::new(&parse("成績單"));
        let (rank, keyword) = words.semantic_rank("成績.pdf", "", "");
        assert_eq!(rank, (7, 7, Reverse(0)));
        let coverage = (0.92f32 * 0.55) / (1.0 + 0.55 + 0.55);
        assert_eq!(keyword, 0.92 * 0.65 + coverage * 0.35);
    }

    #[test]
    fn cached_keywords_preserve_title_ties_and_exact_evidence() {
        for (query, name, key, parent) in [
            ("missing words", "a", "", ""),
            ("成績單", "成績.pdf", "", "/資料"),
            ("合同记录", "note", "", "/合同"),
            ("契約 筆記", "資料", "契約", "/筆記"),
            ("resume", "Résumé.pdf", "resume.pdf\t", "/Études"),
            ("ht", "合同.pdf", "hetong ht", ""),
            ("report name:plan", "plan.pdf", "", "/REPORTS"),
            ("kelvin", "notes", "", "/KELVIN"),
            ("ος", "ΟΣ", "", "/Ι"),
            ("a", "A-B", "", ""),
            ("snow \u{301}", ".snow", "", ""),
            ("", ".hidden", "", ""),
        ] {
            let words = Relevance::new(&parse(query));
            let ranker = words.cached_ranker();
            let mut file = CachedKeywords::new(name, key, parent);
            let (title, score) = words.semantic_rank(name, key, parent);
            let expected = (title, score.to_bits());
            // Also force collisions to exercise the full comparison path.
            for mask in [file.mask, u64::MAX] {
                file.mask = mask;
                let (title, score) = ranker.rank(&file);
                assert_eq!((title, score.to_bits()), expected, "{query:?}");
            }
        }
    }

    #[test]
    fn numbered_keywords_preserve_each_field_and_digit_sensitive_evidence() {
        let file = CachedKeywords::new("Résumé-12.txt", "resume-12.txt\the12 ht12", "/报告12");
        let next = CachedKeywords::new("Résumé-34.txt", "resume-34.txt\the34 ht34", "/报告34");
        assert!(file.same_except_digits(&next));
        assert_eq!(file.slot(), next.slot());
        for different in [
            CachedKeywords::new("Résumé-1a.txt", "resume-12.txt\the12 ht12", "/报告12"),
            CachedKeywords::new("Résumé-12.txt", "resume-12.txt\the12 hx12", "/报告12"),
            CachedKeywords::new("Résumé-12.txt", "resume-12.txt\the12 ht12", "/报告123"),
            CachedKeywords::new("Résumé-12.txt", "resume-12.txt\the12 ht12", "/报告1a"),
        ] {
            assert!(!file.same_except_digits(&different));
        }
        // Identical concatenation with different field boundaries.
        let split = CachedKeywords::new("a", "b", "c");
        assert!(!split.same_except_digits(&CachedKeywords::new("ab", "", "c")));
        assert!(!split.same_except_digits(&CachedKeywords::new("a", "", "bc")));

        for query in [
            "resume ht",
            "报告",
            "报告文件",
            "resume-34",
            "he12",
            "报告34",
            "resume name:12",
        ] {
            let words = Relevance::new(&parse(query));
            let mut ranker = words.cached_ranker();
            for (group, row) in [(0, &file), (0, &next), (1, &split)] {
                let (text, parent) = row.text.split_at(row.key_end as usize);
                let (name, key) = text.split_at(row.name_end as usize);
                let (rank, score) = words.semantic_rank(name, key, parent);
                let (actual, keyword) = ranker.rank_group(row.slot(), group, row);
                assert_eq!(
                    (actual, keyword.to_bits()),
                    (rank, score.to_bits()),
                    "{query}"
                );
            }
            assert_eq!(
                ranker.previous.iter().any(Option::is_some),
                !query.bytes().any(|b| b.is_ascii_digit())
            );
        }
    }

    #[test]
    fn numbered_siblings_keep_separate_slots_and_check_collisions() {
        let mut slots = [false; KEYWORD_SLOTS];
        for suffix in 'a'..='z' {
            let parent = format!("/資料/album-{suffix}");
            let file = CachedKeywords::new("01.txt", "", &parent);
            assert!(!slots[file.slot()]);
            slots[file.slot()] = true;
            assert_eq!(
                file.slot(),
                CachedKeywords::new("98.txt", "", &parent).slot()
            );
        }
        let a = CachedKeywords::new("01.txt", "", "/east/a");
        let b = CachedKeywords::new("02.txt", "", "/west/a");
        assert_eq!(a.slot(), b.slot());
        assert!(!a.same_except_digits(&b));
        assert!(CachedKeywords::new("", "", "").slot() < KEYWORD_SLOTS);
    }

    #[test]
    fn numbered_keyword_blocks_check_every_byte_and_preserve_slots() {
        for len in [31, 32, 33, 63, 64, 65, 1024] {
            let mut text = vec![b'1'; len];
            let make =
                |bytes: &[u8]| CachedKeywords::new(std::str::from_utf8(bytes).unwrap(), "", "");
            let base = make(&text);
            for i in 0..len {
                text[i] = b'9';
                let numbered = make(&text);
                assert_eq!(base.slot(), numbered.slot());
                assert!(base.same_except_digits(&numbered));
                text[i] = b'x';
                assert!(!base.same_except_digits(&make(&text)));
                text[i] = b'1';
            }
        }
        // The first three-byte character spans the first block boundary.
        let name = "x".repeat(31);
        let file = CachedKeywords::new(&name, "報告01", "雪");
        assert!(file.same_except_digits(&CachedKeywords::new(&name, "報告02", "雪")));
        assert!(!file.same_except_digits(&CachedKeywords::new(&name, "报告02", "雪")));
    }

    #[test]
    fn title_boundaries_include_overlaps_whitespace_and_folded_empty_terms() {
        for (title, word, expected) in [
            ("cart-art.pdf", "art", Some((2, true))),
            ("za-a-a.pdf", "a-a", Some((2, true))),
            ("roadmap.pdf", "road", Some((1, false))),
            ("road\u{b}map.pdf", "map", Some((2, true))),
            ("road【map】.pdf", "map", Some((2, true))),
            ("前缀-报告.pdf", "报告", Some((2, true))),
            ("", "road", None),
            (".snow", "", Some((1, true))),
            ("snow", "", None),
        ] {
            assert_eq!(title_match(title, word), expected, "{title:?} {word:?}");
        }
        let words = Relevance::new(&parse("snow \u{301}"));
        let expected = (2, 3, Reverse(2));
        assert_eq!(words.rank(".snow", "", ""), expected);
        assert_eq!(words.semantic_rank(".snow", "", "").0, expected);
    }

    #[test]
    fn folder_matching_preserves_lowercase_semantics_on_both_paths() {
        for parent in [
            "/Documents/Records",
            "/ABC/Ababa",
            "",
            "/İ/K",
            "/会议/ΣΟΣ",
            "/Documents/Reports/Originals/2026/Records",
            "/12345678901234567890123/Records",
            "/123456789012345678901234/Records",
        ] {
            let mut folded = None;
            for word in [
                "records",
                "aba",
                "/",
                "",
                "missing",
                "/abc/ababa",
                "s",
                "a路",
                "会议",
                "i\u{307}",
                "k",
                "σος",
            ] {
                assert_eq!(
                    folder_contains(parent, word, &mut folded),
                    parent.to_lowercase().contains(word),
                    "{parent:?} {word:?}"
                );
            }
            assert_eq!(
                folded.is_some(),
                parent.len() > SHORT_ASCII_PARENT || !parent.is_ascii()
            );
        }
    }

    #[test]
    fn semantic_keywords_expand_only_long_cjk_terms_in_query_order() {
        for query in ["target notes", "报告", "a合同", "name:合同"] {
            let words = Relevance::new(&parse(query));
            assert!(words.keyword_terms().is_empty(), "{query}");
        }
        let words = Relevance::new(&parse("target 报告单 name:合同书"));
        assert_eq!(
            words
                .keyword_terms()
                .iter()
                .map(|t| (t.text.as_str(), t.bigram))
                .collect::<Vec<_>>(),
            [
                ("target", false),
                ("报告单", false),
                ("报告", true),
                ("告单", true),
                ("合同书", false),
                ("合同", true),
                ("同书", true)
            ]
        );
    }

    #[test]
    fn combined_filters_bind_before_literal_words() {
        // Exercise the combined statement directly so a silent fallback to
        // per-card queries cannot hide a broken SQL expression.
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE files(name TEXT, name_py TEXT, ext TEXT, size INTEGER, mtime INTEGER);
             INSERT INTO files VALUES ('ab.txt', '', 'txt', 5, -2),
                                      ('ab.pdf', '', 'pdf', 15, 3),
                                      ('z.pdf', '', 'pdf', 25, 7);",
        )
        .unwrap();
        let key = |query| cache::Key {
            parsed: parse(query),
            sort: Sort::Recent,
            content: false,
        };
        let group = [
            (0, key("name:ab ext:txt <10b")),
            (1, key("name:ab")),
            (2, key("name:ab ext:pdf >20b")),
        ];
        let results = filtered_summaries(&conn, &group).unwrap();
        let pairs: Vec<_> = results.iter().map(|s| (s.total, s.latest)).collect();
        assert_eq!(pairs, [(1, -2), (2, 3), (0, 0)]);
    }

    #[test]
    fn saved_search_folder_filters_preserve_quoted_values_and_ignore_literals() {
        assert!(folder_filters(r#""in:/not-a-folder" in: name:Docs"#).is_empty());
        let query = r#"“folder:/literal” in:"/virtual/Old Folder" 在：/甲 資料夾:“/乙 丙” folder:Part"#;
        assert_eq!(folder_filters(query), ["/virtual/Old Folder", "/甲", "/乙 丙", "Part"]);
    }

    #[test]
    fn result_types_count_before_paging_and_after_kind_filters() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("result-types.db")).unwrap();
        index.conn().execute_batch(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<85)
             INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
             SELECT '/virtual/'||i||'.pdf',i||'.pdf','/virtual','pdf',3,i,i,1,1,1,1 FROM n",
        ).unwrap();
        for (name, ext, kind) in [
            ("page.html", "html", Kind::Document), ("CMakeLists.txt", "txt", Kind::Document),
            ("app.ts", "ts", Kind::Video), ("clip.mov", "mov", Kind::Video),
            ("photo.jpg", "jpg", Kind::Image), ("record.mp3", "mp3", Kind::Audio),
            ("pack.zip", "zip", Kind::Archive), ("design.ai", "ai", Kind::Design),
        ] {
            index.conn().execute(
                "INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
                 VALUES('/virtual/'||?1,?1,'/virtual',?2,?3,1,1,1,1,1,1)",
                rusqlite::params![name, ext, kind.as_i64()],
            ).unwrap();
        }
        for sort in [Sort::Recent, Sort::Name] {
            let mut req = SearchRequest { sort, limit: 2, ..Default::default() };
            let counts = [85, 1, 1, 1, 3, 2];
            let all = index.search_results(&req, ResultType::All).unwrap();
            assert_eq!(all.hits.len(), 2);
            assert_eq!(all.total, 93);
            assert_eq!(all.result_counts, Some(counts));
            for filter in [ResultType::Code, ResultType::Video, ResultType::Other, ResultType::Images,
                           ResultType::Audio, ResultType::Documents, ResultType::Code] {
                let page = index.search_results(&req, filter).unwrap();
                assert_eq!(page.total, counts[filter as usize]);
                assert_eq!(page.kind_counts, all.kind_counts);
                assert_eq!(page.result_counts, Some(counts));
                assert_eq!(page.hits.len(), page.total.min(2) as usize);
            }
            req.offset = 2;
            let last = index.search_results(&req, ResultType::Code).unwrap();
            assert_eq!(last.hits.len(), 1);
            assert_eq!(last.result_counts, Some(counts));
            req.offset = 0;
            req.query = "kind:video".into();
            req.kinds = vec![Kind::Image];
            let code = index.search_results(&req, ResultType::Code).unwrap();
            assert_eq!(code.hits[0].name, "app.ts");
            assert_eq!(code.result_counts, Some([0, 1, 0, 1, 1, 0]));
            assert_eq!(index.search_results(&req, ResultType::Audio).unwrap().total, 0);
            assert_eq!(index.search(&req).unwrap().result_counts, None);
        }
    }

    #[test]
    fn collection_search_reads_beyond_display_and_regular_page_limits() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("history.db")).unwrap();
        index.conn().execute_batch(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<2049)
             INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
             SELECT '/virtual/'||i||'.pdf',i||'.pdf','/virtual','pdf',0,i,i,1,1,1,1 FROM n",
        ).unwrap();
        for sort in [Sort::Name, Sort::Recent] {
            let req = SearchRequest {
                query: "ext:pdf".into(),
                sort,
                limit: 2048,
                ..Default::default()
            };
            let page = index.search(&req).unwrap();
            let full = index.collection_search(&req).unwrap();
            assert_eq!(page.hits.len(), 500);
            assert_eq!(full.total, 2049);
            assert_eq!(full.hits.len(), 2048);
            assert_eq!(page.hits, full.hits[..500]);
        }
    }

    #[test]
    fn ranked_intersects_only_fully_indexed_words() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("words.db")).unwrap();
        let conn = index.conn();
        let sql = |query: &str| {
            build_where(&conn, &parse(query), &[], false, true)
                .unwrap()
                .ranked_sql("")
        };
        assert!(sql("合同 invoice").contains(" INTERSECT "));
        let indexed = sql("合同 invoice name:résumé in:docs ext:pdf >10b");
        assert_eq!(indexed.matches(" INTERSECT ").count(), 3, "{indexed}");
        assert_eq!(indexed.matches("CROSS JOIN files").count(), 1, "{indexed}");
        assert!(
            indexed.contains("f.ext IN (?) AND +f.size >= ?"),
            "{indexed}"
        );
        assert!(!sql("invoice").contains("INTERSECT"));
        assert!(!sql("合同 invoice ab").contains("INTERSECT"));
        assert!(!sql("合同 invoice bad\0word").contains("INTERSECT"));
        for (n, sources) in [(500, 500), (501, 0)] {
            let query = parse(&"invoice ".repeat(n));
            let w = build_where(&conn, &query, &[], false, true).unwrap();
            assert_eq!(w.indexed_sources.len(), sources);
            let predicate = w.ranked_sql("");
            assert_eq!(predicate.contains(" INTERSECT "), n == 500);
            let stmt = conn.prepare(&format!("SELECT f.id {predicate}")).unwrap();
            assert_eq!(stmt.parameter_count(), w.args.len());
        }

        conn.execute("INSERT INTO cjk_pending VALUES (1)", [])
            .unwrap();
        let pending = sql("合同 invoice");
        assert!(
            pending.contains("instr(") && !pending.contains("INTERSECT"),
            "{pending}"
        );
    }

    #[test]
    fn a_single_file_match_can_stream_when_the_body_index_has_no_hits() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("body.db")).unwrap();
        let conn = index.conn();
        let sql = |query: &str| {
            let p = parse(query);
            build_where(&conn, &p, &[], false, needs_body_index(&conn, &p).unwrap())
                .unwrap()
                .ranked_sql("")
        };
        for query in ["report", "年度报告", "年度報告 ext:pdf"] {
            let plan = sql(query);
            assert!(plan.contains("CROSS JOIN files"), "{plan}");
            assert!(!plan.contains("content_fts"), "{plan}");
        }
        for query in ["合同", "résumé", "report plan", "report in:docs"] {
            assert!(sql(query).contains("content_fts"), "{query}");
        }
        conn.execute(
            "INSERT INTO content_fts(rowid,toks) VALUES(1,'reporting')",
            [],
        )
        .unwrap();
        assert!(sql("report").contains("content_fts"));
    }

    #[test]
    fn indexed_words_look_up_files_by_rowid() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("plan.db")).unwrap();
        let conn = index.conn();
        for (query, table, body) in [
            ("合", "files_cjk", false),
            ("合同", "files_cjk", true),
            ("name:合同", "files_cjk", false),
            ("in:合同", "files_cjk", false),
            ("年终总结", "files_fts", true),
            ("nzzj", "files_fts", true),
            ("合同 invoice", "files_cjk", true),
        ] {
            let w = build_where(&conn, &parse(query), &[], false, true).unwrap();
            let sql = format!("EXPLAIN QUERY PLAN SELECT f.id {}", w.ranked_sql(""));
            let plan = conn
                .prepare(&sql)
                .unwrap()
                .query_map(rusqlite::params_from_iter(w.args.iter()), |r| r.get::<_, String>(3))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap()
                .join(" / ");
            println!("{query:?} {plan}");
            assert!(
                plan.contains(table) && plan.contains("SEARCH f USING INTEGER PRIMARY KEY"),
                "{plan}"
            );
            assert_eq!(plan.contains("content_fts"), body, "{plan}");
            if query == "合同 invoice" {
                assert!(plan.contains("MERGE (INTERSECT)"), "{plan}");
                assert!(!plan.contains("TEMP B-TREE"), "{plan}");
            }
        }
    }

    #[test]
    fn parses_filters() {
        let p = parse("合同 kind:pdf >10mb in:Downloads after:2024-03 \"q3 report\"");
        assert_eq!(p.terms, vec!["合同".to_string(), "q3 report".to_string()]);
        assert_eq!(p.kinds, vec![Kind::Pdf]);
        assert_eq!(p.min_size, Some(10 * 1024 * 1024 + 1));
        assert_eq!(p.folders, vec!["Downloads".to_string()]);
        assert_eq!(p.after, Some(days_from_civil(2024, 3, 1) * 86_400));
        let p = parse("类型:视频 before:2023");
        assert_eq!(p.kinds, vec![Kind::Video]);
        assert_eq!(p.before, Some(days_from_civil(2024, 1, 1) * 86_400));
        // unknown key stays as text
        assert_eq!(parse("foo:bar").terms, vec!["foo:bar".to_string()]);
        let p = parse("cloud:Dropbox 云盘:百度网盘 cloud:GoogleDrive cloud:pCloud 报告");
        assert_eq!(p.clouds, vec!["dropbox", "baidu", "gdrive", "pcloud"]);
        assert_eq!(p.terms, vec!["报告".to_string()]);
    }

    #[test]
    fn parses_traditional_chinese_filters() {
        let p = parse("類型:影片 檔名:報告 副檔名:.mov 在:下載 之後:2024 之前:2025-06 雲端:Dropbox 旅行");
        assert_eq!(p.kinds, vec![Kind::Video]);
        assert_eq!(p.name_terms, vec!["報告".to_string()]);
        assert_eq!(p.exts, vec!["mov".to_string()]);
        assert_eq!(p.folders, vec!["下載".to_string()]);
        assert_eq!(p.after, Some(days_from_civil(2024, 1, 1) * 86_400));
        assert_eq!(p.before, Some(days_from_civil(2025, 7, 1) * 86_400));
        assert_eq!(p.clouds, vec!["dropbox"]);
        assert_eq!(p.terms, vec!["旅行".to_string()]);
        let kinds = |q: &str| parse(q).kinds;
        assert_eq!(kinds("類型:圖片"), vec![Kind::Image]);
        assert_eq!(kinds("類型：文件"), vec![Kind::Document]);
        assert_eq!(kinds("類型:簡報"), vec![Kind::Presentation]);
        assert_eq!(kinds("類型:試算表"), vec![Kind::Spreadsheet]);
        assert_eq!(kinds("類型:壓縮檔"), vec![Kind::Archive]);
        assert_eq!(kinds("類型:音訊"), vec![Kind::Audio]);
        assert_eq!(kinds("類型:電子書"), vec![Kind::Ebook]);
        assert_eq!(kinds("類型:設計"), vec![Kind::Design]);
        assert_eq!(parse("名:合約").name_terms, vec!["合約".to_string()]);
        assert_eq!(parse("後綴:pdf").exts, vec!["pdf".to_string()]);
    }

    #[test]
    fn civil_days() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(days_from_civil(2000, 3, 1), 11017);
    }
}
