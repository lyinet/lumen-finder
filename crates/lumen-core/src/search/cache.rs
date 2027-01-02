//! Per-index LRU for keyword and browse pages. The connection mutex
//! serializes lookup, search and insertion, including same-handle writes.

use super::{CollectionSummary, FileRecord, Index, Parsed, SearchRequest, SearchResponse, Sort};
use anyhow::Result;
use rusqlite::Connection;
use std::cmp::Reverse;
use std::collections::{BTreeMap, VecDeque};
use std::ffi::OsString;
use std::path::Path;
use std::sync::Arc;

const PAGES: usize = 16;
// Keep more IDs in one exact-key window than the LRU page count. The page
// records still use the smaller queue, while the IDs share the same 64 KiB
// budget and can cover longer forward scrolls.
pub(super) const RANK_PAGES: usize = 32;
// Base window for deep offsets, including the requested page. Batched
// selection can extend it up to RANK_PAGES without growing a heap.
pub(super) const DEEP_RANK_PAGES: usize = 8;
const SUMMARIES: usize = 64;
const MAX_ROW_BYTES: usize = 64 * 1024;
pub(super) const MAX_RANKED: usize = 1024;
pub(super) const MAIN_PAGE: usize = 80;
// The ranking survives promotion even as individual pages leave the LRU.
pub(super) const PANEL_ROWS: usize = RANK_PAGES * MAIN_PAGE;
// Retry compact keys once at a regular doubling boundary. This leaves
// three quarters of a full window unsorted when boosts cluster near the top.
const PANEL_RETRY: usize = 8 * MAIN_PAGE;

// Replacing a comparison key with a sorted ID saves the difference in
// their sizes. Sort just enough full pages to leave half the page budget
// for records, always including the first main-window page.
fn wide_prefix(rows: usize) -> usize {
    let excess = (rows * size_of::<PanelRow>()).saturating_sub(MAX_ROW_BYTES / 2);
    let savings = size_of::<PanelRow>() - size_of::<i64>();
    let pages = excess.div_ceil(savings * MAIN_PAGE).max(1);
    (pages * MAIN_PAGE).min(rows)
}

// Both initial and deferred partitions must include the ID tie-breaker.
fn take_sorted<T: Ord>(rows: &mut [T], take: usize) -> (&[T], &mut [T]) {
    if take != 0 && take < rows.len() {
        rows.select_nth_unstable(take);
    }
    let (next, rest) = rows.split_at_mut(take);
    next.sort_unstable();
    (next, rest)
}

// A mount can change without an index write. Share its status across the
// cached prefix and newly read suffix, then discard it with this request.
pub(super) fn page_offline(mut check: impl FnMut(&Path) -> bool) -> impl FnMut(&str) -> bool {
    let mut drives = BTreeMap::<OsString, bool>::new();
    move |path| {
        // On Unix only repeated separators or a leading dot component can
        // hide the initial /Volumes prefix from a byte comparison.
        #[cfg(unix)]
        if !path.starts_with(crate::config::VOLUMES)
            && !path.starts_with("//")
            && !path.starts_with("/.")
        {
            return false;
        }
        let path = Path::new(path);
        let Some(name) = crate::config::volume_name(path) else {
            return false;
        };
        if let Some(&offline) = drives.get(name) {
            return offline;
        }
        let offline = check(path);
        drives.insert(name.to_owned(), offline);
        offline
    }
}

pub(super) fn eligible(req: &SearchRequest) -> bool {
    // Bound the retained parser allocations as well as the result rows.
    req.query.len() <= 1024 && req.kinds.len() <= 32 && req.group.is_none()
        // An annotation edit need not change the index revision.
        && !super::query::expression::recognizes(&req.query)
}

#[derive(PartialEq)]
pub(super) struct Key {
    pub parsed: Parsed,
    pub sort: Sort,
    pub content: bool,
}

impl Key {
    // Only range edits need a complete ordering for later refinements.
    pub(super) fn keep_range(&self, offset: usize, limit: usize) -> bool {
        let p = &self.parsed;
        offset == 0
            && limit <= MAIN_PAGE
            && self.sort == Sort::Relevance
            && p.kinds.is_empty()
            && p.result_type.is_none_or(|f| f == super::ResultType::All)
            && (p.min_size.is_some()
                || p.max_size.is_some()
                || p.after.is_some()
                || p.before.is_some())
    }

    // All text and source filters must be identical. Numeric filters may only
    // narrow the original set. Kind chips are applied after counting the facets.
    fn covers(&self, next: &Key) -> bool {
        let p = &self.parsed;
        let q = &next.parsed;
        self.content == next.content
            && self.sort == next.sort
            && p.kinds.is_empty()
            && p.result_type == q.result_type
            && p.exact_parent == q.exact_parent
            && p.exact_paths == q.exact_paths
            && p.text_match == q.text_match
            && p.terms == q.terms
            && p.name_terms == q.name_terms
            && p.folders == q.folders
            && p.group == q.group
            && p.exts == q.exts
            && p.clouds == q.clouds
            && p.min_size
                .is_none_or(|n| q.min_size.is_some_and(|m| m >= n))
            && p.max_size
                .is_none_or(|n| q.max_size.is_some_and(|m| m <= n))
            && p.after.is_none_or(|t| q.after.is_some_and(|u| u >= t))
            && p.before.is_none_or(|t| q.before.is_some_and(|u| u <= t))
    }
}

// Same ordering as (RankKey::Relevance, id). Keep timestamps and IDs at
// full width, and narrow the counters only when every value fits.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct PanelRow {
    title: (u8, u16, Reverse<u16>),
    opened: Reverse<u16>,
    last: Reverse<i64>,
    mtime: Reverse<i64>,
    id: i64,
}

impl PanelRow {
    fn compact((key, id): &super::Candidate) -> Option<Self> {
        let super::RankKey::Relevance((tier, sum, Reverse(parts)), opened, last, mtime) = key
        else {
            return None;
        };
        Some(Self {
            title: (
                *tier,
                (*sum).try_into().ok()?,
                Reverse((*parts).try_into().ok()?),
            ),
            opened: Reverse(opened.0.try_into().ok()?),
            last: *last,
            mtime: *mtime,
            id: *id,
        })
    }
}

// Once the first page has been removed, the rest often has no open
// boosts at all. Omit those two constant fields only if every key fits.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct ShortRow {
    tier: u8,
    sum: u16,
    parts: Reverse<u8>,
    mtime: Reverse<u32>,
    id: u32,
}

impl ShortRow {
    fn compact((key, id): &super::Candidate) -> Option<Self> {
        let super::RankKey::Relevance((tier, sum, Reverse(parts)), Reverse(0), Reverse(0), mtime) =
            key
        else {
            return None;
        };
        Some(Self {
            tier: *tier,
            sum: (*sum).try_into().ok()?,
            parts: Reverse((*parts).try_into().ok()?),
            mtime: Reverse(mtime.0.try_into().ok()?),
            id: (*id).try_into().ok()?,
        })
    }
}

pub(super) enum PanelTail {
    Tied(Box<[u64]>),
    Short(Box<[ShortRow]>),
    Wide(Box<[PanelRow]>),
}

impl PanelTail {
    fn compact(rows: &[super::Candidate]) -> Option<Self> {
        if let Some(keys) = super::tied_keys(rows) {
            return Some(Self::Tied(keys.into_boxed_slice()));
        }
        let keys = rows.iter().map(ShortRow::compact).collect::<Option<_>>()?;
        Some(Self::Short(keys))
    }

    fn len(&self) -> usize {
        match self {
            Self::Tied(rows) => rows.len(),
            Self::Short(rows) => rows.len(),
            Self::Wide(rows) => rows.len(),
        }
    }

    fn bytes(&self) -> usize {
        match self {
            Self::Tied(rows) => std::mem::size_of_val(&**rows),
            Self::Short(rows) => std::mem::size_of_val(&**rows),
            Self::Wide(rows) => std::mem::size_of_val(&**rows),
        }
    }

    fn extend(&mut self, prefix: &[i64], take: usize) -> Box<[i64]> {
        fn advance<T: Ord + Copy>(
            prefix: &[i64],
            rows: &mut Box<[T]>,
            take: usize,
            id: impl Fn(&T) -> i64,
        ) -> Box<[i64]> {
            let (next, rest) = take_sorted(rows, take);
            let ids = prefix.iter().copied().chain(next.iter().map(id)).collect();
            *rows = Box::from(&*rest);
            ids
        }
        match self {
            Self::Tied(rows) => advance(prefix, rows, take, |&key| i64::from(key as u32)),
            Self::Short(rows) => advance(prefix, rows, take, |r| i64::from(r.id)),
            Self::Wide(rows) => advance(prefix, rows, take, |r| r.id),
        }
    }
}

// A window starts at the owning page's offset and requires the exact key.
// Only a complete ordering can answer tighter filters and recount facets.
pub(super) enum Ranking {
    None,
    Window(Box<[i64]>),
    Pending { prefix: Box<[i64]>, tail: PanelTail },
    Complete(Box<[RankedRow]>),
}

impl Ranking {
    pub(super) fn panel(mut prefix: Vec<i64>, mut tail: &mut [super::Candidate]) -> Self {
        let end = wide_prefix(prefix.len() + tail.len());
        let mut compact = PanelTail::compact(tail);
        if compact.is_none() && end > PANEL_RETRY {
            // Both paths need these IDs. Partition by the full ranking,
            // since title matches can put a recent open far down the list.
            let (next, rest) = take_sorted(tail, PANEL_RETRY - prefix.len());
            prefix.extend(next.iter().map(|r| r.1));
            tail = rest;
            compact = PanelTail::compact(tail);
        }
        if let Some(tail) = compact {
            return Self::Pending {
                prefix: prefix.into_boxed_slice(),
                tail,
            };
        }
        // Keep the same window for wide keys. Sort enough candidates in
        // place that only the deferred keys need a separate allocation.
        let (next, tail) = take_sorted(tail, end - prefix.len());
        prefix.extend(next.iter().map(|r| r.1));
        let Some(rows) = tail.iter().map(PanelRow::compact).collect() else {
            // A counter outside the compact range still sorts exactly.
            tail.sort_unstable();
            prefix.extend(tail.iter().map(|r| r.1));
            return Self::Window(prefix.into_boxed_slice());
        };
        Self::Pending {
            prefix: prefix.into_boxed_slice(),
            tail: PanelTail::Wide(rows),
        }
    }

    // Double the sorted prefix on sequential scrolls, or cover a jump in
    // one partition. Discard the comparison keys as their IDs become final.
    fn extend_panel(&mut self, end: usize) {
        if let Self::Pending { prefix, tail } = self {
            if end <= prefix.len() {
                return;
            }
            let take = (end - prefix.len()).max(prefix.len()).min(tail.len());
            let ids = tail.extend(prefix, take);
            if tail.len() == 0 {
                *self = Self::Window(ids);
            } else {
                *prefix = ids;
            }
        }
    }

    // Keep as much of a scrolling window as fits beside the page.
    // A range ranking must remain complete to answer narrower filters.
    fn fit(mut self, budget: usize, loaded: usize) -> Self {
        // Long paths or snippets may leave room only for the sorted IDs.
        if matches!(self, Self::Pending { .. }) && self.bytes() > budget {
            self.extend_panel(PANEL_ROWS);
        }
        if self.bytes() <= budget {
            return self;
        }
        if let Self::Window(ids) = self {
            let count = budget / std::mem::size_of::<i64>();
            if count > loaded {
                let mut ids = ids.into_vec();
                ids.truncate(count);
                return Self::Window(ids.into_boxed_slice());
            }
        }
        Self::None
    }

    fn bytes(&self) -> usize {
        match self {
            Self::None => 0,
            Self::Window(ids) => std::mem::size_of_val(&**ids),
            Self::Pending { prefix, tail } => std::mem::size_of_val(&**prefix) + tail.bytes(),
            Self::Complete(rows) => std::mem::size_of_val(&**rows),
        }
    }
}

// File contents, display fields and drive status are read on demand.
pub(super) struct RankedRow {
    pub category: usize,
    pub id: i64,
    pub kind: i64,
    pub size: i64,
    pub mtime: i64,
}

pub(super) struct Selection {
    // Reuse a contiguous prefix so only the suffix needs rows and snippets.
    pub prefix: Vec<FileRecord>,
    pub missing: Vec<i64>,
    pub total: i64,
    pub kind_counts: BTreeMap<String, i64>,
    pub result_counts: Option<[i64; 6]>,
    pub window: OpenWindow,
}

// A recent open influences relevance through the last second of day 30.
// Consider every candidate, including ones outside the returned page.
#[derive(Clone, Copy, PartialEq)]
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
    // Only non-ranking scroll pages can store their hits here instead
    // of response.hits. The ranking owner always keeps contiguous rows.
    shared: Vec<Arc<FileRecord>>,
    ranked: Ranking,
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
        let (i, page, start, count) = self.pages.iter().enumerate().find_map(|(i, page)| {
            if page.key != *key || !(page.window.since..page.window.until).contains(&now) {
                return None;
            }
            // A main-window page can answer the quick panel, but a short
            // page cannot imply that there are no more matches.
            let response = &page.response;
            let count = rows_needed(response.total, offset, limit);
            let start = if count == 0 {
                0
            } else {
                offset.checked_sub(page.offset)?
            };
            let end = start.checked_add(count)?;
            (end <= page.len()).then_some((i, page, start, count))
        })?;
        let result = SearchResponse {
            hits: page.copy_hits(start, count),
            total: page.response.total,
            kind_counts: page.response.kind_counts.clone(),
            result_counts: page.response.result_counts,
            took_us: 0,
        };
        // The most recently used page is already in place.
        if i != 0 {
            let page = self.pages.remove(i)?;
            self.pages.push_front(page);
        }
        Some(result)
    }

    pub(super) fn select(
        &mut self,
        version: Revision,
        key: &Key,
        offset: usize,
        limit: usize,
        now: i64,
    ) -> Option<Selection> {
        self.check_revision(version);
        let (i, result) = (0..self.pages.len()).find_map(|i| {
            let page = &self.pages[i];
            if !(page.window.since..page.window.until).contains(&now) {
                return None;
            }
            // Reject disjoint windows before looking through the LRU for rows.
            let range = || {
                let start = offset.checked_sub(page.offset)?;
                let count = rows_needed(page.response.total, offset, limit);
                Some(start..start.checked_add(count)?)
            };
            let result = match &page.ranked {
                Ranking::Window(ids) if page.key == *key => {
                    let ids = ids.get(range()?)?;
                    self.select_exact(page, offset, ids.iter().copied())
                }
                Ranking::Pending { prefix, tail } if page.key == *key => {
                    let range = range()?;
                    if range.end > prefix.len() + tail.len() {
                        return None;
                    }
                    self.pages[i].ranked.extend_panel(range.end);
                    let page = &self.pages[i];
                    let ids = match &page.ranked {
                        Ranking::Window(ids) | Ranking::Pending { prefix: ids, .. } => ids,
                        _ => unreachable!(),
                    };
                    self.select_exact(page, offset, ids[range].iter().copied())
                }
                Ranking::Complete(rows) if page.key == *key => {
                    let rows = rows.get(range()?)?;
                    self.select_exact(page, offset, rows.iter().map(|r| r.id))
                }
                Ranking::Complete(rows) if page.key.covers(key) => {
                    let loaded = self.longest_prefix(key, offset, page.window);
                    // A previous refinement may have loaded rows beyond the
                    // ranking owner's first page. Only borrow its first page.
                    let recent = &self.pages[0];
                    let previous = if i != 0
                        && offset == 0
                        && loaded.is_none()
                        && recent.offset == 0
                        && recent.window == page.window
                        && recent.key.covers(key)
                    {
                        recent.response.hits.as_slice()
                    } else {
                        &[]
                    };
                    page.refine(rows, &key.parsed, offset, limit, loaded, previous)
                }
                _ => return None,
            };
            Some((i, result))
        })?;
        if i != 0 {
            let page = self.pages.remove(i)?;
            self.pages.push_front(page);
        }
        Some(result)
    }

    // The ranking stays on its original page. A later page can cover more
    // of the next request, even after a shorter page moves to the LRU front.
    fn longest_prefix(
        &self,
        key: &Key,
        offset: usize,
        window: OpenWindow,
    ) -> Option<(&Page, usize)> {
        self.pages
            .iter()
            .filter_map(|page| {
                let first = offset.checked_sub(page.offset)?;
                (first < page.len() && page.window == window && page.key == *key)
                    .then_some((page, first))
            })
            .max_by_key(|(page, first)| page.len() - first)
    }

    fn select_exact(
        &self,
        owner: &Page,
        offset: usize,
        ids: impl ExactSizeIterator<Item = i64>,
    ) -> Selection {
        // Only the owner can start at zero for this key. Expanding the
        // quick panel therefore needs no additional page lookup.
        let loaded = if offset == 0 {
            Some((owner, 0))
        } else {
            self.longest_prefix(&owner.key, offset, owner.window)
        };
        let prefix = loaded
            .map(|(page, first)| page.copy_hits(first, ids.len()))
            .unwrap_or_default();
        let n = prefix.len();
        Selection {
            prefix,
            missing: ids.skip(n).collect(),
            total: owner.response.total,
            kind_counts: owner.response.kind_counts.clone(),
            result_counts: owner.response.result_counts,
            window: owner.window,
        }
    }

    pub(super) fn insert(
        &mut self,
        key: Key,
        offset: usize,
        limit: usize,
        window: OpenWindow,
        response: &SearchResponse,
        mut ranked: Ranking,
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
                // Long paths or snippets can exceed the page budget on
                // their own. Retain only the ordering for subsequent pages.
                if matches!(ranked, Ranking::None) || ranked.bytes() > MAX_ROW_BYTES {
                    return;
                }
                break;
            }
        }
        // Expanding a quick-panel page replaces it. Keep its complete
        // ordering if the larger page still fits the same memory budget.
        if let Some(i) = self
            .pages
            .iter()
            .position(|p| p.key == key && p.offset == offset)
        {
            let old = self.pages.remove(i).unwrap();
            if matches!(ranked, Ranking::None) && old.window == window {
                ranked = old.ranked;
            }
        }
        // Reuse immutable records across overlapping scroll pages, charging
        // each page for all its records, pointers and Arc reference counts.
        // Fall back to the original layout if sharing would trim a ranking
        // or put the page over budget.
        let overhead = response.hits.len() * 3 * size_of::<usize>();
        let mut shared = Vec::new();
        if offset != 0 && matches!(ranked, Ranking::None) && bytes + overhead <= MAX_ROW_BYTES {
            if let Some((prev, first)) = self.longest_prefix(&key, offset, window) {
                let old = prev.shared.get(first..).unwrap_or_default();
                let n = old.len().min(response.hits.len());
                if old[..n]
                    .iter()
                    .zip(&response.hits)
                    .all(|(a, b)| a.id == b.id)
                {
                    shared.reserve_exact(response.hits.len());
                    shared.extend_from_slice(&old[..n]);
                    shared.extend(response.hits[n..].iter().cloned().map(Arc::new));
                }
            }
        }
        let response = if bytes > MAX_ROW_BYTES || !shared.is_empty() {
            SearchResponse {
                hits: Vec::new(),
                total: response.total,
                kind_counts: response.kind_counts.clone(),
                result_counts: response.result_counts,
                took_us: 0,
            }
        } else {
            ranked = ranked.fit(MAX_ROW_BYTES - bytes, response.hits.len());
            response.clone()
        };
        if self.pages.len() == PAGES {
            self.pages.pop_back();
        }
        self.pages.push_front(Page {
            key,
            offset,
            window,
            response,
            shared,
            ranked,
        });
    }
}

impl Page {
    fn len(&self) -> usize {
        self.response.hits.len() + self.shared.len()
    }

    fn copy_hits(&self, start: usize, limit: usize) -> Vec<FileRecord> {
        let count = limit.min(self.len() - start);
        let mut hits = Vec::with_capacity(limit);
        if self.shared.is_empty() {
            hits.extend_from_slice(&self.response.hits[start..start + count]);
        } else {
            hits.extend(
                self.shared[start..start + count]
                    .iter()
                    .map(|r| (**r).clone()),
            );
        }
        hits
    }

    fn refine(
        &self,
        rows: &[RankedRow],
        p: &Parsed,
        offset: usize,
        limit: usize,
        loaded: Option<(&Page, usize)>,
        previous: &[FileRecord],
    ) -> Selection {
        // Kind::from_i64 indexes ALL. Ignore unknown IDs for facets while
        // keeping their rows in the unfiltered total, just like kind_map.
        let mut counts = [0i64; crate::Kind::ALL.len()];
        let mut result_counts = p.result_type.map(|_| [0; 6]);
        let mut total = 0usize;
        let mut prefix = Vec::new();
        let mut missing = Vec::new();
        // Match in rank order. The first miss exhausts the iterator, so
        // subsequent hits can never jump ahead of a missing record.
        let mut previous = previous.iter();
        // The matching page uses filtered positions. The original page
        // starts at zero and still uses the unfiltered positions.
        for (i, row) in rows.iter().enumerate() {
            if p.min_size.is_some_and(|n| row.size < n)
                || p.max_size.is_some_and(|n| row.size > n)
                || p.after.is_some_and(|t| row.mtime < t)
                || p.before.is_some_and(|t| row.mtime >= t)
            {
                continue;
            }
            if let Some(count) = counts.get_mut(row.kind as usize) {
                *count += 1;
            }
            if !p.kinds.is_empty() && !p.kinds.iter().any(|k| k.as_i64() == row.kind) {
                continue;
            }
            if let Some(counts) = &mut result_counts {
                counts[row.category] += 1;
            }
            if total >= offset && total - offset < limit {
                if let Some(hit) = loaded
                    .and_then(|(page, first)| {
                        let pos = first + (total - offset);
                        page.response
                            .hits
                            .get(pos)
                            .or_else(|| page.shared.get(pos).map(Arc::as_ref))
                    })
                    .or_else(|| self.response.hits.get(i))
                    .or_else(|| previous.find(|hit| hit.id == row.id))
                {
                    debug_assert_eq!(hit.id, row.id);
                    if prefix.is_empty() {
                        prefix.reserve(limit.min(rows.len() - i));
                    }
                    prefix.push(hit.clone());
                } else {
                    missing.push(row.id);
                }
            }
            total += 1;
        }
        Selection {
            prefix,
            missing,
            total: total as i64,
            result_counts,
            kind_counts: super::kind_map(
                counts
                    .into_iter()
                    .enumerate()
                    .filter_map(|(kind, n)| (n > 0).then_some((kind as i64, n))),
            ),
            window: self.window,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_page_checks_each_drive_once_and_forgets_its_status() {
        for disconnected in [true, false] {
            let mut probes = Vec::new();
            {
                let mut offline = page_offline(|path| {
                    probes.push(path.to_owned());
                    if path == Path::new("/Volumes/資料/a") {
                        disconnected
                    } else {
                        !disconnected
                    }
                });
                for local in [
                    "/Users/a",
                    "/Volumes",
                    "/Volumes2/a",
                    "Volumes/b",
                    "/a/Volumes/b",
                ] {
                    assert!(!offline(local));
                }
                assert_eq!(offline("/Volumes/資料/a"), disconnected);
                assert_eq!(offline("/Volumes/資料 2/b"), !disconnected);
                assert_eq!(offline("/Volumes/資料/sub/c"), disconnected);
                assert_eq!(offline("/Volumes/資料 2"), !disconnected);
                #[cfg(unix)]
                for alias in ["//Volumes/資料/d", "/./Volumes//./資料/e"] {
                    assert_eq!(offline(alias), disconnected);
                }
            }
            assert_eq!(
                probes,
                [Path::new("/Volumes/資料/a"), Path::new("/Volumes/資料 2/b")]
            );
        }
    }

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
            result_counts: None,
            total: 0,
            took_us: u64::MAX,
        };
        let mut cache = SearchCache::default();
        let version = (1, 0);
        assert!(cache.get(version, &key(), 0, 8, now).is_none());
        cache.insert(key(), 0, 8, window, &empty, Ranking::None);
        assert_eq!(cache.get(version, &key(), 0, 8, now).unwrap().took_us, 0);
        assert!(cache.get(version, &key(), 0, 8, now + 1).is_none());
        assert!(cache.get(version, &key(), 0, 8, now - 1).is_none());
    }

    fn ranked_index(dir: &std::path::Path) -> Index {
        ranked_index_with_rows(dir, 1024)
    }

    fn ranked_index_with_rows(dir: &std::path::Path, count: usize) -> Index {
        let index = Index::open(dir.join("rank.db")).unwrap();
        index
            .conn()
            .execute(
                "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?1)
             INSERT INTO files(path,name,parent,name_py,ext,kind,size,mtime,ctime,cloud,seen_gen,first_gen,changed_gen)
             SELECT '/report'||i,'report'||i,'/','','',0,i,i,0,0,1,1,1 FROM n;",
                [count as i64],
            )
            .unwrap();
        index
    }

    #[test]
    fn ranked_windows_require_full_coverage_and_a_current_exact_key() {
        let dir = tempfile::tempdir().unwrap();
        let index = ranked_index(dir.path());
        let req = SearchRequest {
            query: "report".into(),
            offset: 80,
            limit: 40,
            ..Default::default()
        };
        index.search_measured(&req, false).unwrap();
        assert!(index.lock_search_cache().pages.is_empty());
        index.search(&req).unwrap();
        let mut cache = index.lock_search_cache();
        let version = cache.version.unwrap();
        let page = &mut cache.pages[0];
        let expected = (page.response.total as usize)
            .saturating_sub(req.offset)
            .min(RANK_PAGES * req.limit);
        assert_eq!(page.ranked.bytes(), expected * std::mem::size_of::<i64>());
        page.window = OpenWindow {
            since: 100,
            until: 110,
        };
        let key = |query| Key {
            parsed: super::super::parse(query),
            sort: Sort::Relevance,
            content: index.content_search_enabled(),
        };
        let query = key("report");
        let overlap = cache.select(version, &query, 112, 16, 109).unwrap();
        assert_eq!(overlap.prefix, cache.pages[0].response.hits[32..]);
        assert_eq!(overlap.missing, (897..=904).rev().collect::<Vec<_>>());
        let last = cache.select(version, &query, 640, 80, 109).unwrap();
        assert!(last.prefix.is_empty());
        assert_eq!(last.missing, (305..=384).rev().collect::<Vec<_>>());
        assert_eq!(last.window.until, 110);
        assert!(cache.select(version, &query, 79, 80, 105).is_none());
        assert!(cache.select(version, &query, 1025, 80, 105).is_none());
        assert!(cache.select(version, &query, 640, 80, 110).is_none());
        assert!(cache.select(version, &query, 640, 80, 99).is_none());
        assert!(cache
            .select(version, &key("report >1"), 640, 80, 105)
            .is_none());
        assert!(cache
            .select(version, &key("report kind:pdf"), 640, 80, 105)
            .is_none());
    }

    #[test]
    fn deep_scroll_keeps_the_original_ranking_beyond_the_page_lru() {
        let dir = tempfile::tempdir().unwrap();
        let index = ranked_index_with_rows(dir.path(), 1025);
        let mut req = SearchRequest {
            query: "report".into(),
            offset: 512,
            limit: 16,
            ..Default::default()
        };
        let start = req.offset;
        // The seventeenth insertion evicts a page. The original ranking
        // should survive because each selection promotes it.
        for i in 0..=PAGES {
            req.offset = start + i * req.limit;
            index.search(&req).unwrap();
        }
        let key = Key {
            parsed: super::super::parse(&req.query),
            sort: req.sort,
            content: index.content_search_enabled(),
        };
        let mut cache = index.lock_search_cache();
        assert_eq!(cache.pages.len(), PAGES);
        let version = cache.version.unwrap();
        let now = cache.pages[0].window.since;
        let mut select = |offset| cache.select(version, &key, offset, req.limit, now);
        for i in PAGES + 1..RANK_PAGES {
            let offset = start + i * req.limit;
            let ids = (1..=1025).rev().skip(offset).take(req.limit);
            assert_eq!(select(offset).unwrap().missing, ids.collect::<Vec<i64>>());
        }
        // One ID beyond the window requires a new ranking.
        assert!(select(start + (RANK_PAGES - 1) * req.limit + 1).is_none());
        assert_eq!(cache.pages[0].offset, start);
    }

    #[test]
    fn only_id_windows_may_be_trimmed_to_fit_the_page_budget() {
        let ids = || Ranking::Window((1..=320).collect());
        let budget = 160 * std::mem::size_of::<i64>();
        let Ranking::Window(kept) = ids().fit(budget + 1, 80) else {
            panic!("the first two pages fit");
        };
        assert_eq!(kept.len(), 160);
        assert_eq!(kept[159], 160);
        assert!(matches!(ids().fit(budget / 2, 80), Ranking::None));
        let complete = Ranking::Complete(
            (1..=100)
                .map(|id| RankedRow {
                    id,
                    kind: 0,
                    category: 0,
                    size: 1,
                    mtime: 0,
                })
                .collect(),
        );
        assert!(matches!(complete.fit(budget, 8), Ranking::None));
    }

    #[test]
    fn long_paths_cache_ids_without_claiming_a_page_hit() {
        let dir = tempfile::tempdir().unwrap();
        let index = ranked_index(dir.path());
        let parent = format!("/docs{}", "/documents".repeat(45));
        index
            .conn()
            .execute("UPDATE files SET parent=?1, path=?1||'/'||name", [parent])
            .unwrap();
        let mut req = SearchRequest {
            query: "report".into(),
            limit: MAIN_PAGE,
            ..Default::default()
        };
        for offset in [0, 0, 80, 944] {
            req.offset = offset;
            let (page, hit) = index.search_measured(&req, true).unwrap();
            assert!(!hit);
            assert_eq!(
                page.hits,
                index.search_measured(&req, false).unwrap().0.hits
            );
            let cache = index.lock_search_cache();
            assert_eq!(cache.pages.len(), 1);
            let owner = &cache.pages[0];
            assert_eq!(owner.offset, 0);
            assert!(owner.response.hits.is_empty());
            assert!(matches!(&owner.ranked, Ranking::Window(ids) if ids.len() == 1024));
        }
        index
            .conn()
            .execute("DELETE FROM files WHERE id=1", [])
            .unwrap();
        assert_eq!(index.search(&req).unwrap().total, 1023);
    }

    #[test]
    fn scrolling_reuses_the_longest_current_prefix_beyond_the_original_page() {
        for (initial, query) in [
            ("report", "report"),
            ("report >=1", "report >=1"),
            ("report >=1", "report >=1 <=800 kind:document"),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let index = ranked_index(dir.path());
            let mut req = SearchRequest {
                query: initial.into(),
                limit: MAIN_PAGE,
                ..Default::default()
            };
            index.search(&req).unwrap();
            req.query = query.into();
            // Move the shorter overlap to the front without evicting the longer one.
            for (offset, hit) in [(80, false), (88, false), (80, true)] {
                req.offset = offset;
                assert_eq!(index.search_measured(&req, true).unwrap().1, hit);
            }
            req.offset = 96;
            let expected = index.search_measured(&req, false).unwrap().0;
            let key = Key {
                parsed: super::super::parse(query),
                sort: req.sort,
                content: index.content_search_enabled(),
            };
            let mut cache = index.lock_search_cache();
            let version = cache.version.unwrap();
            let now = crate::index::now();
            let check = |cache: &mut SearchCache, n: usize| {
                let page = cache
                    .select(version, &key, req.offset, req.limit, now)
                    .unwrap();
                assert_eq!(page.prefix, expected.hits[..n]);
                assert!(page
                    .missing
                    .iter()
                    .copied()
                    .eq(expected.hits[n..].iter().map(|h| h.id)));
                assert_eq!(page.total, expected.total);
                assert_eq!(page.kind_counts, expected.kind_counts);
            };
            check(&mut cache, 72);
            let i = cache.pages.iter().position(|p| p.offset == 88).unwrap();
            let window = cache.pages[i].window;
            cache.pages[i].window.until = now;
            check(&mut cache, 64);
            cache.pages[i].window = window;
            cache.pages[i].key.content = !key.content;
            check(&mut cache, 64);
        }
    }

    #[test]
    fn derived_pages_recheck_mounts_even_when_all_records_are_cached() {
        let dir = tempfile::tempdir().unwrap();
        let index = ranked_index(dir.path());
        for (query, next) in [("report", "report"), ("report >=1", "report <=1022 >=1")] {
            let mut req = SearchRequest {
                query: query.into(),
                limit: 8,
                ..Default::default()
            };
            let first = index.search(&req).unwrap();
            for hit in &mut index.lock_search_cache().pages[0].response.hits {
                hit.offline = !hit.offline;
            }
            req.query = next.into();
            req.offset = 1;
            req.limit = if query == next { 10 } else { 4 };
            let (derived, hit) = index.search_measured(&req, true).unwrap();
            assert!(!hit);
            assert_eq!(
                derived.hits,
                index.search_measured(&req, false).unwrap().0.hits
            );
            if query != next {
                assert_eq!(derived.hits, first.hits[3..7]);
            }
            assert!(index.search_measured(&req, true).unwrap().1);
        }
    }

    #[test]
    fn panel_prefix_uses_the_fewest_full_pages_that_fit() {
        assert_eq!(size_of::<ShortRow>(), 12);
        let bytes = MAIN_PAGE * size_of::<i64>() + (PANEL_ROWS - MAIN_PAGE) * size_of::<ShortRow>();
        assert!(bytes <= MAX_ROW_BYTES / 2);
        for rows in 0..=PANEL_ROWS {
            let prefix = wide_prefix(rows);
            let bytes = |n| n * size_of::<i64>() + (rows - n) * size_of::<PanelRow>();
            assert!((rows.min(MAIN_PAGE)..=rows).contains(&prefix));
            assert!(prefix == rows || prefix % MAIN_PAGE == 0);
            assert!(bytes(prefix) <= MAX_ROW_BYTES / 2);
            if prefix > MAIN_PAGE {
                assert!(bytes(prefix - MAIN_PAGE) > MAX_ROW_BYTES / 2);
            }
        }
    }

    #[test]
    fn panel_scroll_sorts_in_stages_and_keeps_ties_in_id_order() {
        use super::super::RankKey::Relevance;
        let mut rows: Vec<_> = (1..=977)
            .rev()
            .map(|id| {
                let key = Relevance((1, 0, Reverse(1)), Reverse(0), Reverse(0), Reverse(id % 13));
                (key, id)
            })
            .collect();
        rows.sort_unstable();
        let expected: Vec<_> = rows.iter().map(|r| r.1).collect();
        let tail = &mut rows[MAIN_PAGE..];
        tail.reverse();
        let mut ranking = Ranking::panel(expected[..MAIN_PAGE].to_vec(), tail);
        // Overlap the first page, jump past a doubling, then go back.
        for (end, sorted) in [(81, 160), (401, 401), (160, 401), (402, 802)] {
            ranking.extend_panel(end);
            let Ranking::Pending { prefix, tail } = &ranking else {
                panic!("expected more deferred keys");
            };
            assert_eq!(&**prefix, &expected[..sorted]);
            assert_eq!(tail.len(), expected.len() - sorted);
            assert!(ranking.bytes() <= MAX_ROW_BYTES / 2);
        }
        ranking.extend_panel(expected.len());
        assert!(matches!(ranking, Ranking::Window(ids) if *ids == expected));
    }

    #[test]
    fn panel_ids_cover_scrolling_after_expansion_but_cannot_refine() {
        let dir = tempfile::tempdir().unwrap();
        let count = PANEL_ROWS + 1;
        let index = ranked_index_with_rows(dir.path(), count);
        let expected: Vec<_> = (1..=count as i64).rev().collect();
        let mut req = SearchRequest {
            query: "report".into(),
            limit: 8,
            ..Default::default()
        };
        let key = Key {
            parsed: super::super::parse("report"),
            sort: Sort::Relevance,
            content: index.content_search_enabled(),
        };
        assert_eq!(index.search(&req).unwrap().total, count as i64);
        {
            let mut cache = index.lock_search_cache();
            let version = cache.version.unwrap();
            let now = crate::index::now();
            assert!(cache.pages[0].ranked.bytes() <= MAX_ROW_BYTES / 2);
            let expanded = cache.select(version, &key, 0, 80, now).unwrap();
            assert_eq!(expanded.prefix, cache.pages[0].response.hits);
            assert_eq!(expanded.missing, expected[8..80]);
            assert!(cache
                .select(version, &key, PANEL_ROWS - MAIN_PAGE + 1, MAIN_PAGE, now)
                .is_none());
            let Ranking::Pending { prefix, tail } = &cache.pages[0].ranked else {
                panic!("a disjoint page must leave the ranking alone");
            };
            assert!(matches!(tail, PanelTail::Tied(_)));
            assert_eq!(prefix.len(), MAIN_PAGE);
            assert_eq!(prefix.len() + tail.len(), PANEL_ROWS);
        }
        req.limit = MAIN_PAGE;
        assert_eq!(index.search(&req).unwrap().hits.len(), MAIN_PAGE);
        {
            let mut cache = index.lock_search_cache();
            let version = cache.version.unwrap();
            let now = crate::index::now();
            assert!(matches!(&cache.pages[0].ranked, Ranking::Pending { .. }));
            let overlap = cache.select(version, &key, 8, MAIN_PAGE, now).unwrap();
            assert_eq!(overlap.prefix, cache.pages[0].response.hits[8..]);
            assert_eq!(overlap.missing, expected[80..88]);
            let next = cache
                .select(version, &key, MAIN_PAGE, MAIN_PAGE, now)
                .unwrap();
            assert!(next.prefix.is_empty());
            assert_eq!(next.missing, expected[80..160]);
            let seventh = cache.select(version, &key, 480, 80, now).unwrap();
            assert_eq!(seventh.missing, expected[480..560]);
            let fourteenth = cache.select(version, &key, 1040, 80, now).unwrap();
            assert_eq!(fourteenth.missing, expected[1040..1120]);
            let seventeenth = cache.select(version, &key, 1280, 80, now).unwrap();
            assert_eq!(seventeenth.missing, expected[1280..1360]);
            let last = cache
                .select(version, &key, PANEL_ROWS - MAIN_PAGE, MAIN_PAGE, now)
                .unwrap();
            assert_eq!(last.missing, expected[PANEL_ROWS - MAIN_PAGE..PANEL_ROWS]);
            assert!(
                matches!(&cache.pages[0].ranked, Ranking::Window(ids) if ids.len() == PANEL_ROWS)
            );
            // The panel retained only IDs, not a complete range ranking.
            let narrower = Key {
                parsed: super::super::parse("report >=1"),
                ..key
            };
            assert!(cache.select(version, &narrower, 0, 8, now).is_none());
        }
    }

    #[test]
    fn short_panel_keys_preserve_order_and_reject_lossy_conversions() {
        use super::super::RankKey::Relevance;
        let max = i64::from(u32::MAX);
        let row = |tier, sum, parts, opened, last, mtime, id| {
            (
                Relevance(
                    (tier, sum, Reverse(parts)),
                    Reverse(opened),
                    Reverse(last),
                    Reverse(mtime),
                ),
                id,
            )
        };
        let mut rows = [
            row(2, 0, 0, 0, 0, 0, 1),
            row(1, 65535, 0, 0, 0, 0, 2),
            row(1, 0, 255, 0, 0, 0, 3),
            row(1, 0, 1, 0, 0, max, max),
            row(1, 0, 1, 0, 0, max, 0),
            row(1, 0, 1, 0, 0, 0, 4),
        ];
        let mut short = rows.each_ref().map(|r| ShortRow::compact(r).unwrap());
        short.sort_unstable();
        rows.sort_unstable();
        assert_eq!(short.map(|r| i64::from(r.id)), rows.map(|r| r.1));
        for bad in [
            row(0, 65536, 0, 0, 0, 0, 1),
            row(0, 0, 256, 0, 0, 0, 1),
            row(0, 0, 0, 1, 0, 0, 1),
            row(0, 0, 0, 0, 1, 0, 1),
            row(0, 0, 0, 0, 0, -1, 1),
            row(0, 0, 0, 0, 0, max + 1, 1),
            row(0, 0, 0, 0, 0, 0, -1),
            row(0, 0, 0, 0, 0, 0, max + 1),
        ] {
            assert!(ShortRow::compact(&bad).is_none());
        }
    }

    #[test]
    fn tied_panel_keeps_one_word_per_row_through_jumps_and_budget_trimming() {
        use super::super::RankKey::Relevance;
        let max = i64::from(u32::MAX);
        let mut rows: Vec<_> = (0..PANEL_ROWS as i64)
            .map(|i| {
                let id = if i % 2 == 0 { i } else { max - i / 2 };
                let time = if i % 3 == 0 { 0 } else { max };
                let key = Relevance((2, 1, Reverse(1)), Reverse(3), Reverse(99), Reverse(time));
                (key, id)
            })
            .collect();
        rows.sort_unstable();
        let expected: Vec<_> = rows.iter().map(|r| r.1).collect();
        let tail = &mut rows[MAIN_PAGE..];
        tail.reverse();
        let mut ranking = Ranking::panel(expected[..MAIN_PAGE].to_vec(), tail);
        let bytes = PANEL_ROWS * size_of::<i64>();
        assert_eq!(ranking.bytes(), bytes);
        ranking = ranking.fit(bytes, 8);
        for end in [MAIN_PAGE, 161, PANEL_RETRY + 1, 401, 1281] {
            ranking.extend_panel(end);
            let Ranking::Pending { prefix, .. } = &ranking else {
                panic!("expected deferred keys");
            };
            assert_eq!(&prefix[..end], &expected[..end]);
            assert_eq!(ranking.bytes(), bytes);
        }
        let trimmed = ranking.fit(bytes - 1, 8);
        assert!(matches!(trimmed, Ranking::Window(ids) if *ids == expected[..PANEL_ROWS - 1]));
    }

    #[test]
    fn a_single_late_difference_keeps_the_title_or_open_history_in_the_panel() {
        use super::super::RankKey::Relevance;
        let row = |id, sum, count, last| {
            (
                Relevance(
                    (1, sum, Reverse(0)),
                    Reverse(count),
                    Reverse(last),
                    Reverse(0),
                ),
                id,
            )
        };
        for (sum, count, last) in [(1, 0, 0), (0, 1, 0), (0, 0, 1)] {
            let mut tail = vec![row(2, 0, 0, 0), row(3, 0, 0, 0), row(1, sum, count, last)];
            let prefix: Vec<_> = (-(MAIN_PAGE as i64)..0).collect();
            let mut ranking = Ranking::panel(prefix, &mut tail);
            let Ranking::Pending { tail: keys, .. } = &ranking else {
                panic!("expected deferred keys");
            };
            assert_eq!(matches!(keys, PanelTail::Short(_)), sum == 1);
            assert_eq!(matches!(keys, PanelTail::Wide(_)), sum == 0);
            ranking.extend_panel(PANEL_ROWS);
            tail.sort_unstable();
            let expected: Vec<_> = tail.iter().map(|r| r.1).collect();
            assert!(matches!(ranking, Ranking::Window(ids) if ids[MAIN_PAGE..] == expected));
        }
    }

    #[test]
    fn panel_retries_short_keys_only_when_the_entire_suffix_fits() {
        use super::super::RankKey::Relevance;
        for opened in [MAIN_PAGE, MAIN_PAGE + 1, PANEL_RETRY, PANEL_RETRY + 1] {
            let mut rows: Vec<_> = (1..=PANEL_ROWS as i64)
                .map(|id| {
                    let boost = i64::from(id <= opened as i64);
                    let key = Relevance(
                        (1, 0, Reverse(1)),
                        Reverse(boost),
                        Reverse(boost),
                        Reverse(id % 7),
                    );
                    (key, id)
                })
                .collect();
            rows.sort_unstable();
            let expected: Vec<_> = rows.iter().map(|r| r.1).collect();
            let tail = &mut rows[MAIN_PAGE..];
            tail.reverse();
            let mut ranking = Ranking::panel(expected[..MAIN_PAGE].to_vec(), tail);
            let Ranking::Pending { prefix, tail } = &ranking else {
                panic!("expected deferred keys for {opened} recent opens");
            };
            let sorted = if opened <= MAIN_PAGE {
                MAIN_PAGE
            } else if opened <= PANEL_RETRY {
                PANEL_RETRY
            } else {
                wide_prefix(PANEL_ROWS)
            };
            assert_eq!(&**prefix, &expected[..sorted]);
            assert_eq!(matches!(tail, PanelTail::Tied(_)), opened <= PANEL_RETRY);
            assert_eq!(tail.len(), PANEL_ROWS - sorted);
            assert!(ranking.bytes() <= MAX_ROW_BYTES / 2);
            for end in [PANEL_RETRY + 1, PANEL_ROWS / 2 + 1, PANEL_ROWS] {
                ranking.extend_panel(end);
                let ids = match &ranking {
                    Ranking::Pending { prefix, .. } | Ranking::Window(prefix) => prefix,
                    _ => unreachable!(),
                };
                assert_eq!(&ids[..end], &expected[..end]);
            }
        }
    }

    #[test]
    fn wide_panel_tail_keeps_the_full_window_within_budget() {
        use super::super::RankKey::Relevance;
        let mut rows: Vec<_> = (1..=PANEL_ROWS as i64)
            .map(|id| {
                let key = Relevance((1, 0, Reverse(0)), Reverse(0), Reverse(0), Reverse(-id % 7));
                (key, id)
            })
            .collect();
        rows.sort_unstable();
        let expected: Vec<_> = rows.iter().map(|r| r.1).collect();
        let tail = &mut rows[MAIN_PAGE..];
        tail.reverse();
        let mut ranking = Ranking::panel(expected[..MAIN_PAGE].to_vec(), tail);
        let Ranking::Pending { prefix, tail } = &ranking else {
            panic!("expected a deferred wide ranking");
        };
        assert!(matches!(tail, PanelTail::Wide(_)));
        assert_eq!(prefix.len(), wide_prefix(PANEL_ROWS));
        assert_eq!(&**prefix, &expected[..prefix.len()]);
        assert_eq!(prefix.len() + tail.len(), PANEL_ROWS);
        assert!(ranking.bytes() <= MAX_ROW_BYTES / 2);
        ranking.extend_panel(PANEL_ROWS);
        assert!(matches!(ranking, Ranking::Window(ids) if *ids == expected));
    }

    #[test]
    fn wide_panel_overflow_in_the_last_page_preserves_all_ids() {
        use super::super::RankKey::Relevance;
        let mut tail: Vec<_> = (MAIN_PAGE as i64 + 1..=PANEL_ROWS as i64)
            .rev()
            .map(|id| {
                let sum = if id == PANEL_ROWS as i64 {
                    usize::MAX
                } else {
                    0
                };
                let key = Relevance((1, sum, Reverse(0)), Reverse(0), Reverse(0), Reverse(-1));
                (key, id)
            })
            .collect();
        let expected: Vec<_> = (1..=PANEL_ROWS as i64).collect();
        let ranking = Ranking::panel(expected[..MAIN_PAGE].to_vec(), &mut tail);
        assert!(ranking.bytes() <= MAX_ROW_BYTES / 2);
        assert!(matches!(ranking, Ranking::Window(ids) if *ids == expected));
    }

    #[test]
    fn compact_panel_keys_preserve_order_or_sort_at_full_width() {
        use super::super::RankKey::Relevance;
        let max = u16::MAX as usize;
        let row = |sum, parts, count, last, mtime, id| {
            (
                Relevance(
                    (2, sum, Reverse(parts)),
                    Reverse(count),
                    Reverse(last),
                    Reverse(mtime),
                ),
                id,
            )
        };
        for (sum, parts, count, fits) in [
            (max, max, max as i64, true),
            (max + 1, 0, 0, false),
            (0, max + 1, 0, false),
            (0, 0, max as i64 + 1, false),
            (0, 0, -1, false),
        ] {
            let mut tail = vec![
                row(0, 0, 1, 7, i64::MIN, 10),
                row(0, 0, 1, 7, i64::MAX, i64::MAX),
                row(0, 0, 1, 7, i64::MAX, 11),
                row(0, 0, 1, i64::MAX, 0, 12),
                row(0, 0, 2, 0, 0, 13),
                row(0, 1, 0, 0, 0, 14),
                row(1, 2, 3, 4, 5, 15),
                row(sum, parts, count, 0, 0, 16),
            ];
            let prefix: Vec<_> = (-(MAIN_PAGE as i64)..0).collect();
            let mut ranking = Ranking::panel(prefix.clone(), &mut tail);
            assert_eq!(matches!(ranking, Ranking::Pending { .. }), fits);
            ranking.extend_panel(PANEL_ROWS);
            let Ranking::Window(ids) = ranking else {
                panic!("expected exact IDs");
            };
            tail.sort_unstable();
            let expected: Vec<_> = prefix.into_iter().chain(tail.iter().map(|r| r.1)).collect();
            assert_eq!(&*ids, expected);
        }
    }

    #[test]
    fn tight_panel_budget_keeps_the_best_ids_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let index = ranked_index(dir.path());
        index
            .search(&SearchRequest {
                query: "report".into(),
                limit: 8,
                ..Default::default()
            })
            .unwrap();
        let page = index.lock_search_cache().pages.pop_front().unwrap();
        assert!(matches!(page.ranked, Ranking::Pending { .. }));
        assert!(page.ranked.bytes() <= MAX_ROW_BYTES / 2);
        let count = MAIN_PAGE + 3;
        let budget = count * std::mem::size_of::<i64>();
        let Ranking::Window(ids) = page.ranked.fit(budget, MAIN_PAGE) else {
            panic!("expected the sorted IDs to fit");
        };
        assert_eq!(&*ids, &(1..=1024).rev().take(count).collect::<Vec<_>>());
    }

    #[test]
    fn overlapping_scroll_pages_share_records_and_keep_independent_hits() {
        let dir = tempfile::tempdir().unwrap();
        let index = ranked_index_with_rows(dir.path(), 256);
        let mut req = SearchRequest {
            query: "report >=1".into(),
            limit: MAIN_PAGE,
            ..Default::default()
        };
        for offset in [0, 8, 16] {
            req.offset = offset;
            let (mut page, hit) = index.search_measured(&req, true).unwrap();
            assert!(!hit);
            assert_eq!(
                page.hits,
                index.search_measured(&req, false).unwrap().0.hits
            );
            page.hits[0].name.clear();
        }
        {
            let cache = index.lock_search_cache();
            let at = |offset| cache.pages.iter().find(|p| p.offset == offset).unwrap();
            assert!(at(0).shared.is_empty());
            for (a, b) in at(8).shared[8..].iter().zip(&at(16).shared) {
                assert!(Arc::ptr_eq(a, b));
            }
            assert_eq!(at(16).shared.len(), MAIN_PAGE);
        }
        for offset in [16, 8, 0] {
            req.offset = offset;
            let (page, hit) = index.search_measured(&req, true).unwrap();
            assert!(hit);
            assert_eq!(
                page.hits,
                index.search_measured(&req, false).unwrap().0.hits
            );
        }
    }

    #[test]
    fn successive_refinements_reuse_the_previous_pages_matching_prefix() {
        let dir = tempfile::tempdir().unwrap();
        let index = ranked_index_with_rows(dir.path(), 96);
        let search = |query: &str| {
            index
                .search(&SearchRequest {
                    query: query.into(),
                    limit: 8,
                    ..Default::default()
                })
                .unwrap()
        };
        search("report >=1");
        let previous = search("report >=1 <=92");
        let mut cache = index.lock_search_cache();
        let version = cache.version.unwrap();
        let key = Key {
            parsed: super::super::parse("report >=1 <=90"),
            sort: Sort::Relevance,
            content: index.content_search_enabled(),
        };
        let window = cache.pages[0].window;
        let page = cache.select(version, &key, 0, 8, window.since).unwrap();
        // The owner holds IDs 96..89. Only the previous page has 88..85.
        assert_eq!(page.prefix, previous.hits[2..]);
        assert_eq!(page.missing, [84, 83]);
        assert_eq!(page.total, 90);

        // Moving the owner to the front must not hide the window check.
        cache.pages.swap(0, 1);
        cache.pages[0].window.since -= 1;
        let page = cache.select(version, &key, 0, 8, window.since).unwrap();
        assert_eq!(page.prefix, previous.hits[2..4]);
        assert_eq!(page.missing, [88, 87, 86, 85, 84, 83]);
    }

    #[test]
    fn only_complete_orderings_within_the_page_budget_survive() {
        let dir = tempfile::tempdir().unwrap();
        let index = ranked_index(dir.path());
        let mut req = SearchRequest {
            query: "report >=1".into(),
            limit: 8,
            ..Default::default()
        };
        assert_eq!(index.search(&req).unwrap().total, MAX_RANKED as i64);
        {
            let mut cache = index.lock_search_cache();
            let version = cache.version.unwrap();
            let page = &mut cache.pages[0];
            assert!(matches!(&page.ranked, Ranking::Complete(rows) if rows.len() == MAX_RANKED));
            page.window = OpenWindow {
                since: 100,
                until: 110,
            };
            let key = |query| Key {
                parsed: super::super::parse(query),
                sort: Sort::Relevance,
                content: index.content_search_enabled(),
            };
            let narrow = key("report >=1000 kind:document");
            let matched = cache.select(version, &narrow, 1, 8, 109).unwrap();
            assert_eq!(matched.prefix, cache.pages[0].response.hits[1..]);
            assert_eq!(matched.missing, [1016]);
            assert_eq!(matched.total, 25);
            assert_eq!(matched.window.until, 110);
            assert!(cache.select(version, &narrow, 0, 8, 110).is_none());
            assert!(cache.select(version, &narrow, 0, 8, 99).is_none());
            assert!(cache
                .select(version, &key("report ext:pdf"), 0, 8, 105)
                .is_none());
            cache.pages[0].window = OpenWindow::new(crate::index::now());
        }
        req.limit = 80;
        assert_eq!(index.search(&req).unwrap().hits.len(), 80);
        assert!(
            matches!(&index.lock_search_cache().pages[0].ranked, Ranking::Complete(rows) if rows.len() == MAX_RANKED)
        );
        req.limit = 200;
        assert_eq!(index.search(&req).unwrap().hits.len(), 200);
        let cache = index.lock_search_cache();
        assert_eq!(cache.pages[0].response.hits.len(), 200);
        assert!(matches!(cache.pages[0].ranked, Ranking::None));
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
