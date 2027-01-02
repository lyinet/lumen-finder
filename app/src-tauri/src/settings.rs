//! The main window starts with a full snapshot. Later replies send only
//! the settings or preset list requested by the window.
mod workspace;
mod scope_presets;
pub(crate) use scope_presets::{apply_scope_preset, preview_scope_preset, ScopePreview};
pub(crate) use workspace::Workspace;
use lumen_core::{
    config::{
        normalize_favorite_groups, normalize_file_collections, valid_file_path, volume_offline,
        FavoriteGroup, FileCollection, PreparedConfig, UiLanguage, FAVORITES_LIMIT,
    },
    Config, RecentFile, SavedSearch, SearchHistory, UserCollection,
};
use serde::{Deserialize, Serialize, Serializer};
use lumen_core::config::collection_actions::CollectionAction;
use lumen_core::config::collection_history::{MatchChange, MatchSnapshot};
use lumen_core::config::IndexExclusion;
use std::borrow::Cow;
use std::marker::PhantomData;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

/// The config and its revision share one lock. Reads can borrow the config,
/// but preference changes must update the revision before releasing it.
pub(crate) struct RunningConfig {
    // Boot and preset replies serialize after unlocking. Share that version
    // until a write overlaps an outstanding reply.
    config: Arc<Config>,
    revision: u64,
    scope_revisions: ScopeRevisions,
    scope: OnceLock<Arc<Scope>>,
    saved: Option<PreparedConfig>,
    exclusion_review: Option<ExclusionReview>,
    scope_review: Option<scope_presets::ScopeReview>,
}

struct ExclusionReview {
    ticket: u64,
    count: u64,
    expected: Vec<IndexExclusion>,
    rules: Vec<IndexExclusion>,
}

#[derive(Serialize)]
pub(crate) struct ExclusionImpact {
    ticket: u64,
    count: u64,
}

#[derive(Deserialize)]
pub(crate) struct MatchObservation {
    revision: u64,
    paths: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct MatchHistory {
    revision: u64,
    latest: Option<MatchChange>,
}

#[derive(Serialize)]
pub(crate) struct FavoriteSnapshot {
    pub(crate) paths: Vec<String>,
    pub(crate) groups: Vec<FavoriteGroup>,
}

#[derive(Serialize)]
pub(crate) struct FileListMetadata {
    path: String,
    size: u64,
    mtime: Option<i64>,
}

// Never open file contents. A missing or unreadable path can still be
// classified by name and must not prevent other paths from being grouped.
pub(crate) fn file_list_metadata(paths: Vec<String>) -> Vec<FileListMetadata> {
    paths
        .into_iter()
        .filter_map(|path| {
            if volume_offline(Path::new(&path)) {
                return None;
            }
            let meta = std::fs::metadata(&path).ok()?;
            if !meta.is_file() {
                return None;
            }
            let mtime =
                meta.modified()
                    .ok()
                    .map(|time| match time.duration_since(std::time::UNIX_EPOCH) {
                        Ok(d) => d.as_secs() as i64,
                        Err(e) => -(e.duration().as_secs_f64().ceil() as i64),
                    });
            Some(FileListMetadata {
                path,
                size: meta.len(),
                mtime,
            })
        })
        .collect()
}

#[derive(Deserialize)]
pub(crate) struct FavoriteGroupEdit {
    pub(crate) expected: Vec<FavoriteGroup>,
    pub(crate) next: Vec<FavoriteGroup>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FavoritesImport {
    pub(crate) added: usize,
    skipped: usize,
    over_limit: usize,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PathState {
    Present,
    Missing,
    Offline,
    Unknown,
}

// Never treat an I/O error or an unmounted drive as evidence of removal.
fn path_state(path: &str) -> PathState {
    let path = Path::new(path);
    if volume_offline(path) {
        return PathState::Offline;
    }
    match path.try_exists() {
        Ok(true) => PathState::Present,
        Ok(false) => PathState::Missing,
        Err(_) => PathState::Unknown,
    }
}

// Only absolute folder values from a persisted rule reach the filesystem.
// A relative in: value is a substring. Never resolve it against the process cwd.
pub(crate) fn folder_states(folders: Vec<String>) -> std::collections::BTreeMap<String, PathState> {
    let mut states = std::collections::BTreeMap::new();
    for folder in folders {
        let path = Path::new(&folder);
        if !path.is_absolute() || states.contains_key(&folder) {
            continue;
        }
        let state = if !Config::valid_scope_path(path) || folder.starts_with("//") {
            PathState::Unknown
        } else if volume_offline(path) {
            PathState::Offline
        } else {
            match std::fs::metadata(path) {
                Ok(meta) if meta.is_dir() => PathState::Present,
                Ok(_) => PathState::Missing,
                Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => PathState::Missing,
                Err(_) => PathState::Unknown,
            }
        };
        states.insert(folder, state);
    }
    states
}

// Favorites still require a successful check for every pin.
pub(crate) fn check_favorite_paths(paths: &[String]) -> Result<Vec<PathState>, String> {
    paths
        .iter()
        .map(|file| match path_state(file) {
            PathState::Unknown => Err("favorites_check_failed".into()),
            state => Ok(state),
        })
        .collect()
}

pub(crate) fn recent_path_missing(path: &str) -> bool {
    path_state(path) == PathState::Missing
}

// Only probe the stored history. Drop the lock before touching any volume.
// Keep one result per entry in snapshot order, including unreadable paths.
pub(crate) fn check_recent_paths(
    config: &Mutex<RunningConfig>,
    expected: &[RecentFile],
) -> Result<Vec<PathState>, String> {
    if config.lock().unwrap().recent_files != expected {
        return Err("recent_files_changed".into());
    }
    Ok(expected.iter().map(|file| path_state(&file.path)).collect())
}

fn missing_recent_paths(
    config: &Mutex<RunningConfig>,
    expected: &[RecentFile],
) -> Result<Vec<String>, String> {
    Ok(expected
        .iter()
        .zip(check_recent_paths(config, expected)?)
        .filter(|(_, state)| *state == PathState::Missing)
        .map(|(file, _)| file.path.clone())
        .collect())
}

pub(crate) fn remove_missing_recent_files(
    config: &Mutex<RunningConfig>,
    config_path: &Path,
    expected: &[RecentFile],
    missing: &[String],
) -> Result<usize, String> {
    // A different set can have the same count. Require a new confirmation
    // if anything changed, including a reopen or pin move during the probe.
    if missing.is_empty() || missing_recent_paths(config, expected)? != missing {
        return Err("recent_files_changed".into());
    }
    let mut current = config.lock().unwrap();
    if current.recent_files != expected {
        return Err("recent_files_changed".into());
    }
    current.edit_recent_files(config_path, |files| {
        files.retain(|file| !missing.contains(&file.path));
    })?;
    Ok(expected.len() - current.recent_files.len())
}

// A single client revision suffices, even if it missed several different edits.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct ScopeRevisions {
    roots: u64,
    excluded_paths: u64,
    excluded_names: u64,
}

impl ScopeRevisions {
    fn latest(self) -> u64 {
        self.roots.max(self.excluded_paths).max(self.excluded_names)
    }
}

impl std::ops::Deref for RunningConfig {
    type Target = Config;

    fn deref(&self) -> &Config {
        &self.config
    }
}

pub(crate) trait Preset: Sized + PartialEq {
    fn list(config: &Config) -> &[Self];
    fn list_mut(config: &mut Config) -> &mut Vec<Self>;
    fn id(&self) -> &str;
}

impl Preset for SavedSearch {
    fn list(config: &Config) -> &[Self] {
        &config.saved_searches
    }

    fn list_mut(config: &mut Config) -> &mut Vec<Self> {
        &mut config.saved_searches
    }

    fn id(&self) -> &str {
        &self.id
    }
}

impl Preset for UserCollection {
    fn list(config: &Config) -> &[Self] {
        &config.user_collections
    }

    fn list_mut(config: &mut Config) -> &mut Vec<Self> {
        &mut config.user_collections
    }

    fn id(&self) -> &str {
        &self.id
    }
}

/// Keep the source alive, but send only the requested array to the window.
pub(crate) struct PresetList<T>(Option<Arc<Config>>, PhantomData<T>);

#[derive(Serialize)]
#[serde(tag = "status", content = "searches", rename_all = "lowercase")]
pub(crate) enum SavedSearchWrite {
    Saved(PresetList<SavedSearch>),
    Duplicate(PresetList<SavedSearch>),
    Stale(PresetList<SavedSearch>),
}

#[derive(Serialize)]
#[serde(tag = "status", content = "searches", rename_all = "lowercase")]
pub(crate) enum SavedSearchMove {
    Moved(PresetList<SavedSearch>),
    Stale(PresetList<SavedSearch>),
}

// Match SAVED_SEARCH_LIMIT in app/ui/presets.js. Never truncate old configs.
const SAVED_SEARCH_LIMIT: usize = 1000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedSearchImport {
    searches: PresetList<SavedSearch>,
    pub(crate) added: usize,
    invalid: usize,
    over_limit: usize,
}

#[derive(Serialize)]
pub(crate) struct SavedSearchDeletion {
    searches: PresetList<SavedSearch>,
    pub(crate) deleted: usize,
}

// Ignore IDs, pin ranks and usage even if a caller sends them directly via IPC.
#[derive(Deserialize)]
struct ImportedSearch {
    name: String,
    query: String,
    kinds: Vec<String>,
    sort: String,
    semantic: bool,
}

impl ImportedSearch {
    fn parse(value: serde_json::Value) -> Option<SavedSearch> {
        // Serde also accepts positional arrays for structs. The file format
        // only permits objects, with an optional boolean pin flag.
        if value
            .as_object()?
            .get("pinned")
            .is_some_and(|pin| !pin.is_boolean())
        {
            return None;
        }
        let fields: Self = serde_json::from_value(value).ok()?;
        fields.into_search()
    }

    fn into_search(self) -> Option<SavedSearch> {
        // Normal saves accept aliases and discard unknown kinds. An import
        // must not silently broaden a filter by dropping one of its kinds.
        if self.name.chars().count() > 120
            || self.query.chars().count() > 2000
            || self
                .kinds
                .iter()
                .any(|kind| lumen_core::Kind::parse(kind).is_none_or(|k| k.slug() != kind.as_str()))
        {
            return None;
        }
        let (_, name, query, kinds, sort) = crate::normalize_preset(
            String::new(),
            self.name,
            self.query,
            self.kinds,
            self.sort,
            self.semantic,
            false,
        )
        .ok()?;
        Some(SavedSearch {
            name,
            query,
            kinds,
            sort,
            semantic: self.semantic,
            ..SavedSearch::default()
        })
    }
}

// Match String.trim() in presetNameKey, including BOM but excluding NEXT LINE.
pub(crate) fn trim_preset_name(name: &str) -> &str {
    name.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
}

fn preset_name_key(name: &str) -> Cow<'_, str> {
    lumen_core::nfc(trim_preset_name(name))
}

fn fresh_saved_search_id(searches: &[SavedSearch]) -> String {
    let mut id = crate::next_preset_id("search");
    while searches.iter().any(|row| row.id == id) {
        id = crate::next_preset_id("search");
    }
    id
}

// Reserve space for the complete suffix, counting Unicode scalar values.
fn suffixed_search_name(name: &str, tail: &str) -> Result<String, String> {
    let limit = 120usize.saturating_sub(tail.chars().count());
    let base: String = trim_preset_name(name).chars().take(limit).collect();
    let base = trim_preset_name(&base);
    if base.is_empty() {
        return Err("invalid_preset".into());
    }
    Ok(format!("{base}{tail}"))
}

fn saved_search_copy_name(
    searches: &[SavedSearch],
    name: &str,
    suffix: &str,
) -> Result<String, String> {
    let names: std::collections::HashSet<_> = searches
        .iter()
        .map(|row| preset_name_key(&row.name))
        .collect();
    let suffix = trim_preset_name(suffix);
    if suffix.is_empty() {
        return Err("invalid_preset".into());
    }
    let mut number = 1;
    loop {
        let tail = if number == 1 {
            format!(" {suffix}")
        } else {
            format!(" {suffix} {number}")
        };
        let candidate = suffixed_search_name(name, &tail)?;
        if !names.contains(&preset_name_key(&candidate)) {
            return Ok(candidate);
        }
        number += 1;
    }
}

fn normalize_saved_search_pin_order(searches: &mut [SavedSearch]) {
    let mut pinned: Vec<(usize, Option<u32>)> = searches
        .iter()
        .enumerate()
        .filter(|(_, search)| search.pinned)
        .map(|(index, search)| (index, search.pin_order))
        .collect();
    pinned.sort_by_key(|&(index, order)| (order.unwrap_or(u32::MAX), index));
    for (order, (index, _)) in pinned.into_iter().enumerate() {
        searches[index].pin_order = Some(order as u32);
    }
    for search in searches.iter_mut().filter(|search| !search.pinned) {
        search.pin_order = None;
    }
}

impl<T: Preset + Serialize> Serialize for PresetList<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.0
            .as_deref()
            .map(T::list)
            .unwrap_or_default()
            .serialize(serializer)
    }
}

impl RunningConfig {
    pub(crate) fn new(mut config: Config) -> Self {
        normalize_saved_search_pin_order(&mut config.saved_searches);
        Self {
            config: Arc::new(config),
            revision: 0,
            scope_revisions: ScopeRevisions::default(),
            scope: OnceLock::new(),
            saved: None,
            exclusion_review: None,
            scope_review: None,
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

    pub(crate) fn presets<T: Preset>(&self) -> PresetList<T> {
        // An empty reply must not force a copy on the next write.
        let source = (!T::list(&self.config).is_empty()).then(|| Arc::clone(&self.config));
        PresetList(source, PhantomData)
    }

    pub(crate) fn save_saved_search(
        &mut self,
        path: &Path,
        mut search: SavedSearch,
    ) -> Result<SavedSearchWrite, String> {
        // The config lock covers both the latest name check and persistence.
        // A conflict returns that same snapshot without writing or notifying.
        let key = preset_name_key(&search.name);
        if self
            .saved_searches
            .iter()
            .any(|old| old.id != search.id && preset_name_key(&old.name) == key)
        {
            return Ok(SavedSearchWrite::Duplicate(self.presets()));
        }
        // Usage belongs to the stored rule, never to an edit dialog or import.
        let mut next = self.saved_searches.clone();
        if let Some(old) = next.iter_mut().find(|old| old.id == search.id) {
            search.pinned = old.pinned;
            search.pin_order = old.pin_order;
            search.last_used_at = old.last_used_at;
            search.use_count = old.use_count;
            *old = search;
        } else {
            if next.len() >= SAVED_SEARCH_LIMIT {
                return Err("saved_search_limit".into());
            }
            search.last_used_at = 0;
            search.use_count = 0;
            search.pin_order = search
                .pinned
                .then(|| next.iter().filter(|old| old.pinned).count() as u32);
            next.push(search);
        }
        normalize_saved_search_pin_order(&mut next);
        self.save_saved_searches(path, next)
            .map(SavedSearchWrite::Saved)
    }

    // The caller holds the config lock for this entire operation. Never
    // accept a replacement list or resolve collisions against a UI snapshot.
    pub(crate) fn import_saved_searches(
        &mut self,
        path: &Path,
        searches: Vec<serde_json::Value>,
    ) -> Result<SavedSearchImport, String> {
        let mut next = self.saved_searches.clone();
        let mut names = next
            .iter()
            .map(|row| preset_name_key(&row.name).into_owned())
            .collect::<std::collections::HashSet<_>>();
        let mut invalid = 0;
        let mut over_limit = 0;
        for value in searches {
            let Some(mut row) = ImportedSearch::parse(value) else {
                invalid += 1;
                continue;
            };
            if next.len() >= SAVED_SEARCH_LIMIT {
                over_limit += 1;
                continue;
            }
            let base = row.name.clone();
            let mut number = 2;
            while !names.insert(preset_name_key(&row.name).into_owned()) {
                row.name = suffixed_search_name(&base, &format!(" ({number})"))?;
                number += 1;
            }
            row.id = fresh_saved_search_id(&next);
            next.push(row);
        }
        let added = next.len() - self.saved_searches.len();
        let searches = if added == 0 {
            self.presets()
        } else {
            self.save_saved_searches(path, next)?
        };
        Ok(SavedSearchImport {
            searches,
            added,
            invalid,
            over_limit,
        })
    }

    // Check the rule and pin state under the config lock. Usage can advance
    // independently in another window without invalidating the displayed rule.
    pub(crate) fn saved_search_index(&self, expected: &SavedSearch) -> Option<usize> {
        let mut matches = self
            .saved_searches
            .iter()
            .enumerate()
            .filter(|(_, row)| row.id == expected.id);
        let (index, row) = matches.next()?;
        (!trim_preset_name(&expected.id).is_empty()
            && matches.next().is_none()
            && row.name == expected.name
            && row.query == expected.query
            && row.kinds == expected.kinds
            && row.sort == expected.sort
            && row.semantic == expected.semantic
            && row.pinned == expected.pinned
            && row.pin_order == expected.pin_order)
            .then_some(index)
    }

    // A repair changes only conditions. Never upsert a deleted rule or copy an
    // old usage counter over a newer launch in the other window.
    pub(crate) fn repair_saved_search(
        &mut self,
        path: &Path,
        expected: &SavedSearch,
        query: String,
        kinds: Vec<String>,
    ) -> Result<SavedSearchWrite, String> {
        let Some(index) = self.saved_search_index(expected) else {
            return Ok(SavedSearchWrite::Stale(self.presets()));
        };
        // Repair owns the conditions only. Validate them with the UI's
        // fallback order and keep the original legacy sort in storage.
        let (_, _, query, kinds, _) = crate::normalize_preset(
            expected.id.clone(), expected.name.clone(), query, kinds,
            "relevance".into(), expected.semantic, false,
        )?;
        let mut next = self.saved_searches.clone();
        next[index].query = query;
        next[index].kinds = kinds;
        self.save_saved_searches(path, next).map(SavedSearchWrite::Saved)
    }

    pub(crate) fn record_saved_search_use(
        &mut self,
        path: &Path,
        expected: &SavedSearch,
        now_ms: u64,
    ) -> Result<SavedSearchWrite, String> {
        let Some(index) = self.saved_search_index(expected) else {
            return Ok(SavedSearchWrite::Stale(self.presets()));
        };
        let mut next = self.saved_searches.clone();
        let row = &mut next[index];
        row.last_used_at = row.last_used_at.max(now_ms);
        row.use_count = row.use_count.saturating_add(1);
        self.save_saved_searches(path, next)
            .map(SavedSearchWrite::Saved)
    }

    pub(crate) fn duplicate_saved_search(
        &mut self,
        path: &Path,
        expected: &SavedSearch,
        suffix: &str,
    ) -> Result<SavedSearchWrite, String> {
        if self.saved_search_index(expected).is_none() {
            return Ok(SavedSearchWrite::Stale(self.presets()));
        }
        if self.saved_searches.len() >= SAVED_SEARCH_LIMIT {
            return Err("saved_search_limit".into());
        }
        let name = saved_search_copy_name(&self.saved_searches, &expected.name, suffix)?;
        let id = fresh_saved_search_id(&self.saved_searches);
        // Append to the current list without reordering any existing pins.
        let mut next = self.saved_searches.clone();
        next.push(SavedSearch {
            id,
            name,
            pinned: false,
            pin_order: None,
            last_used_at: 0,
            use_count: 0,
            ..expected.clone()
        });
        self.save_saved_searches(path, next)
            .map(SavedSearchWrite::Saved)
    }

    pub(crate) fn delete_saved_search(
        &mut self,
        path: &Path,
        id: &str,
        expected: Option<&SavedSearch>,
    ) -> Result<PresetList<SavedSearch>, String> {
        // An older window may send only an ID. It cannot confirm which
        // version was displayed, so treat that like a stale confirmation.
        if !expected.is_some_and(|row| row.id == id && self.saved_search_index(row).is_some()) {
            return Err("saved_search_changed".into());
        }
        let mut next = self
            .saved_searches
            .iter()
            .filter(|search| search.id != id)
            .cloned()
            .collect::<Vec<_>>();
        normalize_saved_search_pin_order(&mut next);
        self.save_saved_searches(path, next)
    }

    // Validate the entire confirmed selection under the config lock. Usage
    // is part of this snapshot because it can change filter membership.
    pub(crate) fn delete_saved_searches(
        &mut self,
        path: &Path,
        expected: &[SavedSearch],
    ) -> Result<SavedSearchDeletion, String> {
        let mut ids = std::collections::HashSet::new();
        if expected.is_empty()
            || expected.len() > self.saved_searches.len()
            || !expected.iter().all(|row| {
                ids.insert(&row.id)
                    && self
                        .saved_search_index(row)
                        .is_some_and(|index| &self.saved_searches[index] == row)
            })
        {
            return Ok(SavedSearchDeletion {
                searches: self.presets(),
                deleted: 0,
            });
        }
        let mut next = self
            .saved_searches
            .iter()
            .filter(|row| !ids.contains(&row.id))
            .cloned()
            .collect::<Vec<_>>();
        let deleted = self.saved_searches.len() - next.len();
        normalize_saved_search_pin_order(&mut next);
        Ok(SavedSearchDeletion {
            searches: self.save_saved_searches(path, next)?,
            deleted,
        })
    }

    pub(crate) fn set_saved_search_pinned(
        &mut self,
        path: &Path,
        expected: &SavedSearch,
        pinned: bool,
    ) -> Result<bool, String> {
        Ok(matches!(
            self.set_saved_search_pins(path, std::slice::from_ref(expected), pinned)?,
            SavedSearchWrite::Saved(_)
        ))
    }

    // The caller sends only the rows that need changing, in display order.
    // Validate against the same snapshot before compacting any pin ranks.
    pub(crate) fn set_saved_search_pins(
        &mut self,
        path: &Path,
        expected: &[SavedSearch],
        pinned: bool,
    ) -> Result<SavedSearchWrite, String> {
        if expected.is_empty() || expected.len() > self.saved_searches.len() {
            return Ok(SavedSearchWrite::Stale(self.presets()));
        }
        let mut searches = self.saved_searches.clone();
        let pin_count = searches.iter().filter(|row| row.pinned).count();
        for (offset, row) in expected.iter().enumerate() {
            let Some(index) = self.saved_search_index(row) else {
                return Ok(SavedSearchWrite::Stale(self.presets()));
            };
            // Also rejects a repeated target in the same request.
            if searches[index].pinned == pinned {
                return Ok(SavedSearchWrite::Stale(self.presets()));
            }
            searches[index].pinned = pinned;
            searches[index].pin_order = pinned.then_some((pin_count + offset) as u32);
        }
        normalize_saved_search_pin_order(&mut searches);
        self.save_saved_searches(path, searches)
            .map(SavedSearchWrite::Saved)
    }

    pub(crate) fn move_saved_search_pin(
        &mut self,
        path: &Path,
        expected: &SavedSearch,
        neighbor: &SavedSearch,
    ) -> Result<bool, String> {
        if expected.id == neighbor.id || !expected.pinned || !neighbor.pinned {
            return Ok(false);
        }
        let (Some(left), Some(right)) = (
            self.saved_search_index(expected),
            self.saved_search_index(neighbor),
        ) else {
            return Ok(false);
        };
        let mut pinned: Vec<usize> = self
            .saved_searches
            .iter()
            .enumerate()
            .filter(|(_, search)| search.pinned)
            .map(|(index, _)| index)
            .collect();
        pinned.sort_by_key(|&index| self.saved_searches[index].pin_order.unwrap_or(u32::MAX));
        let i = pinned.iter().position(|&index| index == left).unwrap();
        let j = pinned.iter().position(|&index| index == right).unwrap();
        if i.abs_diff(j) != 1 {
            return Ok(false);
        }
        let mut searches = self.saved_searches.clone();
        (searches[left].pin_order, searches[right].pin_order) =
            (searches[right].pin_order, searches[left].pin_order);
        normalize_saved_search_pin_order(&mut searches);
        self.save_saved_searches(path, searches)?;
        Ok(true)
    }

    pub(crate) fn save_user_collection(
        &mut self,
        path: &Path,
        mut collection: UserCollection,
        expected: Option<&[UserCollection]>,
        insert_at: Option<usize>,
    ) -> Result<PresetList<UserCollection>, String> {
        let rows = &self.user_collections;
        let matches = rows.iter().filter(|row| row.id == collection.id).count();
        if expected.is_some_and(|old| rows != old) || matches > 1 {
            return Err("user_collections_changed".into());
        }
        let name = preset_name_key(&collection.name);
        if name.is_empty() || name.chars().count() > 120 || name.contains(['\r', '\n', '\0']) {
            return Err("invalid_collection_name".into());
        }
        if rows
            .iter()
            .any(|row| row.id != collection.id && preset_name_key(&row.name) == name)
        {
            return Err("duplicate_collection".into());
        }
        collection.name = name.into_owned();
        let Some(index) = insert_at else {
            return self.save_preset(path, collection);
        };
        // Undo is one conditional insertion. Do not replace an id reused
        // since deletion, or rebuild the list through a series of saves.
        if expected.is_none() || matches != 0 || index > rows.len() {
            return Err("user_collections_changed".into());
        }
        let rows = &mut Arc::make_mut(&mut self.config).user_collections;
        rows.insert(index, collection);
        if let Err(error) = self.persist(path, true) {
            Arc::make_mut(&mut self.config)
                .user_collections
                .remove(index);
            return Err(error);
        }
        Ok(self.presets())
    }

    pub(crate) fn delete_user_collection(
        &mut self,
        path: &Path,
        id: &str,
        expected: Option<&[UserCollection]>,
    ) -> Result<PresetList<UserCollection>, String> {
        let rows = &self.user_collections;
        if expected
            .is_some_and(|old| rows != old || rows.iter().filter(|row| row.id == id).count() != 1)
        {
            return Err("user_collections_changed".into());
        }
        // Remove the baseline and rule in the same atomic config write.
        let history = &mut Arc::make_mut(&mut self.config).collection_history;
        let removed = history.iter().position(|s| s.matches(id, false))
            .map(|i| (i, history.remove(i)));
        let actions = &mut Arc::make_mut(&mut self.config).collection_actions;
        let removed_action = actions.iter().position(|a| a.matches(id, false))
            .map(|i| (i, actions.remove(i)));
        let result = self.delete_preset(path, id);
        if result.is_err() {
            if let Some((i, action)) = removed_action {
                Arc::make_mut(&mut self.config).collection_actions.insert(i, action);
            }
            if let Some((i, snapshot)) = removed {
                Arc::make_mut(&mut self.config).collection_history.insert(i, snapshot);
            }
        }
        result
    }

    pub(crate) fn collection_action(
        &self, id: &str, expected: Option<&UserCollection>,
    ) -> Result<Option<&CollectionAction>, String> {
        let builtin = expected.is_none();
        if let Some(rule) = expected {
            let mut matches = self.user_collections.iter().filter(|item| item.id == id);
            if matches.next() != Some(rule) || matches.next().is_some() {
                return Err("user_collections_changed".into());
            }
        } else if !matches!(id, "invoices" | "contracts" | "ids" | "screenshots" | "resumes") {
            return Err("user_collections_changed".into());
        }
        Ok(self.collection_actions.iter().find(|a| a.matches(id, builtin)))
    }

    pub(crate) fn save_collection_action(
        &mut self, path: &Path, id: &str, expected: Option<&UserCollection>,
        previous: Option<&CollectionAction>, next: Option<CollectionAction>,
    ) -> Result<(), String> {
        if self.collection_action(id, expected)? != previous {
            return Err("actionChanged".into());
        }
        if let Some(action) = &next {
            if !action.matches(id, expected.is_none()) || !action.valid() {
                return Err("invalidTransfer".into());
            }
            if !Path::new(&action.target).symlink_metadata().is_ok_and(|m| m.is_dir()) {
                return Err("invalidFolder".into());
            }
        }
        if previous == next.as_ref() { return Ok(()); }
        let actions = &mut Arc::make_mut(&mut self.config).collection_actions;
        let old = actions.clone();
        actions.retain(|a| !a.matches(id, expected.is_none()));
        actions.extend(next);
        if let Err(error) = self.persist(path, true) {
            Arc::make_mut(&mut self.config).collection_actions = old;
            return Err(error);
        }
        Ok(())
    }

    pub(crate) fn collection_history(
        &mut self,
        path: &Path,
        id: &str,
        expected: Option<&UserCollection>,
        observation: Option<MatchObservation>,
    ) -> Result<MatchHistory, String> {
        self.collection_action(id, expected)?;
        let builtin = expected.is_none();
        if let Some(update) = observation {
            if let Some(next) = MatchSnapshot::observe(
                &self.config.collection_history, id, builtin, update.revision, update.paths,
                crate::unix_now(),
            )? {
                let old = std::mem::replace(&mut Arc::make_mut(&mut self.config).collection_history, next);
                if let Err(error) = self.persist(path, true) {
                    Arc::make_mut(&mut self.config).collection_history = old;
                    return Err(error);
                }
            }
        }
        let row = self.config.collection_history.iter().find(|s| s.matches(id, builtin));
        Ok(MatchHistory {
            revision: row.map_or(0, |s| s.revision),
            latest: row.and_then(|s| s.latest.clone()),
        })
    }

    // Keep the raw upsert private so callers cannot bypass saved-search
    // uniqueness. Presets have their own events and leave settings intact.
    fn save_preset<T: Preset>(&mut self, path: &Path, preset: T) -> Result<PresetList<T>, String> {
        let items = T::list(&self.config);
        let index = items
            .iter()
            .position(|old| old.id() == preset.id())
            .unwrap_or(items.len());
        if items.get(index) == Some(&preset) {
            self.persist(path, false)?;
            return Ok(self.presets());
        }
        let items = T::list_mut(Arc::make_mut(&mut self.config));
        let previous = if let Some(slot) = items.get_mut(index) {
            Some(std::mem::replace(slot, preset))
        } else {
            items.push(preset);
            None
        };
        if let Err(error) = self.persist(path, true) {
            let items = T::list_mut(Arc::make_mut(&mut self.config));
            if let Some(old) = previous {
                items[index] = old;
            } else {
                items.pop();
            }
            return Err(error);
        }
        Ok(self.presets())
    }

    fn save_saved_searches(
        &mut self,
        path: &Path,
        searches: Vec<SavedSearch>,
    ) -> Result<PresetList<SavedSearch>, String> {
        let previous = self.saved_searches.clone();
        if searches == previous {
            self.persist(path, false)?;
            return Ok(self.presets());
        }
        Arc::make_mut(&mut self.config).saved_searches = searches;
        if let Err(error) = self.persist(path, true) {
            Arc::make_mut(&mut self.config).saved_searches = previous;
            return Err(error);
        }
        Ok(self.presets())
    }

    pub(crate) fn delete_preset<T: Preset + Default>(
        &mut self,
        path: &Path,
        id: &str,
    ) -> Result<PresetList<T>, String> {
        if !T::list(&self.config).iter().any(|item| item.id() == id) {
            self.persist(path, false)?;
            return Ok(self.presets());
        }
        // Older files may contain duplicate IDs. Keep all removed entries
        // with their original positions so a failed save can restore them.
        let mut removed = Vec::new();
        let mut index = 0;
        T::list_mut(Arc::make_mut(&mut self.config)).retain_mut(|item| {
            let keep = item.id() != id;
            if !keep {
                removed.push((index, std::mem::take(item)));
            }
            index += 1;
            keep
        });
        if let Err(error) = self.persist(path, true) {
            let items = T::list_mut(Arc::make_mut(&mut self.config));
            for (index, item) in removed {
                items.insert(index, item);
            }
            return Err(error);
        }
        Ok(self.presets())
    }

    // Updates merge with the latest order under the config lock. Only clear
    // the history the user saw, returning any newer list intact for review.
    pub(crate) fn quick_actions(
        &mut self,
        path: &Path,
        action: Option<String>,
        expected: Option<Vec<String>>,
    ) -> Result<Vec<String>, String> {
        let old = &self.config.quick_actions;
        let next = match (action, expected) {
            (None, None) => return Ok(old.clone()),
            (None, Some(seen)) if &seen == old => Vec::new(),
            (None, Some(_)) => return Ok(old.clone()),
            (Some(id), None) if lumen_core::config::QUICK_ACTIONS.contains(&id.as_str()) => {
                let mut next = old.clone();
                next.retain(|item| item != &id);
                next.insert(0, id);
                next.truncate(lumen_core::config::QUICK_ACTION_LIMIT);
                next
            }
            _ => return Err("invalid_quick_action".into()),
        };
        if &next == old {
            return Ok(next);
        }
        let old = std::mem::replace(&mut Arc::make_mut(&mut self.config).quick_actions, next);
        if let Err(error) = self.persist(path, true) {
            Arc::make_mut(&mut self.config).quick_actions = old;
            return Err(error);
        }
        Ok(self.config.quick_actions.clone())
    }

    pub(crate) fn search_history(&self) -> Vec<SearchHistory> {
        self.config.search_history.clone()
    }

    pub(crate) fn remember_search_history(
        &mut self,
        path: &Path,
        entry: SearchHistory,
    ) -> Result<Vec<SearchHistory>, String> {
        let mut next = self.search_history();
        // Reopening a rule promotes the stored entry, including its latest
        // name and pin, even if another window has just edited them.
        let row = match next.iter().position(|old| old.same_rule(&entry)) {
            Some(i) => next.remove(i),
            None => entry,
        };
        next.insert(0, row);
        SearchHistory::limit(&mut next);
        self.replace_search_history(path, next)
    }

    pub(crate) fn update_search_history(
        &mut self,
        path: &Path,
        expected: &SearchHistory,
        pinned: Option<bool>,
        name: Option<String>,
    ) -> Result<Vec<SearchHistory>, String> {
        let mut next = self.search_history();
        let index = next
            .iter()
            .position(|row| row == expected)
            .ok_or("search_history_changed")?;
        match (pinned, name) {
            (Some(pin), None) => next[index].pinned = pin,
            (None, Some(label)) => {
                next[index].name =
                    SearchHistory::clean_name(&label).ok_or("invalid_history_name")?;
            }
            _ => return Err("invalid_search_history".into()),
        }
        self.replace_search_history(path, next)
    }

    pub(crate) fn replace_search_history(
        &mut self,
        path: &Path,
        next: Vec<SearchHistory>,
    ) -> Result<Vec<SearchHistory>, String> {
        let old = self.config.search_history.clone();
        if old == next {
            self.persist(path, false)?;
            return Ok(old);
        }
        Arc::make_mut(&mut self.config).search_history = next;
        if let Err(error) = self.persist(path, true) {
            Arc::make_mut(&mut self.config).search_history = old;
            return Err(error);
        }
        Ok(self.config.search_history.clone())
    }

    // The path may have been removed in another window since the menu opened.
    // Return the committed list so a stale action cannot recreate that row.
    pub(crate) fn set_recent_file_pinned(
        &mut self,
        config_path: &Path,
        path: &str,
        pinned: bool,
    ) -> Result<Vec<RecentFile>, String> {
        self.edit_recent_files(config_path, |files| {
            if let Some(file) = files.iter_mut().find(|file| file.path == path) {
                file.pinned = pinned;
            }
        })?;
        Ok(self.recent_files.clone())
    }

    // Compare both persisted ranks under the same lock as the swap. Visible
    // neighbors can have hidden pins between them, so ranks need not be adjacent.
    pub(crate) fn move_recent_file_pin(
        &mut self,
        config_path: &Path,
        path: &str,
        neighbor: &str,
        expected_order: u32,
        expected_neighbor_order: u32,
    ) -> Result<bool, String> {
        let index = |path: &str, order| {
            self.recent_files
                .iter()
                .position(|f| f.pinned && f.path == path && f.pin_order == Some(order))
        };
        let (Some(i), Some(j)) = (
            index(path, expected_order),
            index(neighbor, expected_neighbor_order),
        ) else {
            return Ok(false);
        };
        if i == j {
            return Ok(false);
        }
        self.edit_recent_files(config_path, |files| {
            files[i].pin_order = Some(expected_neighbor_order);
            files[j].pin_order = Some(expected_order);
        })?;
        Ok(true)
    }

    // Match the entire sampled record so a concurrent reopen wins over a
    // stale filesystem check. Keep the ordinary history entry for retry.
    pub(crate) fn clear_missing_recent_pins(
        &mut self,
        config_path: &Path,
        missing: &[RecentFile],
    ) -> Result<Vec<RecentFile>, String> {
        self.edit_recent_files(config_path, |files| {
            for file in files {
                if missing.contains(file) {
                    file.pinned = false;
                }
            }
        })?;
        Ok(self.recent_files.clone())
    }

    pub(crate) fn replace_recent_files_if_unchanged(
        &mut self,
        path: &Path,
        expected: &[RecentFile],
        next: Vec<RecentFile>,
    ) -> Result<bool, String> {
        if self.recent_files != expected {
            return Err("recent_files_changed".into());
        }
        if next == expected {
            return Ok(false);
        }
        if !RecentFile::is_normalized(&next) {
            return Err("invalid_recent_files".into());
        }
        self.edit_recent_files(path, |files| *files = next)?;
        Ok(true)
    }

    // A stale record at the destination must not be merged into another
    // entry. Keep both records and let the user resolve the conflict.
    pub(crate) fn rename_conflicts(&self) -> impl Fn(&Path, &Path) -> bool {
        use std::collections::HashSet;
        let recent: HashSet<PathBuf> = self.recent_files.iter().map(|f| PathBuf::from(&f.path)).collect();
        let favorites: HashSet<PathBuf> = self.favorites.iter().map(PathBuf::from).collect();
        move |from, to| {
            (recent.contains(from) && recent.contains(to))
                || (favorites.contains(from) && favorites.contains(to))
        }
    }

    // The successful moves are alternating source and destination paths.
    // Replace in place, preserving recency, counts, pin ranks and membership.
    pub(crate) fn follow_renames(
        &mut self,
        path: &Path,
        changed: &[PathBuf],
    ) -> Result<(bool, bool), String> {
        let moves: std::collections::HashMap<_, _> = changed.chunks_exact(2)
            .map(|pair| (pair[0].as_path(), pair[1].as_path())).collect();
        let recent = self.recent_files.iter().any(|r| moves.contains_key(Path::new(&r.path)));
        let favorites = self.favorites.iter().any(|p| moves.contains_key(Path::new(p)));
        if !recent && !favorites {
            return Ok((false, false));
        }
        let follow = |p: &mut String| {
            if let Some(next) = moves.get(Path::new(p)) {
                *p = next.to_string_lossy().into_owned();
            }
        };
        let original = Arc::clone(&self.config);
        let cfg = Arc::make_mut(&mut self.config);
        for row in &mut cfg.recent_files {
            follow(&mut row.path);
        }
        for p in &mut cfg.favorites {
            follow(p);
        }
        for group in &mut cfg.favorite_groups {
            for p in &mut group.paths {
                follow(p);
            }
        }
        if let Err(error) = self.persist(path, true) {
            self.config = original;
            return Err(error);
        }
        Ok((recent, favorites))
    }

    // File opens, pin changes and removals share the config lock, but
    // do not change the settings projection or its revision.
    pub(crate) fn edit_recent_files(
        &mut self,
        path: &Path,
        edit: impl FnOnce(&mut Vec<RecentFile>),
    ) -> Result<(), String> {
        let previous = self.config.recent_files.clone();
        let files = &mut Arc::make_mut(&mut self.config).recent_files;
        edit(files);
        RecentFile::normalize_pin_order(files);
        if let Err(error) = self.persist(path, self.config.recent_files != previous) {
            Arc::make_mut(&mut self.config).recent_files = previous;
            return Err(error);
        }
        Ok(())
    }

    // Explicit membership makes a repeated request safe. Never evict a pin
    // to make room for another one, or bump the settings revision.
    pub(crate) fn set_favorite(
        &mut self,
        path: &Path,
        file: String,
        pinned: bool,
    ) -> Result<bool, String> {
        if !valid_file_path(&file) {
            return Err("invalid_favorite".into());
        }
        let mut next = self.config.favorites.clone();
        if pinned {
            if next.contains(&file) {
                return Ok(false);
            }
            if next.len() >= FAVORITES_LIMIT {
                return Err("favorites_full".into());
            }
            next.insert(0, file);
        } else {
            next.retain(|item| item != &file);
        }
        self.replace_favorites(path, next)
    }

    // Merge against the latest pins under the config lock. A failed write
    // rolls back the entire batch, just like a single star change.
    pub(crate) fn import_favorites(
        &mut self,
        path: &Path,
        files: Vec<String>,
        only_if_empty: bool,
    ) -> Result<FavoritesImport, String> {
        // Undo must never merge an old list into newer pins from another window.
        if only_if_empty && !self.config.favorites.is_empty() {
            return Err("favorites_changed".into());
        }
        let mut counts = FavoritesImport::default();
        let mut next = self.config.favorites.clone();
        let mut seen: std::collections::HashSet<_> =
            self.config.favorites.iter().map(String::as_str).collect();
        for file in &files {
            if !valid_file_path(file) || !seen.insert(file.as_str()) {
                counts.skipped += 1;
            } else if next.len() >= FAVORITES_LIMIT {
                counts.over_limit += 1;
            } else {
                next.push(file.clone());
                counts.added += 1;
            }
        }
        if only_if_empty && counts.added != files.len() {
            return Err("invalid_favorite".into());
        }
        self.replace_favorites(path, next)?;
        Ok(counts)
    }

    pub(crate) fn clear_favorites(&mut self, path: &Path) -> Result<Vec<String>, String> {
        // Capture the actual cleared order under the same lock as the write.
        let previous = self.config.favorites.clone();
        self.replace_favorites(path, Vec::new())?;
        Ok(previous)
    }

    // Cleanup and its undo both require the exact ordered snapshot. Keep
    // comparison and persistence under the same config lock.
    pub(crate) fn replace_favorites_if_unchanged(
        &mut self,
        path: &Path,
        expected: &[String],
        next: Vec<String>,
        group_edit: Option<FavoriteGroupEdit>,
    ) -> Result<bool, String> {
        if self.config.favorites != expected {
            return Err("favorites_changed".into());
        }
        let mut seen = std::collections::HashSet::new();
        if next.len() > FAVORITES_LIMIT
            || next.iter().any(|p| !valid_file_path(p) || !seen.insert(p))
        {
            return Err("invalid_favorite".into());
        }
        if let Some(edit) = group_edit {
            if self.config.favorite_groups != edit.expected {
                return Err("favorites_changed".into());
            }
            let mut groups = edit.next.clone();
            normalize_favorite_groups(&mut groups, &next);
            if groups != edit.next {
                return Err("invalid_favorite".into());
            }
            return self.persist_favorites(path, next, groups);
        }
        self.replace_favorites(path, next)
    }

    fn replace_favorites(&mut self, path: &Path, next: Vec<String>) -> Result<bool, String> {
        let mut groups = self.config.favorite_groups.clone();
        normalize_favorite_groups(&mut groups, &next);
        self.persist_favorites(path, next, groups)
    }

    pub(crate) fn replace_file_collections_if_unchanged(
        &mut self,
        path: &Path,
        expected: &[FileCollection],
        mut next: Vec<FileCollection>,
    ) -> Result<bool, String> {
        if self.config.file_collections != expected {
            return Err("file_collections_changed".into());
        }
        if next == expected {
            return Ok(false);
        }
        let len = next.len();
        normalize_file_collections(&mut next);
        if next.len() != len {
            return Err("invalid_file_collection".into());
        }
        let previous =
            std::mem::replace(&mut Arc::make_mut(&mut self.config).file_collections, next);
        if let Err(error) = self.persist(path, true) {
            Arc::make_mut(&mut self.config).file_collections = previous;
            return Err(error);
        }
        Ok(true)
    }

    fn persist_favorites(
        &mut self,
        path: &Path,
        next: Vec<String>,
        groups: Vec<FavoriteGroup>,
    ) -> Result<bool, String> {
        if self.config.favorites == next && self.config.favorite_groups == groups {
            return Ok(false);
        }
        let config = Arc::make_mut(&mut self.config);
        let previous = std::mem::replace(&mut config.favorites, next);
        let previous_groups = std::mem::replace(&mut config.favorite_groups, groups);
        if let Err(error) = self.persist(path, true) {
            let config = Arc::make_mut(&mut self.config);
            config.favorites = previous;
            config.favorite_groups = previous_groups;
            return Err(error);
        }
        Ok(true)
    }

    /// Exchange only the requested fields while the caller holds the lock.
    /// On success the edit contains their old values for any later rollback.
    pub(crate) fn apply(
        &mut self,
        path: &Path,
        mut edit: SettingsEdit,
    ) -> Result<SettingsEdit, String> {
        // Publish the list revisions only after the write succeeds.
        let next = self.revision + 1;
        let mut scope = self.scope_revisions;
        let changed = edit.swap(&mut self.config, &mut scope, next);
        if let Err(error) = self.persist(path, changed) {
            edit.swap(&mut self.config, &mut scope, next);
            return Err(error);
        }
        self.revision = next;
        if scope != self.scope_revisions {
            self.scope.take();
            self.scope_revisions = scope;
        }
        Ok(edit)
    }

    pub(crate) fn review_exclusions(
        &mut self,
        expected: Vec<IndexExclusion>,
        rules: Vec<IndexExclusion>,
        count: u64,
    ) -> Result<ExclusionImpact, String> {
        if self.index_exclusions != expected {
            return Err("exclusions_changed".into());
        }
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let ticket = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.exclusion_review = Some(ExclusionReview { ticket, count, expected, rules });
        Ok(ExclusionImpact { ticket, count })
    }

    pub(crate) fn reviewed_rules(&self, ticket: u64) -> Result<Vec<IndexExclusion>, String> {
        self.exclusion_review.as_ref().filter(|r| r.ticket == ticket)
            .map(|r| r.rules.clone()).ok_or_else(|| "exclusion_preview_changed".into())
    }

    pub(crate) fn confirm_exclusions(
        &mut self,
        path: &Path,
        ticket: u64,
        count: u64,
    ) -> Result<SettingsPatch, String> {
        let review = self.exclusion_review.as_ref()
            .filter(|r| r.ticket == ticket).ok_or("exclusion_preview_changed")?;
        if review.expected != self.index_exclusions {
            return Err("exclusions_changed".into());
        }
        if review.count != count {
            self.exclusion_review = None;
            return Err("exclusion_preview_changed".into());
        }
        let edit = SettingsEdit {
            index_exclusions: Some(review.rules.clone()),
            ..Default::default()
        };
        let previous = self.apply(path, edit)?;
        self.exclusion_review = None;
        Ok(self.patch(&previous))
    }

    pub(crate) fn settings(&self) -> Settings {
        let scope = self
            .scope
            .get_or_init(|| Arc::new(Scope::from(self.config.as_ref())));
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

    // Boot seeds the main window's revision but always includes both preset
    // lists. Only a later settings request may omit the configuration.
    pub(crate) fn snapshot(
        &self,
        view: Option<SnapshotView>,
        known_settings: Option<u64>,
    ) -> (Option<SnapshotConfig>, Option<u64>) {
        use SnapshotView::*;
        let revision = Some(self.revision);
        match view {
            Some(Since(r) | KnownSettings(r)) if r == self.revision => (None, revision),
            Some(Settings) if known_settings == revision => (None, revision),
            None => (
                Some(SnapshotConfig::Full(Arc::clone(&self.config))),
                revision,
            ),
            Some(Quick) => (
                Some(SnapshotConfig::Quick(QuickSettings::from(
                    self.config.as_ref(),
                ))),
                None,
            ),
            Some(Since(r) | ListsSince(r) | KnownSettings(r) | KnownScope(r))
                if (self.scope_revisions.latest()..=self.revision).contains(&r) =>
            {
                (
                    Some(SnapshotConfig::Preferences(Preferences::from(
                        self.config.as_ref(),
                    ))),
                    revision,
                )
            }
            // Older clients can only reattach all three lists together.
            Some(Since(r) | ListsSince(r)) if r < self.revision => (
                Some(SnapshotConfig::Delta(SettingsDelta {
                    config: Arc::clone(&self.config),
                    revisions: self.scope_revisions,
                    since: r,
                })),
                revision,
            ),
            _ => (Some(SnapshotConfig::Settings(self.settings())), revision),
        }
    }
}

#[derive(Default)]
pub(crate) struct SettingsEdit {
    pub roots: Option<Vec<PathBuf>>,
    pub scope_needs_review: Option<bool>,
    pub excluded_paths: Option<Vec<PathBuf>>,
    pub excluded_names: Option<Vec<String>>,
    pub index_exclusions: Option<Vec<IndexExclusion>>,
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
    fn swap(&mut self, config: &mut Arc<Config>, scope: &mut ScopeRevisions, next: u64) -> bool {
        // Path equality can ignore repeated separators and "." components.
        // The persisted strings and the window's reply must agree exactly.
        fn same_paths(a: &[PathBuf], b: &[PathBuf]) -> bool {
            a.iter()
                .map(|p| p.as_os_str())
                .eq(b.iter().map(|p| p.as_os_str()))
        }

        // Compare before asking for mutable access. A no-op save must not
        // copy an entire configuration still being sent to another window.
        let mut changed = false;
        macro_rules! exchange {
            ($field:ident) => {
                exchange!($field, PartialEq::eq)
            };
            ($field:ident, $same:path $(, $lists:ident)?) => {
                if let Some(value) = &mut self.$field {
                    if !$same(value, &config.$field) {
                        std::mem::swap(value, &mut Arc::make_mut(config).$field);
                        $($lists.$field = next;)?
                        changed = true;
                    }
                }
            };
        }
        exchange!(roots, same_paths, scope);
        exchange!(scope_needs_review);
        exchange!(excluded_paths, same_paths, scope);
        exchange!(excluded_names, PartialEq::eq, scope);
        exchange!(index_exclusions);
        exchange!(hotkey);
        exchange!(content_search);
        exchange!(include_external);
        exchange!(ocr);
        exchange!(quick_panel);
        exchange!(launch_at_login);
        exchange!(theme);
        exchange!(language);
        exchange!(auto_update);
        exchange!(semantic);
        exchange!(include_icloud);
        exchange!(include_cloud_storage);
        exchange!(pause_on_battery);
        exchange!(background_paused);
        changed
    }
}

// Both command replies and cached scopes must outlive the config lock.
// Keeping an Arc<Config> here would copy unrelated presets on the next edit.
#[derive(Debug, Serialize)]
#[serde(untagged)]
enum ListSnapshot<T> {
    // Keep the JSON array shape without a separate Vec allocation.
    Single([T; 1]),
    Items(Vec<T>),
    Packed(Box<PackedStrings>),
}

// Box the two buffers together so patches without lists stay small.
#[derive(Debug)]
struct PackedStrings {
    text: String,
    ends: Vec<usize>,
}

impl ListSnapshot<PathBuf> {
    fn paths(items: &[PathBuf]) -> Self {
        Self::copy(items, |bytes, ends| {
            let mut raw = Vec::with_capacity(bytes);
            for path in items {
                raw.extend_from_slice(path.as_os_str().as_encoded_bytes());
                ends.push(raw.len());
            }
            // Validate the buffer once. Two invalid paths can form a valid
            // character together, so every original split must also be valid.
            let text = String::from_utf8(raw).ok()?;
            ends.iter()
                .all(|&end| text.is_char_boundary(end))
                .then_some(text)
        })
    }
}

impl ListSnapshot<String> {
    fn names(items: &[String]) -> Self {
        Self::copy(items, |bytes, ends| {
            let mut text = String::with_capacity(bytes);
            for name in items {
                text.push_str(name);
                ends.push(text.len());
            }
            Some(text)
        })
    }
}

impl<T: Clone + AsRef<std::ffi::OsStr>> ListSnapshot<T> {
    fn copy(items: &[T], pack: impl FnOnce(usize, &mut Vec<usize>) -> Option<String>) -> Self {
        if let [item] = items {
            return Self::Single([item.clone()]);
        }
        // A direct copy of two entries costs no more allocations than packing.
        if items.len() <= 2 {
            return Self::Items(items.to_vec());
        }
        let bytes = items.iter().map(|s| s.as_ref().len()).sum();
        let mut ends = Vec::with_capacity(items.len());
        let Some(text) = pack(bytes, &mut ends) else {
            // Preserve the normal PathBuf serialization error for non-UTF-8.
            return Self::Items(items.to_vec());
        };
        Self::Packed(Box::new(PackedStrings { text, ends }))
    }
}

impl Serialize for PackedStrings {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut start = 0;
        serializer.collect_seq(self.ends.iter().map(|&end| {
            let item = &self.text[start..end];
            start = end;
            item
        }))
    }
}

/// A settings command only needs to return fields touched by that command.
/// Keeping this separate from `Settings` avoids serializing scope lists for a
/// language, theme or feature toggle edit.
#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) struct SettingsPatch {
    // The same lock covers apply and patch. Each successful apply advances
    // this once, including same-value writes and rollbacks.
    #[serde(rename = "settingsRevision")]
    settings_revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scope_needs_review: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    roots: Option<ListSnapshot<PathBuf>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    excluded_paths: Option<ListSnapshot<PathBuf>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    excluded_names: Option<ListSnapshot<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    index_exclusions: Option<Vec<IndexExclusion>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hotkey: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_search: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ocr: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_external: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quick_panel: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub launch_at_login: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<UiLanguage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_update: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub semantic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_icloud: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_cloud_storage: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pause_on_battery: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background_paused: Option<bool>,
}

impl RunningConfig {
    /// Read the current values for exactly the fields present in an applied
    /// edit. `previous` is the edit returned by `apply`, so its presence is
    /// independent of whether a value changed.
    pub(crate) fn patch(&self, previous: &SettingsEdit) -> SettingsPatch {
        macro_rules! value {
            ($field:ident) => {
                previous.$field.as_ref().map(|_| self.$field.clone())
            };
        }
        SettingsPatch {
            settings_revision: self.revision,
            scope_needs_review: value!(scope_needs_review),
            roots: previous
                .roots
                .as_ref()
                .map(|_| ListSnapshot::paths(&self.roots)),
            excluded_paths: previous
                .excluded_paths
                .as_ref()
                .map(|_| ListSnapshot::paths(&self.excluded_paths)),
            excluded_names: previous
                .excluded_names
                .as_ref()
                .map(|_| ListSnapshot::names(&self.excluded_names)),
            index_exclusions: previous.index_exclusions.as_ref().map(|_| self.index_exclusions.clone()),
            hotkey: value!(hotkey),
            content_search: value!(content_search),
            ocr: value!(ocr),
            include_external: value!(include_external),
            quick_panel: value!(quick_panel),
            launch_at_login: value!(launch_at_login),
            theme: value!(theme),
            language: value!(language),
            auto_update: value!(auto_update),
            semantic: value!(semantic),
            include_icloud: value!(include_icloud),
            include_cloud_storage: value!(include_cloud_storage),
            pause_on_battery: value!(pause_on_battery),
            background_paused: value!(background_paused),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SnapshotView {
    Quick,
    Settings,
    // These callers can reattach the three lists to a preferences reply.
    KnownSettings(u64),
    // After a missed edit, even an exact match must refresh preferences.
    KnownScope(u64),
    // These callers can reattach each missing list independently. ListsSince
    // makes no claim about preferences, even on an exact revision match.
    Since(u64),
    ListsSince(u64),
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum SnapshotConfig {
    Full(#[serde(serialize_with = "Config::serialize")] Arc<Config>),
    Quick(QuickSettings),
    Preferences(Preferences),
    Delta(SettingsDelta),
    Settings(Settings),
}

// Hold one immutable version while serializing outside the lock. A missed
// folder edit shouldn't build a cached copy of either exclusion list.
pub(crate) struct SettingsDelta {
    config: Arc<Config>,
    revisions: ScopeRevisions,
    since: u64,
}

impl Serialize for SettingsDelta {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        struct Delta<'a> {
            #[serde(flatten)]
            preferences: Preferences,
            #[serde(skip_serializing_if = "Option::is_none")]
            roots: Option<&'a [PathBuf]>,
            #[serde(skip_serializing_if = "Option::is_none")]
            excluded_paths: Option<&'a [PathBuf]>,
            #[serde(skip_serializing_if = "Option::is_none")]
            excluded_names: Option<&'a [String]>,
        }

        let c = self.config.as_ref();
        let r = self.revisions;
        Delta {
            preferences: Preferences::from(c),
            roots: (r.roots > self.since).then_some(&c.roots),
            excluded_paths: (r.excluded_paths > self.since).then_some(&c.excluded_paths),
            excluded_names: (r.excluded_names > self.since).then_some(&c.excluded_names),
        }
        .serialize(serializer)
    }
}

// Language and theme are needed at startup. The other three fields drive
// empty-state decisions, including the warning for a damaged scan scope.
#[derive(Debug, Serialize)]
pub(crate) struct QuickSettings {
    language: UiLanguage,
    theme: Cow<'static, str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    scope_needs_review: bool,
    content_search: bool,
    semantic: bool,
}

impl From<&Config> for QuickSettings {
    fn from(c: &Config) -> Self {
        Self {
            language: c.language,
            // Replies outlive the config lock. Share the built-in names and
            // preserve any unrecognized value without holding the config.
            theme: match c.theme.as_str() {
                "auto" => Cow::Borrowed("auto"),
                "dark" => Cow::Borrowed("dark"),
                "light" => Cow::Borrowed("light"),
                _ => Cow::Owned(c.theme.clone()),
            },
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
    roots: ListSnapshot<PathBuf>,
    excluded_paths: ListSnapshot<PathBuf>,
    excluded_names: ListSnapshot<String>,
}

impl From<&Config> for Scope {
    fn from(c: &Config) -> Self {
        Self {
            roots: ListSnapshot::paths(&c.roots),
            excluded_paths: ListSnapshot::paths(&c.excluded_paths),
            excluded_names: ListSnapshot::names(&c.excluded_names),
        }
    }
}

// After startup, presets.js owns both preset lists. Omit their keys entirely
// so a refresh cannot be mistaken for empty lists.
#[derive(Debug, Serialize)]
pub(crate) struct Settings {
    #[serde(flatten)]
    preferences: Preferences,
    #[serde(flatten, serialize_with = "Scope::serialize")]
    scope: Arc<Scope>,
}

impl Settings {
    fn new(c: &Config, scope: Arc<Scope>) -> Self {
        Self {
            preferences: Preferences::from(c),
            scope,
        }
    }
}

#[derive(Debug, Serialize)]
pub(crate) struct Preferences {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    index_exclusions: Vec<IndexExclusion>,
    #[serde(flatten)]
    quick: QuickSettings,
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

impl From<&Config> for Preferences {
    fn from(c: &Config) -> Self {
        Self {
            quick: QuickSettings::from(c),
            index_exclusions: c.index_exclusions.clone(),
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
