//! One complete path set and the last non-empty change per collection.
//! A page or oversized observation must never replace a valid baseline.
use super::valid_file_path;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const MATCH_LIMIT: usize = 2048;
const BYTE_LIMIT: usize = 256 * 1024;
const SNAPSHOT_LIMIT: usize = 16;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MatchChange {
    pub at: i64,
    pub added: Vec<String>,
    pub removed: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MatchSnapshot {
    pub id: String,
    pub builtin: bool,
    pub revision: u64,
    pub latest: Option<MatchChange>,
    paths: Vec<String>,
}

fn valid_paths(paths: &[String]) -> bool {
    paths.len() <= MATCH_LIMIT
        && paths.iter().map(String::len).sum::<usize>() <= BYTE_LIMIT
        && paths.iter().all(|p| valid_file_path(p))
        && paths.windows(2).all(|pair| pair[0] < pair[1])
}

pub(super) fn deserialize<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<MatchSnapshot>, D::Error> {
    let mut clean = Vec::new();
    let mut seen = HashSet::new();
    if let serde_json::Value::Array(rows) = serde_json::Value::deserialize(deserializer)? {
        for row in rows {
            let Ok(row) = serde_json::from_value::<MatchSnapshot>(row) else {
                continue;
            };
            if row.id.is_empty()
                || row.id.len() > 160
                || row.revision == 0
                || row.revision > (1 << 53) - 1
                || !valid_paths(&row.paths)
                || row.latest.as_ref().is_some_and(|change| {
                    !(1..=253_402_300_799).contains(&change.at)
                        || change.added.is_empty() && change.removed.is_empty()
                        || !valid_paths(&change.added)
                        || !valid_paths(&change.removed)
                        || change
                            .added
                            .iter()
                            .any(|p| row.paths.binary_search(p).is_err())
                        || change
                            .removed
                            .iter()
                            .any(|p| row.paths.binary_search(p).is_ok())
                })
                || !seen.insert((row.builtin, row.id.clone()))
            {
                continue;
            }
            clean.push(row);
            if clean.len() == SNAPSHOT_LIMIT {
                break;
            }
        }
    }
    Ok(clean)
}

impl MatchSnapshot {
    pub fn matches(&self, id: &str, builtin: bool) -> bool {
        self.builtin == builtin && self.id == id
    }

    /// Construct a new version without changing the live settings or the
    /// timestamp on an unchanged visit. Compare paths exactly, including case.
    pub fn observe(
        history: &[Self],
        id: &str,
        builtin: bool,
        revision: u64,
        mut paths: Vec<String>,
        at: i64,
    ) -> Result<Option<Vec<Self>>, &'static str> {
        let old = history.iter().find(|row| row.matches(id, builtin));
        if revision != old.map_or(0, |row| row.revision) {
            return Err("collection_history_changed");
        }
        if paths.len() > MATCH_LIMIT || paths.iter().map(String::len).sum::<usize>() > BYTE_LIMIT {
            return Err("collection_history_limit");
        }
        paths.sort_unstable();
        if id.is_empty() || id.len() > 160 || !valid_paths(&paths) {
            return Err("collection_history_incomplete");
        }
        if old.is_some_and(|row| row.paths == paths) {
            return Ok(None);
        }
        let latest = old.map(|row| {
            let difference = |a: &[String], b: &[String]| {
                a.iter()
                    .filter(|p| b.binary_search(p).is_err())
                    .cloned()
                    .collect()
            };
            MatchChange {
                at,
                added: difference(&paths, &row.paths),
                removed: difference(&row.paths, &paths),
            }
        });
        let mut next = vec![Self {
            id: id.into(),
            builtin,
            revision: revision + 1,
            paths,
            latest,
        }];
        next.extend(
            history
                .iter()
                .filter(|row| !row.matches(id, builtin))
                .take(SNAPSHOT_LIMIT - 1)
                .cloned(),
        );
        Ok(Some(next))
    }
}
