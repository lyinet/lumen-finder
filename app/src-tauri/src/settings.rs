//! Only copy the preferences a window will consume. The main window still
//! bootstraps both preset lists from a complete snapshot.
use lumen_core::{config::UiLanguage, Config};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum SnapshotView {
    Quick,
    Settings,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum SnapshotConfig {
    Full(Config),
    Quick(QuickSettings),
    Settings(Settings),
}

impl SnapshotConfig {
    pub(crate) fn new(config: &Config, view: Option<SnapshotView>) -> Self {
        match view {
            None => Self::Full(config.clone()),
            Some(SnapshotView::Quick) => Self::Quick(QuickSettings::from(config)),
            Some(SnapshotView::Settings) => Self::Settings(Settings::from(config)),
        }
    }
}

// Language and theme are needed at startup. The other three fields drive
// empty-state decisions, including the warning for a damaged scan scope.
#[derive(Debug, Serialize)]
pub(crate) struct QuickSettings {
    language: UiLanguage,
    theme: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    scope_needs_review: bool,
    content_search: bool,
    semantic: bool,
}

impl From<&Config> for QuickSettings {
    fn from(c: &Config) -> Self {
        Self {
            language: c.language,
            theme: c.theme.clone(),
            scope_needs_review: c.scope_needs_review,
            content_search: c.content_search,
            semantic: c.semantic,
        }
    }
}

// After startup, presets.js owns both lists and refreshes them by kind.
// Omit their keys entirely so a refresh cannot be mistaken for empty lists.
#[derive(Debug, Serialize)]
pub(crate) struct Settings {
    #[serde(flatten)]
    quick: QuickSettings,
    roots: Vec<PathBuf>,
    excluded_paths: Vec<PathBuf>,
    excluded_names: Vec<String>,
    min_size: u64,
    include_hidden: bool,
    ocr: bool,
    include_external: bool,
    hotkey: String,
    quick_panel: bool,
    launch_at_login: bool,
    auto_update: bool,
    include_icloud: bool,
    include_cloud_storage: bool,
    pause_on_battery: bool,
    background_paused: bool,
}

impl From<&Config> for Settings {
    fn from(c: &Config) -> Self {
        Self {
            quick: QuickSettings::from(c),
            roots: c.roots.clone(),
            excluded_paths: c.excluded_paths.clone(),
            excluded_names: c.excluded_names.clone(),
            min_size: c.min_size,
            include_hidden: c.include_hidden,
            ocr: c.ocr,
            include_external: c.include_external,
            hotkey: c.hotkey.clone(),
            quick_panel: c.quick_panel,
            launch_at_login: c.launch_at_login,
            auto_update: c.auto_update,
            include_icloud: c.include_icloud,
            include_cloud_storage: c.include_cloud_storage,
            pause_on_battery: c.pause_on_battery,
            background_paused: c.background_paused,
        }
    }
}

#[cfg(test)]
mod tests;
