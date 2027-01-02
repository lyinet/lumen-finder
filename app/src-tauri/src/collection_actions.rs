//! Resolve the stored rule against a fresh, complete index snapshot. The
//! 300 visible rows and clipboard selection never define the transfer.
use super::file_ops::transfer::{Batch, CollectionOrigin};
use super::{
    batch_rename, err, transfer_view, AppState, CollectionAction, Ordering, RepairUndo, Res,
    RunningConfig, SearchRequest, UserCollection,
};
use lumen_core::config::collection_history::MATCH_LIMIT;
use std::collections::HashSet;

pub(super) fn preview(
    state: &AppState,
    action: CollectionAction,
    expected: Option<UserCollection>,
    added: Option<Vec<(i64, String)>>,
    target_stamp: Option<String>,
) -> Res<serde_json::Value> {
    let mut transfers = state.transfers.lock().map_err(err)?;
    let cfg = state.config.lock().map_err(err)?;
    if state.rebuilding.load(Ordering::SeqCst)
        || cfg.scope_needs_review
        || action.builtin != expected.is_none()
        || cfg.collection_action(&action.id, expected.as_ref())? != Some(&action)
    {
        return Err("actionChanged".into());
    }
    let conflicts = cfg.rename_conflicts();
    drop(cfg);
    let files = if let Some(rule) = &expected {
        let req: SearchRequest = serde_json::from_value(serde_json::to_value(rule).map_err(err)?)
            .map_err(|_| "invalid_preset")?;
        if rule.semantic
            || (req.query.trim().is_empty() && req.kinds.is_empty() && req.group.is_none())
            || req
                .group
                .as_ref()
                .is_some_and(|g| !lumen_core::search::valid_condition_group(g))
        {
            return Err("invalid_preset".into());
        }
        let result = state.index.collection_search(&req).map_err(err)?;
        if result.total > MATCH_LIMIT as i64 || result.total != result.hits.len() as i64 {
            return Err("actionLimit".into());
        }
        result.hits
    } else {
        let files = state
            .index
            .collection(&action.id, MATCH_LIMIT + 1, 0)
            .map_err(err)?;
        if files.len() > MATCH_LIMIT {
            return Err("actionLimit".into());
        }
        files
    };

    let mut items: Vec<_> = files.into_iter().map(|f| (f.id, f.path)).collect();
    let automatic = added.is_some();
    if let Some(added) = added {
        // An automatic request can only narrow the current matches. Reject a
        // changed observation instead of silently running a different set.
        let count = added.len();
        let mut selected: HashSet<_> = added.into_iter().collect();
        items.retain(|item| selected.remove(item));
        if count == 0 || items.len() != count || !selected.is_empty() {
            return Err("actionChanged".into());
        }
    }
    let origin = CollectionOrigin {
        id: action.id,
        name: expected.as_ref().map(|rule| rule.name.clone()),
        policy: action.policy.clone(),
        rule: serde_json::to_string(&expected).map_err(err)?,
        automatic,
        target_stamp: target_stamp.unwrap_or_default(),
    };
    let batch = transfers.preview_scoped(
        items,
        action.target,
        &action.operation,
        &action.policy,
        |id, path| state.index.current_local_file(id, path).unwrap_or(false),
        conflicts,
        batch_rename::target_key,
        Some(origin),
    )?;
    Ok(transfer_view(batch))
}

// Undo stays available even after action removal or collection deletion.
pub(super) fn check_pending(cfg: &RunningConfig, batch: &Batch<RepairUndo>) -> Res<()> {
    let origin = batch.collection.as_ref().ok_or("actionChanged")?;
    let expected: Option<UserCollection> = serde_json::from_str(&origin.rule).map_err(err)?;
    let saved = cfg
        .collection_action(&origin.id, expected.as_ref())?
        .ok_or("actionChanged")?;
    if cfg.scope_needs_review
        || saved.operation != batch.operation
        || saved.policy != origin.policy
        || Some(saved.target.as_str()) != batch.target.to_str()
    {
        return Err("actionChanged".into());
    }
    Ok(())
}
