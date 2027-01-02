use super::{RunningConfig, SettingsEdit, SettingsPatch};
use lumen_core::config::{IndexScope, ScopeImpact, ScopePreset};
use lumen_core::{Config, Index};
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Clone, Serialize)]
pub(crate) struct ScopePreview {
    pub ticket: u64,
    #[serde(flatten)]
    pub impact: ScopeImpact,
}

pub(super) struct ScopeReview {
    preview: ScopePreview,
    revision: u64,
    expected: IndexScope,
    preset: ScopePreset,
}

const CHANGED: &str = "scope_preset_changed";

impl RunningConfig {
    // A save copies the current values only. Removal requires the exact
    // displayed row and never changes the active index or starts a scan.
    pub(crate) fn edit_scope_preset(
        &mut self,
        path: &Path,
        preset: ScopePreset,
        remove: bool,
    ) -> Result<Vec<ScopePreset>, String> {
        let mut rows = self.scope_presets.clone();
        if remove {
            let index = rows.iter().position(|p| p == &preset).ok_or(CHANGED)?;
            rows.remove(index);
        } else {
            if !preset.valid() || self.scope_needs_review {
                return Err("invalid_scope_preset".into());
            }
            if preset.scope != IndexScope::from(&**self) {
                return Err(CHANGED.into());
            }
            if rows.iter().any(|p| p.name == preset.name) {
                return Err("duplicate_scope_name".into());
            }
            if rows.iter().any(|p| p.scope.equivalent(&preset.scope)) {
                return Err("duplicate_scope".into());
            }
            rows.push(preset);
        }
        let old = std::mem::replace(&mut Arc::make_mut(&mut self.config).scope_presets, rows);
        if let Err(error) = self.persist(path, true) {
            Arc::make_mut(&mut self.config).scope_presets = old;
            return Err(error);
        }
        self.scope_review = None;
        Ok(self.scope_presets.clone())
    }

    fn scope_target(&self, expected: &IndexScope, preset: &ScopePreset) -> Result<Config, String> {
        if self.scope_needs_review || !preset.valid() || !self.scope_presets.contains(preset)
            || &IndexScope::from(&**self) != expected || expected.equivalent(&preset.scope)
        {
            return Err(CHANGED.into());
        }
        let scope = &preset.scope;
        Ok(Config {
            roots: scope.roots.clone(),
            excluded_paths: scope.excluded_paths.clone(),
            excluded_names: scope.excluded_names.clone(),
            index_exclusions: scope.index_exclusions.clone(),
            include_icloud: self.include_icloud,
            include_cloud_storage: self.include_cloud_storage,
            include_external: self.include_external,
            include_hidden: self.include_hidden,
            ..Config::default()
        })
    }

    fn reviewed_scope(&self, ticket: u64) -> Result<&ScopeReview, String> {
        self.scope_review.as_ref()
            .filter(|r| r.preview.ticket == ticket && r.revision == self.revision)
            .ok_or_else(|| CHANGED.into())
    }
}

// Counting may take a full index read. Never hold the settings lock while
// doing that work, and check for edits on both sides of the read.
pub(crate) fn preview_scope_preset(
    config: &Mutex<RunningConfig>,
    index: &Index,
    expected: IndexScope,
    preset: ScopePreset,
) -> Result<ScopePreview, String> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let (target, revision) = {
        let current = config.lock().unwrap();
        (current.scope_target(&expected, &preset)?, current.revision)
    };
    let impact = index.scope_impact(&target).map_err(|e| e.to_string())?;
    let mut current = config.lock().unwrap();
    if revision != current.revision || !current.scope_presets.contains(&preset) {
        return Err(CHANGED.into());
    }
    let preview = ScopePreview { ticket: NEXT.fetch_add(1, Ordering::Relaxed), impact };
    current.scope_review = Some(ScopeReview { preview: preview.clone(), revision, expected, preset });
    Ok(preview)
}

pub(crate) fn apply_scope_preset(
    config: &Mutex<RunningConfig>,
    path: &Path,
    index: &Index,
    ticket: u64,
) -> Result<SettingsPatch, String> {
    let target = {
        let current = config.lock().unwrap();
        let review = current.reviewed_scope(ticket)?;
        current.scope_target(&review.expected, &review.preset)?
    };
    let impact = index.scope_impact(&target).map_err(|e| e.to_string())?;
    let mut current = config.lock().unwrap();
    if current.reviewed_scope(ticket)?.preview.impact != impact {
        current.scope_review = None;
        return Err(CHANGED.into());
    }
    let edit = SettingsEdit {
        roots: Some(target.roots),
        excluded_paths: Some(target.excluded_paths),
        excluded_names: Some(target.excluded_names),
        index_exclusions: Some(target.index_exclusions),
        ..Default::default()
    };
    let previous = current.apply(path, edit)?;
    current.scope_review = None;
    current.exclusion_review = None;
    Ok(current.patch(&previous))
}
