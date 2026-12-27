//! Per-index LRU for keyword and browse pages. The connection mutex
//! serializes lookup, search and insertion, including same-handle writes.

use super::{CollectionSummary, Index, Parsed, SearchRequest, SearchResponse, Sort};
use anyhow::Result;
use rusqlite::Connection;
use std::collections::VecDeque;

const PAGES: usize = 16;
const SUMMARIES: usize = 64;
const MAX_ROW_BYTES: usize = 64 * 1024;

pub(super) fn eligible(req: &SearchRequest) -> bool {
    // Bound the retained parser allocations as well as the result rows.
    req.query.len() <= 1024 && req.kinds.len() <= 32
}

#[derive(PartialEq)]
pub(super) struct Key {
    pub parsed: Parsed,
    pub sort: Sort,
    pub content: bool,
}

// A recent open influences relevance through the last second of day 30.
// Consider every candidate, including ones outside the returned page.
pub(super) struct OpenWindow {
    pub since: i64,
    until: i64,
}

impl OpenWindow {
    pub fn new(since: i64) -> Self {
        Self {
            since,
            until: i64::MAX,
        }
    }

    pub fn recent(&mut self, last: i64) -> bool {
        const MONTH: i64 = 30 * 86_400;
        if last < self.since - MONTH {
            return false;
        }
        self.until = self.until.min(last.saturating_add(MONTH + 1));
        true
    }
}

struct Page {
    key: Key,
    offset: usize,
    window: OpenWindow,
    response: SearchResponse,
}

// data_version tracks commits from scanners, watchers and other handles.
// total_changes also catches record_open and direct writes via Index::conn.
type Revision = (i64, u64);

pub(super) fn revision(conn: &Connection) -> Result<Revision> {
    let version = conn
        .prepare_cached("PRAGMA data_version")?
        .query_row([], |r| r.get(0))?;
    Ok((version, conn.total_changes()))
}

#[derive(Default)]
pub(crate) struct SearchCache {
    version: Option<Revision>,
    pages: VecDeque<Page>,
    // Opening the collection grid must not evict saved search pages.
    summaries: VecDeque<(Key, CollectionSummary)>,
}

impl Index {
    pub(super) fn lock_search_cache(&self) -> std::sync::MutexGuard<'_, SearchCache> {
        self.search_cache.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn clear_search_cache(&self) {
        *self.lock_search_cache() = SearchCache::default();
    }
}

fn rows_needed(total: i64, offset: usize, limit: usize) -> usize {
    (total as usize).saturating_sub(offset).min(limit)
}

impl SearchCache {
    fn check_revision(&mut self, version: Revision) {
        if self.version != Some(version) {
            self.pages.clear();
            self.summaries.clear();
            self.version = Some(version);
        }
    }

    pub(super) fn summary(&mut self, version: Revision, key: &Key) -> Option<CollectionSummary> {
        self.check_revision(version);
        let i = self.summaries.iter().position(|(k, _)| k == key)?;
        let entry = self.summaries.remove(i)?;
        let value = entry.1;
        self.summaries.push_front(entry);
        Some(value)
    }

    pub(super) fn insert_summary(&mut self, key: Key, value: CollectionSummary) {
        if self.summaries.len() == SUMMARIES {
            self.summaries.pop_back();
        }
        self.summaries.push_front((key, value));
    }

    pub(super) fn get(
        &mut self,
        version: Revision,
        key: &Key,
        offset: usize,
        limit: usize,
        now: i64,
    ) -> Option<SearchResponse> {
        self.check_revision(version);
        let (i, range) = self.pages.iter().enumerate().find_map(|(i, page)| {
            if page.key != *key || !(page.window.since..page.window.until).contains(&now) {
                return None;
            }
            // A main-window page can answer the quick panel, but a short
            // page cannot imply that there are no more matches.
            let count = rows_needed(page.response.total, offset, limit);
            let start = if count == 0 {
                0
            } else {
                offset.checked_sub(page.offset)?
            };
            let end = start.checked_add(count)?;
            (end <= page.response.hits.len()).then_some((i, start..end))
        })?;
        let page = self.pages.remove(i)?;
        let result = SearchResponse {
            hits: page.response.hits[range].to_vec(),
            total: page.response.total,
            kind_counts: page.response.kind_counts.clone(),
            took_us: 0,
        };
        self.pages.push_front(page);
        Some(result)
    }

    pub(super) fn insert(
        &mut self,
        key: Key,
        offset: usize,
        limit: usize,
        window: OpenWindow,
        response: &SearchResponse,
    ) {
        if response.hits.len() != rows_needed(response.total, offset, limit) {
            return;
        }
        let mut bytes = std::mem::size_of_val(response.hits.as_slice());
        for row in &response.hits {
            bytes += row.path.len() + row.parent.len() + row.name.len() + row.ext.len();
            bytes += row.snippet.as_ref().map_or(0, String::len);
            bytes += row
                .provider
                .as_ref()
                .map_or(0, |p| p.id.len() + p.name.len());
            if bytes > MAX_ROW_BYTES {
                return;
            }
        }
        self.pages.retain(|p| p.key != key || p.offset != offset);
        if self.pages.len() == PAGES {
            self.pages.pop_back();
        }
        self.pages.push_front(Page {
            key,
            offset,
            window,
            response: response.clone(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revision_and_results_share_the_same_wal_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("snapshot.db")).unwrap();
        let writer = index.writer().unwrap();
        let mut reader = index.conn();
        let tx = reader.transaction().unwrap();
        let before = revision(&tx).unwrap();
        writer
            .execute("INSERT INTO meta(key, value) VALUES('cache_test', '1')", [])
            .unwrap();
        // A commit between the version check and the first SELECT must
        // only become visible to the next search.
        let visible = |conn: &Connection| {
            conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM meta WHERE key='cache_test')",
                [],
                |r| r.get::<_, bool>(0),
            )
            .unwrap()
        };
        assert!(!visible(&tx));
        assert_eq!(revision(&tx).unwrap(), before);
        tx.commit().unwrap();
        assert_ne!(revision(&reader).unwrap(), before);
        assert!(visible(&reader));
    }

    #[test]
    fn cached_offline_flag_is_recomputed_without_a_database_write() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("mount.db")).unwrap();
        let path = dir.path().join("report.txt");
        std::fs::write(&path, "report").unwrap();
        let row = crate::index::NewFile::from_path(
            &path,
            crate::Kind::Document,
            &path.metadata().unwrap(),
        )
        .unwrap();
        index.insert_files(&[row]).unwrap();
        let req = SearchRequest::default();
        let first = index.search(&req).unwrap();
        // Simulate a mount change without requiring a real removable disk.
        index.lock_search_cache().pages[0].response.hits[0].offline = !first.hits[0].offline;
        let (second, hit) = index.search_measured(&req, true).unwrap();
        assert!(hit);
        assert_eq!(second.hits, first.hits);
    }

    #[test]
    fn open_boost_expires_after_inclusive_cutoff_and_clock_rollback_misses() {
        let month = 30 * 86_400;
        let now = 10 * month;
        let mut window = OpenWindow::new(now);
        assert!(!window.recent(now - month - 1));
        assert!(window.recent(now - month));
        assert!(window.recent(now - 1));
        let key = || Key {
            parsed: Parsed::default(),
            sort: Sort::Relevance,
            content: true,
        };
        let empty = SearchResponse {
            hits: vec![],
            kind_counts: Default::default(),
            total: 0,
            took_us: u64::MAX,
        };
        let mut cache = SearchCache::default();
        let version = (1, 0);
        assert!(cache.get(version, &key(), 0, 8, now).is_none());
        cache.insert(key(), 0, 8, window, &empty);
        assert_eq!(cache.get(version, &key(), 0, 8, now).unwrap().took_us, 0);
        assert!(cache.get(version, &key(), 0, 8, now + 1).is_none());
        assert!(cache.get(version, &key(), 0, 8, now - 1).is_none());
    }

    #[test]
    fn hits_promote_pages_and_oversized_queries_do_not_evict_them() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::open(dir.path().join("lru.db")).unwrap();
        let hit = |i| {
            let req = SearchRequest {
                query: format!("report{i}"),
                ..Default::default()
            };
            index.search_measured(&req, true).unwrap().1
        };
        for i in 0..PAGES {
            assert!(!hit(i));
        }
        assert!(hit(0));
        assert!(!hit(PAGES));
        let big = SearchRequest {
            query: " ".repeat(1025),
            ..Default::default()
        };
        assert!(!index.search_measured(&big, true).unwrap().1);
        assert!(!index.search_measured(&big, true).unwrap().1);
        assert_eq!(index.lock_search_cache().pages.len(), PAGES);
        assert!(hit(2));
        assert!(hit(0));
        assert!(!hit(1));
    }
}
