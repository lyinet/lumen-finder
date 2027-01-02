//! First enabled match wins. The webview never submits a move list.
use super::tree::Tree;
use super::{folder, identity, issue, occupied, Batch, Identity, Issue, Row, Transfers};
use lumen_core::Kind;
use regex::{Regex, RegexBuilder};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Load,
    Save { rules: Vec<Rule> },
    Preview { source: PathBuf, rules: Vec<Rule> },
    Commit { revision: u64 },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    name: String,
    enabled: bool,
    target: String,
    extensions: String,
    kind: Option<Kind>,
    min: Option<u64>,
    max: Option<u64>,
    // Inclusive epoch seconds, derived from the user's local date range.
    since: Option<i64>,
    until: Option<i64>,
    pattern: String,
    regex: bool,
}

struct Matcher<'a> {
    rule: &'a Rule,
    extensions: Vec<String>,
    pattern: Regex,
}

fn compile(rules: &[Rule]) -> Result<Vec<Matcher<'_>>, Issue> {
    if rules.len() > 100 {
        return Err("ruleInvalid");
    }
    rules
        .iter()
        .map(|rule| {
            let target = &rule.target;
            if rule.name.trim().is_empty()
                || rule.name.len() > 256
                || target.trim().is_empty()
                || target.len() > 255
                || target.contains(['/', '\\', '\0'])
                || matches!(target.as_str(), "." | "..")
                || target.starts_with(".lumen-sync-")
                || rule.pattern.len() > 512
                || rule.extensions.len() > 512
                || rule.min.zip(rule.max).is_some_and(|(a, b)| a > b)
                || rule.since.zip(rule.until).is_some_and(|(a, b)| a > b)
            {
                return Err("ruleInvalid");
            }
            let extensions: Vec<_> = rule
                .extensions
                .split([',', '，'])
                .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .collect();
            if !rule.extensions.trim().is_empty() && extensions.is_empty() {
                return Err("ruleInvalid");
            }
            let source = if rule.regex {
                rule.pattern.clone()
            } else {
                regex::escape(&rule.pattern)
            };
            let pattern = RegexBuilder::new(&source)
                .case_insensitive(true)
                .size_limit(512 * 1024)
                .build()
                .map_err(|_| "patternInvalid")?;
            Ok(Matcher {
                rule,
                extensions,
                pattern,
            })
        })
        .collect()
}

impl Matcher<'_> {
    fn matches(&self, name: &str, ext: &str, id: Identity) -> bool {
        let r = self.rule;
        r.enabled
            && (self.extensions.is_empty() || self.extensions.iter().any(|e| e == ext))
            && r.kind.is_none_or(|k| Kind::from_ext(ext) == Some(k))
            && r.min.is_none_or(|n| id.2 >= n)
            && r.max.is_none_or(|n| id.2 <= n)
            && r.since.is_none_or(|n| id.3 >= n)
            && r.until.is_none_or(|n| id.3 <= n)
            && self.pattern.is_match(name)
    }
}

// One atomic SQLite update outside the disposable search index.
fn store(data: &Path) -> Result<Connection, Issue> {
    let db = Connection::open_with_flags(
        data.join("organize.sqlite"),
        OpenFlags::default() | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(|_| "storage")?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS rules (id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
    )
    .map_err(|_| "storage")?;
    Ok(db)
}

pub fn load(data: &Path) -> Result<Vec<Rule>, Issue> {
    let body: Option<String> = store(data)?
        .query_row("SELECT body FROM rules WHERE id=1", [], |row| row.get(0))
        .optional()
        .map_err(|_| "storage")?;
    serde_json::from_str(body.as_deref().unwrap_or("[]")).map_err(|_| "storage")
}

#[derive(Serialize)]
struct Entry {
    from: PathBuf,
    to: PathBuf,
    rule: Option<String>,
    status: Issue,
    #[serde(skip)]
    id: Identity,
}
#[derive(Serialize)]
pub struct Plan {
    revision: u64,
    source: PathBuf,
    rows: Vec<Entry>,
}

#[derive(Default)]
pub struct Planner {
    next: u64,
    pending: Option<(Tree, Plan)>,
}

impl Planner {
    pub fn save(&mut self, data: &Path, rules: &[Rule]) -> Result<(), Issue> {
        compile(rules)?;
        let json = serde_json::to_string(rules).map_err(|_| "storage")?;
        store(data)?
            .execute(
                "INSERT INTO rules VALUES(1, ?1) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                [json],
            )
            .map_err(|_| "storage")?;
        self.pending = None;
        Ok(())
    }

    pub fn preview(
        &mut self,
        source: PathBuf,
        rules: &[Rule],
        conflicts: impl Fn(&Path, &Path) -> bool,
    ) -> Result<&Plan, Issue> {
        self.pending = None;
        let matchers = compile(rules)?;
        let mut tree = Tree::open(source)?;
        let mut rows = Vec::new();
        for entry in fs::read_dir(&tree.root).map_err(issue)? {
            let from = entry.map_err(issue)?.path();
            let meta = from.symlink_metadata().map_err(issue)?;
            let Some(id) = super::file_identity(&meta) else {
                continue;
            };
            if rows.len() >= 50_000 {
                return Err("limit");
            }
            let name = from.file_name().unwrap().to_str().ok_or("invalid")?;
            let ext = from
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let mut to = PathBuf::new();
            let mut rule = None;
            let mut status = "unmatched";
            if let Some(m) = matchers.iter().find(|m| m.matches(name, &ext, id)) {
                let dir = Path::new(&m.rule.target);
                let target = tree.root.join(dir);
                to = target.join(name);
                rule = Some(m.rule.name.clone());
                status = (|| {
                    if occupied(&target)? {
                        let dest = folder(&target).ok_or("conflict")?;
                        if dest.0 != id.0 {
                            return Err("crossDevice");
                        }
                        tree.dirs.insert(dir.to_owned(), dest);
                        if occupied(&to)? {
                            return Err("conflict");
                        }
                    }
                    if conflicts(&from, &to) {
                        return Err("conflict");
                    }
                    Ok("ready")
                })()
                .unwrap_or_else(|reason| reason);
            }
            rows.push(Entry {
                from,
                to,
                rule,
                status,
                id,
            });
        }
        tree.check(Path::new(""))?;
        rows.sort_by(|a, b| a.from.cmp(&b.from));
        self.next += 1;
        let plan = Plan {
            revision: self.next,
            source: tree.root.clone(),
            rows,
        };
        Ok(&self.pending.insert((tree, plan)).1)
    }

    pub fn commit<'a, R>(
        &mut self,
        revision: u64,
        log: &'a mut Transfers<R>,
        conflicts: impl Fn(&Path, &Path) -> bool,
    ) -> Result<(&'a mut Batch<R>, Vec<PathBuf>), Issue> {
        if !self.pending.as_ref().is_some_and(|(_, p)| {
            p.revision == revision && p.rows.iter().any(|r| r.status == "ready")
        }) {
            return Err("staleTransfer");
        }
        let (mut tree, plan) = self.pending.take().unwrap();
        tree.check(Path::new(""))?;
        let parent = tree.dirs[Path::new("")];
        let rows = plan
            .rows
            .into_iter()
            .map(|entry| {
                let mut row = Row {
                    from: entry.from,
                    to: entry.to,
                    status: entry.status,
                    undoable: false,
                    id: 0,
                    source: Some(entry.id),
                    parent: Some(parent),
                    destination: None,
                    written: None,
                };
                if row.status == "ready" {
                    let mut prepare = || {
                        if identity(&row.from) != row.source {
                            return Err("changed");
                        }
                        let rel = row.to.parent().unwrap().strip_prefix(&tree.root).unwrap();
                        tree.ensure(rel)?;
                        if occupied(&row.to)? {
                            return Err("conflict");
                        }
                        Ok(tree.dirs[rel])
                    };
                    match prepare() {
                        Ok(dest) => row.destination = Some(dest),
                        Err(e) => row.status = e,
                    }
                }
                row
            })
            .collect();
        let batch = log.record("organize", plan.source, rows);
        let mut changed = vec![];
        // Direct directory selection also permits files outside the index.
        Transfers::apply_rows(
            batch,
            false,
            |_, _| true,
            conflicts,
            |_| unreachable!(),
            &mut changed,
            &mut HashMap::new(),
        );
        Ok((batch, changed))
    }
}
