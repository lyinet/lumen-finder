//! Only copy the preferences a window will consume. The main window still
//! bootstraps both preset lists from a complete snapshot.
use lumen_core::{
    config::{PreparedConfig, UiLanguage},
    Config, SavedSearch, UserCollection,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

/// The config and its revision share one lock. Reads can borrow the config,
/// but preference changes must update the revision before releasing it.
pub(crate) struct RunningConfig {
    config: Config,
    revision: u64,
    scope: OnceLock<Arc<Scope>>,
    saved: Option<PreparedConfig>,
}

impl std::ops::Deref for RunningConfig {
    type Target = Config;

    fn deref(&self) -> &Config {
        &self.config
    }
}

pub(crate) trait Preset: Clone + PartialEq {
    fn list(config: &mut Config) -> &mut Vec<Self>;
    fn id(&self) -> &str;
}

impl Preset for SavedSearch {
    fn list(config: &mut Config) -> &mut Vec<Self> {
        &mut config.saved_searches
    }

    fn id(&self) -> &str {
        &self.id
    }
}

impl Preset for UserCollection {
    fn list(config: &mut Config) -> &mut Vec<Self> {
        &mut config.user_collections
    }

    fn id(&self) -> &str {
        &self.id
    }
}

impl RunningConfig {
    pub(crate) fn new(config: Config) -> Self {
        Self {
            config,
            revision: 0,
            scope: OnceLock::new(),
            saved: None,
        }
    }

    // Only reuse bytes from a successful save of this exact config. A failed
    // write leaves the old bytes valid once the caller rolls its edit back.
    fn persist(&mut self, path: &Path, changed: bool) -> Result<(), String> {
        if !changed {
            if let Some(saved) = &self.saved {
                return saved.save(path).map_err(|error| error.to_string());
            }
        }
        let saved = self
            .config
            .prepare_save()
            .map_err(|error| error.to_string())?;
        saved.save(path).map_err(|error| error.to_string())?;
        self.saved = Some(saved);
        Ok(())
    }

    // Presets use their own change events. Leave the settings projection
    // and revision intact, even when the saved JSON changes.
    pub(crate) fn save_preset<T: Preset>(
        &mut self,
        path: &Path,
        preset: T,
    ) -> Result<Vec<T>, String> {
        let items = T::list(&mut self.config);
        let index = items
            .iter()
            .position(|old| old.id() == preset.id())
            .unwrap_or(items.len());
        let previous = if let Some(slot) = items.get_mut(index) {
            Some(std::mem::replace(slot, preset))
        } else {
            items.push(preset);
            None
        };
        let changed = previous.as_ref() != Some(&items[index]);
        if let Err(error) = self.persist(path, changed) {
            let items = T::list(&mut self.config);
            if let Some(old) = previous {
                items[index] = old;
            } else {
                items.pop();
            }
            return Err(error);
        }
        Ok(T::list(&mut self.config).clone())
    }

    pub(crate) fn delete_preset<T: Preset + Default>(
        &mut self,
        path: &Path,
        id: &str,
    ) -> Result<Vec<T>, String> {
        // Older files may contain duplicate IDs. Remove every match in one
        // pass and keep only those entries, with their original positions.
        let mut removed = Vec::new();
        let mut index = 0;
        T::list(&mut self.config).retain_mut(|item| {
            let keep = item.id() != id;
            if !keep {
                removed.push((index, std::mem::take(item)));
            }
            index += 1;
            keep
        });
        if let Err(error) = self.persist(path, !removed.is_empty()) {
            let items = T::list(&mut self.config);
            for (index, item) in removed {
                items.insert(index, item);
            }
            return Err(error);
        }
        Ok(T::list(&mut self.config).clone())
    }

    /// Exchange only the requested fields while the caller holds the lock.
    /// On success the edit contains their old values for any later rollback.
    pub(crate) fn apply(
        &mut self,
        path: &Path,
        mut edit: SettingsEdit,
    ) -> Result<SettingsEdit, String> {
        let changed = edit.swap(&mut self.config);
        if let Err(error) = self.persist(path, changed) {
            edit.swap(&mut self.config);
            return Err(error);
        }
        if changed
            && (edit.roots.is_some()
                || edit.excluded_paths.is_some()
                || edit.excluded_names.is_some())
        {
            self.scope.take();
        }
        self.revision += 1;
        Ok(edit)
    }

    pub(crate) fn settings(&self) -> Settings {
        let scope = self
            .scope
            .get_or_init(|| Arc::new(Scope::from(&self.config)));
        Settings::new(&self.config, Arc::clone(scope))
    }

    pub(crate) fn save_paused(&mut self, path: &Path, paused: bool) -> Result<(), String> {
        self.apply(
            path,
            SettingsEdit {
                background_paused: Some(paused),
                ..Default::default()
            },
        )?;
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
        let payload = match view {
            None => SnapshotConfig::Full(self.config.clone()),
            Some(SnapshotView::Quick) => SnapshotConfig::Quick(QuickSettings::from(&self.config)),
            Some(SnapshotView::Settings) => SnapshotConfig::Settings(self.settings()),
        };
        (Some(payload), revision)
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
    pub background_paused: Option<bool>,
}

impl SettingsEdit {
    fn swap(&mut self, config: &mut Config) -> bool {
        fn exchange<T: PartialEq>(edit: &mut Option<T>, current: &mut T) -> bool {
            if let Some(value) = edit {
                if value != current {
                    std::mem::swap(value, current);
                    return true;
                }
            }
            false
        }

        // Path equality can ignore repeated separators and "." components.
        // The persisted strings and the window's reply must agree exactly.
        fn paths(edit: &mut Option<Vec<PathBuf>>, current: &mut Vec<PathBuf>) -> bool {
            if let Some(value) = edit {
                if value
                    .iter()
                    .map(|p| p.as_os_str())
                    .ne(current.iter().map(|p| p.as_os_str()))
                {
                    std::mem::swap(value, current);
                    return true;
                }
            }
            false
        }

        let mut changed = paths(&mut self.roots, &mut config.roots);
        changed |= exchange(&mut self.scope_needs_review, &mut config.scope_needs_review);
        changed |= paths(&mut self.excluded_paths, &mut config.excluded_paths);
        changed |= exchange(&mut self.excluded_names, &mut config.excluded_names);
        changed |= exchange(&mut self.hotkey, &mut config.hotkey);
        changed |= exchange(&mut self.content_search, &mut config.content_search);
        changed |= exchange(&mut self.include_external, &mut config.include_external);
        changed |= exchange(&mut self.ocr, &mut config.ocr);
        changed |= exchange(&mut self.quick_panel, &mut config.quick_panel);
        changed |= exchange(&mut self.launch_at_login, &mut config.launch_at_login);
        changed |= exchange(&mut self.theme, &mut config.theme);
        changed |= exchange(&mut self.language, &mut config.language);
        changed |= exchange(&mut self.auto_update, &mut config.auto_update);
        changed |= exchange(&mut self.semantic, &mut config.semantic);
        changed |= exchange(&mut self.include_icloud, &mut config.include_icloud);
        changed |= exchange(
            &mut self.include_cloud_storage,
            &mut config.include_cloud_storage,
        );
        changed |= exchange(&mut self.pause_on_battery, &mut config.pause_on_battery);
        changed |= exchange(&mut self.background_paused, &mut config.background_paused);
        changed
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

// Share the large lists across unrelated edits. Replies already being
// serialized keep the original scope after the mutex has been released.
#[derive(Debug, Serialize)]
struct Scope {
    roots: Vec<PathBuf>,
    excluded_paths: Vec<PathBuf>,
    excluded_names: Vec<String>,
}

impl From<&Config> for Scope {
    fn from(c: &Config) -> Self {
        Self {
            roots: c.roots.clone(),
            excluded_paths: c.excluded_paths.clone(),
            excluded_names: c.excluded_names.clone(),
        }
    }
}

// After startup, presets.js owns both preset lists. Omit their keys entirely
// so a refresh cannot be mistaken for empty lists.
#[derive(Debug, Serialize)]
pub(crate) struct Settings {
    #[serde(flatten)]
    quick: QuickSettings,
    #[serde(flatten, serialize_with = "Scope::serialize")]
    scope: Arc<Scope>,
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

impl Settings {
    fn new(c: &Config, scope: Arc<Scope>) -> Self {
        Self {
            quick: QuickSettings::from(c),
            scope,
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
