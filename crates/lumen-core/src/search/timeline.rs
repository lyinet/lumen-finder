//! Temporary local-calendar filters. Persisted search syntax stays unchanged.
use super::{
    add_result_type, aggregate_from, build_where, request_filters, Index, Parsed, Result,
    ResultType, SearchRequest,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize)]
pub struct ModifiedRange {
    pub after: Option<i64>,
    pub before: Option<i64>,
}

impl ModifiedRange {
    // Bounds are epoch seconds [after, before). The ordinary search key and
    // ranking refinement already distinguish both bounds.
    pub(super) fn intersect(self, filters: &mut Parsed) {
        if let Some(after) = self.after {
            filters.after = Some(filters.after.map_or(after, |t| t.max(after)));
        }
        if let Some(before) = self.before {
            filters.before = Some(filters.before.map_or(before, |t| t.min(before)));
        }
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct DaySummary {
    pub first: i64,
    pub last: i64,
    pub count: i64,
    pub bytes: i64,
}

impl Index {
    /// Read every hit in one snapshot, without ranking or fetching file bodies.
    /// Send real instants so the webview can check its local day boundaries.
    pub fn search_timeline(
        &self,
        req: &SearchRequest,
        result_type: ResultType,
        parent: Option<&str>,
        paths: Option<&[String]>,
    ) -> Result<Vec<DaySummary>> {
        let mut filters = request_filters(req);
        filters.exact_parent = parent.map(str::to_owned);
        filters.exact_paths = paths.map(serde_json::to_string).transpose()?;
        let mut guard = self.conn();
        let tx = guard.transaction()?;
        let content = self.content_search_enabled() && !req.names_only;
        let mut criteria = build_where(&tx, &filters, &[], true, content)?;
        add_result_type(&mut criteria, Some(result_type));
        let sql = format!(
            "SELECT min(f.mtime), max(f.mtime), count(*), sum(f.size) {}
             GROUP BY coalesce(date(f.mtime,'unixepoch','localtime'), f.mtime)
             ORDER BY min(f.mtime) DESC",
            aggregate_from(&criteria)
        );
        let mut stmt = tx.prepare_cached(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(criteria.args.iter()), |r| {
            Ok(DaySummary {
                first: r.get(0)?,
                last: r.get(1)?,
                count: r.get(2)?,
                bytes: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
