//! Only copy the preferences a window will consume. The main window still
//! bootstraps both preset lists from a complete snapshot.
use lumen_core::{config::UiLanguage, Config};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// The config and its revision share one lock. Reads can borrow the config,
/// but preference changes must update the revision before releasing it.
pub(crate) struct RunningConfig {
    config: Config,
    revision: u64,
}

impl std::ops::Deref for RunningConfig {
    type Target = Config;

    fn deref(&self) -> &Config {
        &self.config
    }
}

impl RunningConfig {
    pub(crate) fn new(config: Config) -> Self {
        Self {
            config,
            revision: 0,
        }
    }

    // Presets have their own change events. Keep a rollback copy of just
    // the edited list and leave the settings revision valid.
    pub(crate) fn save_presets<T: Clone>(
        &mut self,
        path: &Path,
        list: fn(&mut Config) -> &mut Vec<T>,
        edit: impl FnOnce(&mut Vec<T>),
    ) -> Result<Vec<T>, String> {
        let presets = list(&mut self.config);
        let previous = presets.clone();
        edit(presets);
        if let Err(error) = self.config.save(path) {
            *list(&mut self.config) = previous;
            return Err(error.to_string());
        }
        Ok(list(&mut self.config).clone())
    }

    /// Exchange only the requested fields while the caller holds the lock.
    /// On success the edit contains their old values for any later rollback.
    pub(crate) fn apply(
        &mut self,
        path: &Path,
        mut edit: SettingsEdit,
    ) -> Result<SettingsEdit, String> {
        edit.swap(&mut self.config);
        if let Err(error) = self.config.save(path) {
            edit.swap(&mut self.config);
            return Err(error.to_string());
        }
        self.revision += 1;
        Ok(edit)
    }

    pub(crate) fn settings(&self) -> Settings {
        Settings::from(&self.config)
    }

    pub(crate) fn save_paused(&mut self, path: &Path, paused: bool) -> Result<(), String> {
        self.config
            .save_background_paused(path, paused)
            .map_err(|error| error.to_string())?;
        self.revision += 1;
        Ok(())
    }

    // Only a settings reply can be reused. Boot needs both preset lists,
    // and the quick panel always receives its five independent fields.
    pub(crate) fn snapshot(
        &self,
        view: Option<SnapshotView>,
        known_settings: Option<u64>,
    ) -> (Option<SnapshotConfig>, Option<u64>) {
        let revision = matches!(view, Some(SnapshotView::Settings)).then_some(self.revision);
        if revision.is_some() && revision == known_settings {
            return (None, revision);
        }
        (Some(SnapshotConfig::new(self, view)), revision)
    }
}

#[derive(Default)]
pub(crate) struct SettingsEdit {
    pub roots: Option<Vec<PathBuf>>,
    pub scope_needs_review: Option<bool>,
    pub excluded_paths: Option<Vec<PathBuf>>,
    pub excluded_names: Option<Vec<String>>,
    pub hotkey: Option<String>,
    pub content_search: Option<bool>,
    pub include_external: Option<bool>,
    pub ocr: Option<bool>,
    pub quick_panel: Option<bool>,
    pub launch_at_login: Option<bool>,
    pub theme: Option<String>,
    pub language: Option<UiLanguage>,
    pub auto_update: Option<bool>,
    pub semantic: Option<bool>,
    pub include_icloud: Option<bool>,
    pub include_cloud_storage: Option<bool>,
    pub pause_on_battery: Option<bool>,
}

impl SettingsEdit {
    fn swap(&mut self, config: &mut Config) {
        fn exchange<T>(edit: &mut Option<T>, current: &mut T) {
            if let Some(value) = edit {
                std::mem::swap(value, current);
            }
        }
        exchange(&mut self.roots, &mut config.roots);
        exchange(&mut self.scope_needs_review, &mut config.scope_needs_review);
        exchange(&mut self.excluded_paths, &mut config.excluded_paths);
        exchange(&mut self.excluded_names, &mut config.excluded_names);
        exchange(&mut self.hotkey, &mut config.hotkey);
        exchange(&mut self.content_search, &mut config.content_search);
        exchange(&mut self.include_external, &mut config.include_external);
        exchange(&mut self.ocr, &mut config.ocr);
        exchange(&mut self.quick_panel, &mut config.quick_panel);
        exchange(&mut self.launch_at_login, &mut config.launch_at_login);
        exchange(&mut self.theme, &mut config.theme);
        exchange(&mut self.language, &mut config.language);
        exchange(&mut self.auto_update, &mut config.auto_update);
        exchange(&mut self.semantic, &mut config.semantic);
        exchange(&mut self.include_icloud, &mut config.include_icloud);
        exchange(
            &mut self.include_cloud_storage,
            &mut config.include_cloud_storage,
        );
        exchange(&mut self.pause_on_battery, &mut config.pause_on_battery);
    }
}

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
