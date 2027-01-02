//! Folder totals are computed over the entire match set in one read
//! transaction. Reuse the ordinary query plan, including FTS deduplication.
use super::{
    add_result_type, aggregate_from, build_where, request_filters, Index, Result, ResultType,
    ModifiedRange, SearchRequest,
};
use serde::Serialize;

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct FolderSummary {
    pub parent: String,
    pub count: i64,
    pub bytes: i64,
    pub latest: i64,
}

impl Index {
    /// Ignore the caller's page and file sort. The panel can re-sort folder
    /// summaries without fetching file records, snippets or additional pages.
    pub fn search_folders(
        &self,
        req: &SearchRequest,
        result_type: ResultType,
    ) -> Result<Vec<FolderSummary>> {
        self.search_folders_scoped(req, result_type, None)
    }

    pub fn search_folders_scoped(
        &self,
        req: &SearchRequest,
        result_type: ResultType,
        paths: Option<&[String]>,
    ) -> Result<Vec<FolderSummary>> {
        self.search_folders_during(req, result_type, paths, None)
    }

    pub fn search_folders_during(
        &self,
        req: &SearchRequest,
        result_type: ResultType,
        paths: Option<&[String]>,
        modified: Option<ModifiedRange>,
    ) -> Result<Vec<FolderSummary>> {
        let mut filters = request_filters(req);
        if let Some(range) = modified {
            range.intersect(&mut filters);
        }
        filters.exact_paths = paths.map(serde_json::to_string).transpose()?;
        let mut guard = self.conn();
        let tx = guard.transaction()?;
        let content = self.content_search_enabled() && !req.names_only;
        let mut criteria = build_where(&tx, &filters, &[], true, content)?;
        add_result_type(&mut criteria, Some(result_type));
        let sql = format!(
            "SELECT f.parent, count(*), sum(f.size), max(f.mtime) {}
             GROUP BY f.parent ORDER BY f.parent",
            aggregate_from(&criteria)
        );
        let mut stmt = tx.prepare_cached(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(criteria.args.iter()), |r| {
            Ok(FolderSummary {
                parent: r.get(0)?,
                count: r.get(1)?,
                bytes: r.get(2)?,
                latest: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests;
