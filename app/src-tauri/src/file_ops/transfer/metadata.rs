//! Only the live, bounded batch owns the values needed to undo an edit.
//! Journal rows carry a path and an outcome, even for the in-session view.
use super::{Batch, Row, Transfers};
use crate::file_tags::{metadata, Error};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

impl<R> Transfers<R> {
    pub fn preview_metadata(&mut self, data: &Path, edit: metadata::Edit) -> Result<Value, Error> {
        self.pending_metadata = None;
        let rows = metadata::preview(data, edit)?;
        self.revision += 1;
        let ticket = self.revision;
        let review = json!({ "ticket": ticket, "rows": rows });
        if rows.iter().any(|row| row.changed) {
            self.pending_metadata = Some((ticket, rows));
        }
        Ok(review)
    }

    pub fn discard_metadata(&mut self, ticket: u64) {
        if matches!(self.pending_metadata, Some((id, _)) if id == ticket) {
            self.pending_metadata = None;
        }
    }

    pub fn commit_metadata(&mut self, data: &Path, ticket: u64) -> Result<&Batch<R>, Error> {
        if !matches!(self.pending_metadata, Some((id, _)) if id == ticket) {
            return Err(Error::Stale);
        }
        let (_, mut changes) = self.pending_metadata.take().unwrap();
        // Even skipped paths must match the reviewed state at commit time.
        metadata::apply(data, &changes, false)?;
        changes.retain(|row| row.changed);
        let rows = changes
            .iter()
            .map(|change| Row {
                from: change.path.clone().into(),
                to: PathBuf::new(),
                status: "done",
                undoable: true,
                id: 0,
                source: None,
                parent: None,
                destination: None,
                written: None,
            })
            .collect();
        let batch = self.record("metadata", PathBuf::new(), rows);
        batch.metadata = changes;
        Ok(batch)
    }

    pub fn undo_metadata(&mut self, data: &Path, revision: u64) -> Result<&Batch<R>, Error> {
        let batch = self
            .history
            .iter_mut()
            .find(|batch| batch.revision == revision && !batch.metadata.is_empty())
            .ok_or(Error::Stale)?;
        metadata::apply(data, &batch.metadata, true)?;
        batch.metadata = Vec::new();
        batch.undo_attempted = true;
        for row in &mut batch.rows {
            row.status = "restored";
            row.undoable = false;
        }
        Ok(batch)
    }
}
