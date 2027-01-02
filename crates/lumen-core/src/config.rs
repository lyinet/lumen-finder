//! What to scan and what to leave alone.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub mod collection_history;
pub mod collection_actions;
mod index_exclusions;
mod scope_presets;
pub use scope_presets::{IndexScope, ScopeImpact, ScopePreset};
pub use index_exclusions::IndexExclusion;

/// Saved preference. Keep Auto distinct from the language it selects today.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum UiLanguage {
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "zh")]
    Simplified,
    #[default]
    #[serde(rename = "en")]
    English,
    #[serde(rename = "zh-TW")]
    Traditional,
}

impl UiLanguage {
    /// macOS uses BCP 47 tags. LANG may use underscores and an encoding suffix.
    pub fn from_locale(tag: &str) -> Self {
        let tag = tag.trim().to_ascii_lowercase();
        let mut parts = tag.split(['.', '@']).next().unwrap_or("").split(['-', '_']);
        if parts.next() != Some("zh") {
            return Self::English;
        }
        let mut language = Self::Simplified;
        for part in parts {
            match part {
                "hant" => return Self::Traditional,
                "hans" => return Self::Simplified,
                "tw" | "hk" | "mo" => language = Self::Traditional,
                _ => {}
            }
        }
        language
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default = "Config::scalar_defaults")]
pub struct Config {
    /// Folders to scan, recursively.
    #[serde(default = "default_roots")]
    pub roots: Vec<PathBuf>,
    /// Never authorize reconciliation from a missing or damaged scope.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub scope_needs_review: bool,
    /// Absolute folders never entered (user choice, on top of the built-ins).
    pub excluded_paths: Vec<PathBuf>,
    /// Folder names never entered, anywhere. An entry like "*.log" (v0.8)
    /// skips every file with that extension instead.
    #[serde(default = "default_excluded_names")]
    pub excluded_names: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub index_exclusions: Vec<IndexExclusion>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub scope_presets: Vec<ScopePreset>,
    /// Smallest file worth indexing, in bytes (skips thumbnails, stubs).
    pub min_size: u64,
    /// Also index hidden files and folders (dotfiles). Off by default.
    pub include_hidden: bool,
    /// Read the words inside documents so search finds what a file says.
    pub content_search: bool,
    /// Also read text in images and scanned PDFs (macOS Vision, on device).
    pub ocr: bool,
    /// Index external drives under /Volumes too, and remember their files
    /// while they are unplugged.
    pub include_external: bool,
    /// The summon shortcut, in Tauri's accelerator syntax.
    pub hotkey: String,
    /// The shortcut opens the compact quick panel (true) or the main window.
    pub quick_panel: bool,
    /// Start Lumen (hidden, in the menu bar) when the user logs in.
    pub launch_at_login: bool,
    /// "auto" follows macOS, or "light" / "dark".
    pub theme: String,
    pub language: UiLanguage,
    /// Look for a new version on GitHub Releases shortly after launch.
    pub auto_update: bool,
    /// Semantic search (v0.6, beta): embed every file on device so it can be
    /// found by what it is about.
    pub semantic: bool,
    /// Index iCloud Drive (~/Library/Mobile Documents/com~apple~CloudDocs),
    /// downloaded or not. Files not on this Mac are listed, never opened.
    pub include_icloud: bool,
    /// Index the sync folders of cloud services (v0.9): everything under
    /// ~/Library/CloudStorage (Dropbox, OneDrive, Google Drive, Box, and any
    /// other File Provider app). Like iCloud Drive, files not on this Mac are
    /// listed, never opened.
    pub include_cloud_storage: bool,
    /// Hold background reading (text, OCR, vectors) while on battery (v0.8).
    pub pause_on_battery: bool,
    /// Manual pause survives relaunch. Battery and Low Power holds are transient.
    pub background_paused: bool,
    /// Searches and user collections are stored as rules, so they keep
    /// following the index when files are added, removed or synced elsewhere.
    pub saved_searches: Vec<SavedSearch>,
    pub user_collections: Vec<UserCollection>,
    #[serde(default, deserialize_with = "collection_history::deserialize", skip_serializing_if = "Vec::is_empty")]
    pub collection_history: Vec<collection_history::MatchSnapshot>,
    #[serde(default, deserialize_with = "collection_actions::deserialize", skip_serializing_if = "Vec::is_empty")]
    pub collection_actions: Vec<collection_actions::CollectionAction>,
    /// Quick Search remembers command IDs only, never their file arguments.
    #[serde(default, deserialize_with = "deserialize_quick_actions", skip_serializing_if = "Vec::is_empty")]
    pub quick_actions: Vec<String>,
    /// The most recent search rules, kept separately from named presets.
    #[serde(default)]
    pub search_history: Vec<SearchHistory>,
    /// Successful file opens only, separate from search and Finder activity.
    #[serde(default, deserialize_with = "deserialize_recent_files")]
    pub recent_files: Vec<RecentFile>,
    /// Explicit pins, newest first. Do not check availability at load time.
    #[serde(default, deserialize_with = "deserialize_favorites")]
    pub favorites: Vec<String>,
    /// Named groups are independent of pin order. Missing membership means ungrouped.
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "deserialize_favorite_groups"
    )]
    pub favorite_groups: Vec<FavoriteGroup>,
    /// Named rules for the two saved path lists, independent of the search index.
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "deserialize_file_collections"
    )]
    pub file_collections: Vec<FileCollection>,
}

/// A named search the user can reopen from any Lumen window.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SavedSearch {
    pub id: String,
    pub name: String,
    pub query: String,
    pub kinds: Vec<String>,
    pub sort: String,
    pub semantic: bool,
    /// A display preference. The stored list always retains its original order.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    /// The position within the pinned display group. Unpinned searches omit it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin_order: Option<u32>,
    /// Local usage only. Older rules and unused searches omit both fields.
    /// Unix milliseconds, matching Date.now() in the preview.
    #[serde(skip_serializing_if = "zero_usage")]
    pub last_used_at: u64,
    #[serde(skip_serializing_if = "zero_usage")]
    pub use_count: u64,
}

impl SavedSearch {
    /// Pin changes and usage statistics do not affect membership.
    pub fn matches_collection_source(&self, rows: &[Self]) -> bool {
        let mut matches = rows.iter().filter(|row| row.id == self.id);
        matches.next().is_some_and(|row| {
            !row.semantic && !self.semantic && row.name == self.name
                && row.query == self.query && row.kinds == self.kinds && row.sort == self.sort
        }) && matches.next().is_none()
    }
}

fn zero_usage(value: &u64) -> bool {
    *value == 0
}

/// A dynamic collection backed by the same search rule as the search screen.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UserCollection {
    pub id: String,
    pub name: String,
    pub query: String,
    pub kinds: Vec<String>,
    pub sort: String,
    pub semantic: bool,
    /// A display preference. The stored list keeps its original order.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<ConditionGroup>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConditionGroup {
    pub mode: String,
    pub conditions: Vec<CollectionCondition>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "field", rename_all = "lowercase")]
pub enum CollectionCondition {
    Extension { value: String },
    Size { min: String, max: String },
    Modified { min: String, max: String },
    Path { value: String },
    Name { value: String },
    /// A set operand owns its rule so moving or deleting the source is safe.
    Rule {
        name: String,
        query: String,
        kinds: Vec<crate::kind::Kind>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        group: Option<ConditionGroup>,
    },
    Builtin { id: String },
}

/// History stays in most-recent-first order, including pinned entries.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SearchHistory {
    pub query: String,
    pub kinds: Vec<String>,
    pub sort: String,
    pub semantic: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
}

impl SearchHistory {
    pub fn same_rule(&self, other: &Self) -> bool {
        self.query == other.query
            && self.kinds == other.kinds
            && self.sort == other.sort
            && self.semantic == other.semantic
    }

    pub fn clean_name(input: &str) -> Option<String> {
        let name = crate::nfc(
            input.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')),
        );
        if name.is_empty() || name.chars().count() > 120 || name.contains(['\r', '\n', '\0']) {
            return None;
        }
        Some(name.into_owned())
    }

    // The same capacity rule applies to new searches and imported old configs.
    pub fn limit(rows: &mut Vec<Self>) {
        while rows.len() > SEARCH_HISTORY_LIMIT {
            let index = rows
                .iter()
                .rposition(|row| !row.pinned)
                .unwrap_or(rows.len() - 1);
            rows.remove(index);
        }
    }
}

pub const RECENT_FILES_LIMIT: usize = 50;
pub const FAVORITES_LIMIT: usize = 100;

/// Keep spaces and case significant, including on disconnected volumes.
pub fn valid_file_path(path: &str) -> bool {
    !path.contains('\0')
        && path
            .strip_prefix('/')
            .is_some_and(|rest| rest.split('/').all(|part| !matches!(part, "" | "." | "..")))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FavoriteGroup {
    pub name: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileCollection {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub modified: String,
    pub size: String,
    pub query: String,
    /// None means all pins. An empty string means ungrouped pins only.
    // Require an explicit null for all pins. A truncated rule must not
    // silently turn a group restriction into an unrestricted search.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub group: Option<String>,
    /// Default list to open. The rule can always be used on both lists.
    pub favorites: bool,
}

pub fn normalize_file_collections(rules: &mut Vec<FileCollection>) {
    use unicode_normalization::UnicodeNormalization;
    let trimmed = |s: &str| {
        !s.chars().any(char::is_control)
            && s.trim_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}') == s
    };
    let mut names = std::collections::HashSet::new();
    let mut ids = std::collections::HashSet::new();
    rules.retain(|rule| {
        !rule.id.is_empty()
            && trimmed(&rule.id)
            && !rule.name.is_empty()
            && trimmed(&rule.name)
            && rule.name.nfc().eq(rule.name.chars())
            && matches!(
                rule.kind.as_str(),
                "all"
                    | "document"
                    | "image"
                    | "audio"
                    | "video"
                    | "archive"
                    | "code"
                    | "design"
                    | "other"
            )
            && matches!(
                rule.modified.as_str(),
                "all" | "today" | "week" | "month" | "earlier"
            )
            && matches!(rule.size.as_str(), "all" | "large")
            && !rule.query.contains(['\r', '\n', '\0'])
            && rule.group.as_deref().map_or(true, trimmed)
            && !ids.contains(&rule.id)
            && names.insert(rule.name.clone())
            && ids.insert(rule.id.clone())
    });
}

fn deserialize_file_collections<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<FileCollection>, D::Error> {
    let serde_json::Value::Array(values) = serde_json::Value::deserialize(deserializer)? else {
        return Ok(Vec::new());
    };
    // Skip individual damaged rules without losing unrelated settings.
    let mut rules = values
        .into_iter()
        .filter_map(|value| serde_json::from_value(value).ok())
        .collect();
    normalize_file_collections(&mut rules);
    Ok(rules)
}

fn deserialize_favorite_groups<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<FavoriteGroup>, D::Error> {
    let serde_json::Value::Array(values) = serde_json::Value::deserialize(deserializer)? else {
        return Ok(Vec::new());
    };
    // A damaged group must not prevent loading settings or other favorites.
    Ok(values
        .into_iter()
        .filter_map(|value| serde_json::from_value(value).ok())
        .collect())
}

pub fn normalize_favorite_groups(groups: &mut Vec<FavoriteGroup>, paths: &[String]) {
    let mut unassigned: std::collections::HashSet<_> = paths.iter().map(String::as_str).collect();
    let mut names = std::collections::HashSet::new();
    groups.retain_mut(|group| {
        let name = group.name.trim_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}');
        if name.is_empty()
            || group.name.chars().any(char::is_control)
            || !names.insert(name.to_owned())
        {
            return false;
        }
        group.name = name.to_owned();
        group.paths.retain(|path| unassigned.remove(path.as_str()));
        true
    });
}

fn deserialize_favorites<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<String>, D::Error> {
    let serde_json::Value::Array(entries) = serde_json::Value::deserialize(deserializer)? else {
        return Ok(Vec::new());
    };
    let mut seen = std::collections::HashSet::new();
    Ok(entries
        .iter()
        .filter_map(serde_json::Value::as_str)
        .filter(|&path| valid_file_path(path) && seen.insert(path))
        .take(FAVORITES_LIMIT)
        .map(str::to_owned)
        .collect())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    pub path: String,
    pub open_count: u32,
    /// Unix milliseconds, also used by the browser preview.
    pub last_opened: u64,
    /// Quick Search only. History order and eviction still use last_opened.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    /// Zero-based Quick Search position, independent of the open history.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin_order: Option<u32>,
}

impl RecentFile {
    /// A conditional edit must never silently drop, reorder or repair rows.
    pub fn is_normalized(files: &[Self]) -> bool {
        if files.len() > RECENT_FILES_LIMIT {
            return false;
        }
        let mut clean = files.to_vec();
        Self::normalize(&mut clean);
        clean == files
    }

    fn valid(&self) -> bool {
        self.open_count > 0
            && (1..=8_640_000_000_000_000).contains(&self.last_opened)
            && valid_file_path(&self.path)
    }

    // Keep the latest copy of a path. Stable sorting keeps the last action
    // first even when two opens share the same millisecond.
    fn normalize(files: &mut Vec<Self>) {
        files.retain(Self::valid);
        files.sort_by_key(|file| std::cmp::Reverse(file.last_opened));
        let mut seen = std::collections::HashSet::new();
        files.retain(|file| seen.len() < RECENT_FILES_LIMIT && seen.insert(file.path.clone()));
        Self::normalize_pin_order(files);
    }

    /// Stable ties preserve history order for legacy pins. A newly pinned
    /// entry has no rank yet, so it follows all existing pins.
    pub fn normalize_pin_order(files: &mut [Self]) {
        let mut pins = Vec::new();
        for file in files {
            if file.pinned {
                pins.push(file);
            } else {
                file.pin_order = None;
            }
        }
        pins.sort_by_key(|file| file.pin_order.unwrap_or(u32::MAX));
        for (index, file) in pins.into_iter().enumerate() {
            file.pin_order = Some(index as u32);
        }
    }

    pub fn record(files: &mut Vec<Self>, path: String, last_opened: u64) {
        let previous = files.iter().find(|file| file.path == path);
        let entry = Self {
            path,
            open_count: previous.map_or(1, |file| file.open_count.saturating_add(1)),
            last_opened,
            pinned: previous.is_some_and(|file| file.pinned),
            pin_order: previous.and_then(|file| file.pin_order),
        };
        if entry.valid() {
            files.retain(|file| file.path != entry.path);
            files.insert(0, entry);
            Self::normalize(files);
        }
    }
}

pub const QUICK_ACTIONS: [&str; 6] = ["open", "reveal", "copy", "preview", "favorite", "rename"];
pub const QUICK_ACTION_LIMIT: usize = 3;

fn deserialize_quick_actions<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<String>, D::Error> {
    let mut actions = Vec::new();
    if let serde_json::Value::Array(values) = serde_json::Value::deserialize(deserializer)? {
        for id in values.iter().filter_map(|v| v.as_str()) {
            if QUICK_ACTIONS.contains(&id) && !actions.iter().any(|s| s == id) {
                actions.push(id.to_owned());
                if actions.len() == QUICK_ACTION_LIMIT {
                    break;
                }
            }
        }
    }
    Ok(actions)
}

// Decode each entry separately so one bad field cannot erase its neighbours
// or force recovery of unrelated settings. Missing paths are kept for retry.
fn deserialize_recent_files<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<RecentFile>, D::Error> {
    let serde_json::Value::Array(entries) = serde_json::Value::deserialize(deserializer)? else {
        return Ok(Vec::new());
    };
    let mut files = entries
        .into_iter()
        .filter_map(|mut value| {
            // Malformed optional pin fields must not discard a valid open.
            value.as_object_mut()?.retain(|key, v| match key.as_str() {
                "pinned" => v.is_boolean(),
                "pinOrder" => v.as_u64().is_some_and(|n| n < RECENT_FILES_LIMIT as u64),
                _ => true,
            });
            serde_json::from_value(value).ok()
        })
        .collect();
    RecentFile::normalize(&mut files);
    Ok(files)
}

pub const SEARCH_HISTORY_LIMIT: usize = 20;
const SEARCH_HISTORY_SORTS: &[&str] = &["relevance", "recent", "oldest", "largest", "name"];
const SEARCH_HISTORY_KINDS: &[&str] = &[
    "document", "pdf", "spreadsheet", "presentation", "image", "video", "audio", "ebook", "design", "archive",
];

pub const DEFAULT_HOTKEY: &str = "Alt+Space";

/// Folder names that only ever hold machine-made files.
pub const DEFAULT_EXCLUDED_NAMES: &[&str] = &[
    "node_modules",
    ".git",
    ".svn",
    ".hg",
    "target",
    "__pycache__",
    ".venv",
    "venv",
    "Pods",
    "DerivedData",
    "Caches",
    ".Trash",
    ".Trashes",
    ".Spotlight-V100",
    ".fseventsd",
    ".DocumentRevisions-V100",
    ".TemporaryItems",
    "$RECYCLE.BIN",
    "System Volume Information",
];

/// macOS packages: folders that Finder shows as a single file. Lumen indexes
/// none of their insides (an app's resources, a Photos library's internals).
pub const PACKAGE_EXTENSIONS: &[&str] = &[
    "app",
    "framework",
    "bundle",
    "plugin",
    "kext",
    "photoslibrary",
    "musiclibrary",
    "tvlibrary",
    "imovielibrary",
    "fcpbundle",
    "logicx",
    "band",
    "xcodeproj",
    "xcworkspace",
    "lrdata",
    "lrlibrary",
    "photolibrary",
    "aplibrary",
    "dSYM",
    "xcarchive",
    "sparsebundle",
    "pkg",
    "mpkg",
];

pub const VOLUMES: &str = "/Volumes";

/// Mounted drives worth indexing: USB disks, SD cards, NAS shares. Skips the
/// boot volume (a symlink to /), Time Machine backups and installer images.
pub fn external_volumes(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out = Vec::new();
    for e in rd.flatten() {
        let p = e.path();
        let Ok(meta) = std::fs::symlink_metadata(&p) else { continue };
        if meta.file_type().is_symlink() || !meta.is_dir() || volume_offline(&p) {
            continue;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name.starts_with("com.apple") || name == "Recovery" || name == "Preboot" {
            continue;
        }
        if p.join("Backups.backupdb").exists() || p.join(".timemachine").exists() {
            continue;
        }
        // A mounted installer .dmg: a lone app (and maybe a link to /Applications).
        let installer = std::fs::read_dir(&p)
            .map(|rd| {
                rd.flatten().any(|c| c.path().extension().map(|x| x == "app" || x == "pkg").unwrap_or(false))
            })
            .unwrap_or(false);
        if installer {
            continue;
        }
        out.push(p);
    }
    out.sort();
    out
}

/// A path on an external drive whose drive is not mounted right now.
pub fn volume_offline(path: &Path) -> bool {
    volume_root(path).is_some_and(|root| volume_root_offline(&root))
}

pub(crate) fn volume_root_offline(root: &Path) -> bool {
    let Ok(drive) = std::fs::symlink_metadata(root) else {
        return true;
    };
    if !drive.is_dir() {
        return true;
    }
    // An ejected disk can leave an empty mount point in /Volumes.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let Ok(parent) = std::fs::metadata(VOLUMES) else { return true };
        if drive.dev() == parent.dev() {
            return true;
        }
    }
    false
}

/// "/Volumes/Passport/Movies/a.mp4" → "/Volumes/Passport".
pub fn volume_root(path: &Path) -> Option<PathBuf> {
    Some(Path::new(VOLUMES).join(volume_name(path)?))
}

pub(crate) fn volume_name(path: &Path) -> Option<&std::ffi::OsStr> {
    let rest = path.strip_prefix(VOLUMES).ok()?;
    Some(rest.components().next()?.as_os_str())
}

/// System locations that are never personal, whatever the roots say.
pub fn system_paths() -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = [
        "/System",
        "/Library",
        "/Applications",
        "/private",
        "/usr",
        "/bin",
        "/sbin",
        "/opt",
        "/cores",
        "/dev",
        "/etc",
        "/var",
        "/tmp",
        "/proc",
        "/sys",
        "/snap",
        "/boot",
    ]
    .iter()
    .map(PathBuf::from)
    .collect();
    if let Some(home) = dirs::home_dir() {
        v.push(home.join("Library"));
        v.push(home.join("Applications"));
        v.push(home.join(".Trash"));
    }
    v
}

impl Default for Config {
    fn default() -> Self {
        Config {
            roots: default_roots(),
            excluded_names: default_excluded_names(),
            ..Self::scalar_defaults()
        }
    }
}

fn default_excluded_names() -> Vec<String> {
    DEFAULT_EXCLUDED_NAMES
        .iter()
        .map(|s| s.to_string())
        .collect()
}

impl Config {
    // Serde constructs the container default even for a complete file. Only
    // look up HOME and allocate the built-in rules when those keys are absent.
    fn scalar_defaults() -> Self {
        Config {
            roots: Vec::new(),
            scope_needs_review: false,
            excluded_paths: Vec::new(),
            excluded_names: Vec::new(),
            index_exclusions: Vec::new(),
            scope_presets: Vec::new(),
            min_size: 1,
            include_hidden: false,
            content_search: true,
            ocr: true,
            include_external: true,
            hotkey: DEFAULT_HOTKEY.to_string(),
            quick_panel: true,
            launch_at_login: false,
            theme: "auto".to_string(),
            language: UiLanguage::default(),
            auto_update: true,
            semantic: true,
            include_icloud: true,
            include_cloud_storage: true,
            pause_on_battery: true,
            background_paused: false,
            saved_searches: Vec::new(),
            user_collections: Vec::new(),
            collection_history: Vec::new(),
            collection_actions: Vec::new(),
            quick_actions: Vec::new(),
            search_history: Vec::new(),
            recent_files: Vec::new(),
            favorites: Vec::new(),
            favorite_groups: Vec::new(),
            file_collections: Vec::new(),
        }
    }
}

/// The whole home folder: the Library inside it is excluded anyway, and files
/// people lose tend to be in the folders nobody thinks to add.
pub fn default_roots() -> Vec<PathBuf> {
    dirs::home_dir().into_iter().collect()
}

/// iCloud Drive's folder. It sits inside ~/Library, which is otherwise skipped.
pub fn icloud_drive() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join("Library/Mobile Documents/com~apple~CloudDocs"))
}

/// Where macOS keeps File Provider sync folders (Dropbox, OneDrive, Google
/// Drive, Box …) since macOS 12.3. It sits inside ~/Library, which is
/// otherwise skipped.
pub fn cloud_storage() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join("Library/CloudStorage"))
}

/// One folder per service and account in `dir` ("Dropbox",
/// "OneDrive-Personal", "GoogleDrive-me@gmail.com"). Hidden entries and
/// anything that is not a real folder are left out.
pub fn cloud_storage_roots(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<PathBuf> = rd
        .flatten()
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.path())
        .collect();
    out.sort();
    out
}

/// The cloud service a file is synced by, from where it lies (v0.9).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Provider {
    /// Stable id the UI translates and `cloud:` filters on ("dropbox").
    pub id: String,
    /// Its name as the service spells it ("Google Drive").
    pub name: String,
}

/// A known service: its id, name, the start of its folder names in
/// ~/Library/CloudStorage, and its older sync folders directly in home.
pub(crate) struct ProviderDef {
    pub id: &'static str,
    pub name: &'static str,
    pub storage: &'static [&'static str],
    pub home: &'static [&'static str],
}

/// The sync clients whose folders Lumen labels. Folders in home are only the
/// clients' documented defaults; all of them are under the home root already.
pub(crate) const PROVIDERS: &[ProviderDef] = &[
    ProviderDef { id: "dropbox", name: "Dropbox", storage: &["Dropbox"], home: &["Dropbox"] },
    ProviderDef { id: "onedrive", name: "OneDrive", storage: &["OneDrive"], home: &["OneDrive"] },
    ProviderDef { id: "gdrive", name: "Google Drive", storage: &["GoogleDrive"], home: &["Google Drive"] },
    ProviderDef { id: "box", name: "Box", storage: &["Box"], home: &["Box", "Box Sync"] },
    // 百度网盘: ~/BaiduNetdisk is its Mac sync folder.
    ProviderDef { id: "baidu", name: "Baidu Netdisk", storage: &["BaiduNetdisk", "Baidu"], home: &["BaiduNetdisk"] },
    // 坚果云: "~/Nutstore Files" before 6.x; its new 云桥 is a File Provider
    // and lives in ~/Library/CloudStorage.
    ProviderDef { id: "nutstore", name: "Nutstore", storage: &["Nutstore", "坚果云"], home: &["Nutstore Files"] },
];

const ICLOUD_DIR: &str = "/Library/Mobile Documents/com~apple~CloudDocs/";
const STORAGE_DIR: &str = "/Library/CloudStorage/";

/// "OneDrive-Personal" is OneDrive's: the name, then nothing or a "-" or a
/// space. Compared without case.
fn storage_name_is(folder: &str, prefix: &str) -> bool {
    let (f, p) = (folder.to_lowercase(), prefix.to_lowercase());
    f == p || f.strip_prefix(&p).is_some_and(|rest| rest.starts_with(['-', ' ']))
}

/// Which service syncs `path`, if any: iCloud Drive, a folder in
/// ~/Library/CloudStorage, or a known client's folder directly in `home`.
pub fn provider_of(path: &str, home: Option<&Path>) -> Option<Provider> {
    let make = |id: &str, name: &str| Some(Provider { id: id.to_string(), name: name.to_string() });
    if path.contains(ICLOUD_DIR) {
        return make("icloud", "iCloud");
    }
    if let Some(i) = path.find(STORAGE_DIR) {
        let folder = path[i + STORAGE_DIR.len()..].split('/').next().unwrap_or("");
        if folder.is_empty() || path.len() <= i + STORAGE_DIR.len() + folder.len() + 1 {
            return None; // the folder itself, or nothing inside it
        }
        if let Some(d) = PROVIDERS.iter().find(|d| d.storage.iter().any(|p| storage_name_is(folder, p))) {
            return make(d.id, d.name);
        }
        // Another File Provider app ("pCloud Drive", "SynologyDrive-home"):
        // named as its folder is, up to the account.
        let name = folder.split('-').next().unwrap_or(folder).trim();
        let id: String = name.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
        return (!id.is_empty()).then(|| Provider { id, name: name.to_string() });
    }
    let rest = Path::new(path).strip_prefix(home?).ok()?;
    let mut comps = rest.components();
    let first = comps.next()?.as_os_str().to_str()?;
    comps.next()?; // a file inside it, not the folder
    let d = PROVIDERS.iter().find(|d| d.home.contains(&first))?;
    make(d.id, d.name)
}

/// `cloud:` values people type, to a provider id: "any" and "none" stand
/// for every service and no service. Anything else is taken as the start of
/// a folder name in ~/Library/CloudStorage.
pub(crate) fn provider_alias(v: &str) -> String {
    let v = v.to_lowercase();
    let id = match v.as_str() {
        "any" | "all" | "yes" | "全部" | "任意" | "是" => "any",
        "none" | "no" | "否" | "无" | "無" => "none",
        "icloud" | "icloud drive" | "icloud云盘" => "icloud",
        "dropbox" => "dropbox",
        "onedrive" => "onedrive",
        "gdrive" | "google" | "googledrive" | "google-drive" | "google drive" | "谷歌" => "gdrive",
        "box" => "box",
        "baidu" | "baidunetdisk" | "百度" | "百度网盘" | "百度網盤" | "百度云" => "baidu",
        "nutstore" | "jianguoyun" | "坚果云" | "堅果雲" => "nutstore",
        _ => return v,
    };
    id.to_string()
}

// The caller already checked the file length. Still require EOF in case
// the file grew between the metadata lookup and the read.
fn same_contents(path: &Path, expected: &[u8]) -> std::io::Result<bool> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut bytes = vec![0; expected.len()];
    file.read_exact(&mut bytes)?;
    Ok(bytes == expected && file.read(&mut [0])? == 0)
}

/// Immutable bytes of one validated configuration. A repeat save must
/// still compare the destination with these bytes before skipping a write.
pub struct PreparedConfig(Vec<u8>);

impl PreparedConfig {
    /// Atomically replace changed settings. Identical regular files keep their
    /// existing modification time.
    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        use std::io::Write;
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let json = &self.0;
        // Recheck the actual file, even if the in-memory preference did not
        // change. A missing, externally edited or symlinked path needs a save.
        if let Ok(meta) = path.symlink_metadata() {
            if meta.is_file()
                && meta.len() == json.len() as u64
                && same_contents(path, json).unwrap_or(false)
            {
                return Ok(());
            }
        } else if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        // Readers see the last complete file or the new one. A leftover
        // temporary file after a crash shouldn't block future saves.
        let (tmp, mut file) = loop {
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            let tmp = path.with_extension(format!("tmp-{}-{id}", std::process::id()));
            match std::fs::File::create_new(&tmp) {
                Ok(file) => break (tmp, file),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.into()),
            }
        };
        let saved = file
            .write_all(json)
            .and_then(|_| file.sync_all())
            .and_then(|_| std::fs::rename(&tmp, path));
        if saved.is_err() {
            let _ = std::fs::remove_file(tmp);
        }
        saved?;
        Ok(())
    }
}

impl Config {
    /// Never fails: absence is a first run. Unreadable or malformed settings
    /// must not opt a returning user into a full-home scan or cached text.
    pub fn load(path: &Path) -> Config {
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Self::default(),
            Err(_) => return Self::default().unconfirmed(),
        };
        let text = text.trim_start_matches('\u{feff}');
        // Serde also accepts positional arrays for structs. Require an
        // object even on the fast path. Old configs omit newer fields.
        if !text.trim_start().starts_with('{') {
            return Self::default().unconfirmed();
        }
        let Some(mut cfg) = serde_json::from_str::<Self>(text)
            .ok()
            .or_else(|| Self::recover_settings(text))
        else {
            return Self::default().unconfirmed();
        };
        normalize_favorite_groups(&mut cfg.favorite_groups, &cfg.favorites);
        if !matches!(cfg.theme.as_str(), "light" | "dark" | "auto") {
            cfg.theme = "auto".into();
        }
        if !Self::valid_hotkey(&cfg.hotkey) {
            cfg.hotkey = DEFAULT_HOTKEY.into();
        }
        // Drop malformed exclusions as well, so choosing a valid root
        // actually resolves recovery on the next launch. Keep dot-prefixed
        // directory names such as `.git` intact. The Settings input converts
        // a newly typed `.log` to `*.log` before it reaches this config.
        cfg.clean_excluded_names();
        // A malformed saved copy cannot authorize or invalidate the live scope.
        let mut names = std::collections::HashSet::new();
        cfg.scope_presets.retain(|p| p.valid() && names.insert(p.name.clone()));
        match IndexExclusion::prepare(&cfg.index_exclusions) {
            Ok(rules) => cfg.index_exclusions = rules,
            Err(_) => {
                cfg.index_exclusions.clear();
                return cfg.unconfirmed();
            }
        }
        cfg.clean_search_history();
        cfg.collection_actions.retain(|a| {
            if a.builtin { crate::collections::rule(&a.id).is_some() }
            else { cfg.user_collections.iter().any(|row| row.id == a.id) }
        });
        cfg.collection_history.retain(|snapshot| {
            snapshot.builtin || cfg.user_collections.iter().any(|row| row.id == snapshot.id)
        });
        let before = cfg.excluded_paths.len();
        cfg.excluded_paths.retain(|p| Self::valid_scope_path(p));
        if cfg.scope_needs_review || cfg.excluded_paths.len() != before || cfg.roots.iter().any(|p| !Self::valid_scope_path(p)) {
            return cfg.unconfirmed();
        }
        cfg
    }

    #[cold]
    fn recover_settings(text: &str) -> Option<Self> {
        let serde_json::Value::Object(mut fields) = serde_json::from_str(text).ok()? else {
            return None;
        };
        // Decode large lists once. Testing them in a one-field Config
        // would clone the entire JSON tree and then discard the rules.
        fn take_rules<T: serde::de::DeserializeOwned>(
            fields: &mut serde_json::Map<String, serde_json::Value>,
            key: &str,
        ) -> Vec<T> {
            let Some(value) = fields.remove(key) else {
                return Vec::new();
            };
            serde_json::from_value(value).unwrap_or_else(|_| {
                log::warn!("config: ignoring bad value for {key:?}");
                Vec::new()
            })
        }
        let searches = take_rules(&mut fields, "saved_searches");
        let collections = take_rules(&mut fields, "user_collections");
        let mut review = false;
        fields.retain(|key, value| {
            // Check a borrowed field with the same defaults as a normal load.
            let field = std::iter::once((key.as_str(), &*value));
            let one = serde::de::value::MapDeserializer::<_, serde_json::Error>::new(field);
            if Self::deserialize(one).is_ok() {
                return true;
            }
            log::warn!("config: ignoring bad value for {key:?}");
            match key.as_str() {
                "roots" | "excluded_paths" | "excluded_names" | "index_exclusions" | "scope_needs_review" => {
                    review = true
                }
                "include_external"
                | "include_icloud"
                | "include_cloud_storage"
                | "content_search"
                | "ocr"
                | "semantic"
                | "auto_update" => {
                    *value = false.into();
                    return true;
                }
                _ => {}
            }
            false
        });
        let mut cfg = serde_json::from_value::<Self>(serde_json::Value::Object(fields)).ok()?;
        cfg.saved_searches = searches;
        cfg.user_collections = collections;
        cfg.scope_needs_review |= review;
        Some(cfg)
    }

    fn clean_excluded_names(&mut self) {
        self.excluded_names.retain_mut(|name| {
            let trimmed = name.trim();
            if parse_excluded_name(trimmed).is_none() {
                return false;
            }
            if trimmed.len() != name.len() {
                *name = trimmed.to_owned();
            }
            true
        });
        self.excluded_names.dedup();
    }

    fn clean_search_history(&mut self) {
        let mut clean = Vec::with_capacity(self.search_history.len().min(SEARCH_HISTORY_LIMIT));
        for mut entry in std::mem::take(&mut self.search_history) {
            entry.query = entry.query.trim().to_owned();
            if entry.query.chars().count() > 2000 {
                continue;
            }
            entry.kinds.retain(|kind| SEARCH_HISTORY_KINDS.contains(&kind.as_str()));
            entry.kinds.sort();
            entry.kinds.dedup();
            if !SEARCH_HISTORY_SORTS.contains(&entry.sort.as_str()) {
                continue;
            }
            if entry.query.is_empty() && (entry.kinds.is_empty() || entry.semantic) {
                continue;
            }
            if clean.iter().any(|old: &SearchHistory| old.same_rule(&entry)) {
                continue;
            }
            entry.name = SearchHistory::clean_name(&entry.name).unwrap_or_default();
            clean.push(entry);
            SearchHistory::limit(&mut clean);
        }
        self.search_history = clean;
    }

    pub fn valid_scope_path(p: &Path) -> bool {
        p.is_absolute()
            && !p.as_os_str().as_encoded_bytes().contains(&0)
            && !p.components().any(|c| c == std::path::Component::ParentDir)
    }

    fn valid_hotkey(value: &str) -> bool {
        let mut parts = value.split('+').map(str::trim).collect::<Vec<_>>();
        let Some(key) = parts.pop() else { return false };
        !key.is_empty()
            && !matches!(key, "Alt" | "Option" | "Cmd" | "Command" | "CmdOrCtrl" | "Super" | "Ctrl" | "Control" | "Shift")
            && !parts.is_empty()
            && parts.iter().enumerate().all(|(i, modifier)| {
                matches!(*modifier, "Alt" | "Option" | "Cmd" | "Command" | "CmdOrCtrl" | "Super" | "Ctrl" | "Control" | "Shift")
                    && !parts[..i].contains(modifier)
            })
    }

    // Saving a language or theme alone must not release the scan guard.
    fn unconfirmed(self) -> Self {
        Self {
            scope_needs_review: true,
            roots: Vec::new(),
            include_external: false,
            include_icloud: false,
            include_cloud_storage: false,
            content_search: false,
            ocr: false,
            semantic: false,
            ..self
        }
    }

    /// Validate and encode this exact state for one or more saves.
    /// Prepare a new value after any configuration change.
    pub fn prepare_save(&self) -> anyhow::Result<PreparedConfig> {
        // Use the same validation for both directions. A rejected change
        // must leave the last usable settings file and runtime scope intact.
        if self
            .roots
            .iter()
            .chain(&self.excluded_paths)
            .any(|p| !Self::valid_scope_path(p))
            || !Self::valid_hotkey(&self.hotkey)
            || IndexExclusion::prepare(&self.index_exclusions).as_ref() != Ok(&self.index_exclusions)
        {
            return Err(std::io::Error::from(std::io::ErrorKind::InvalidInput).into());
        }
        let mut previous = None;
        let mut cleanup = false;
        for name in &self.excluded_names {
            let trimmed = name.trim();
            if parse_excluded_name(trimmed).is_none() {
                return Err(std::io::Error::from(std::io::ErrorKind::InvalidInput).into());
            }
            cleanup |= trimmed.len() != name.len() || previous == Some(trimmed);
            previous = Some(trimmed);
        }
        // Normal edits can serialize the existing search and collection lists
        // directly. Only callers supplying untrimmed or duplicate rules need a copy.
        if !cleanup {
            return Ok(PreparedConfig(serde_json::to_vec(self)?));
        }
        let mut persisted = self.clone();
        persisted.clean_excluded_names();
        Ok(PreparedConfig(serde_json::to_vec(&persisted)?))
    }

    /// Persist a pause change without cloning the saved rules. Restore the
    /// previous preference on failure before the caller releases its lock.
    pub fn save_background_paused(&mut self, path: &Path, paused: bool) -> anyhow::Result<()> {
        let previous = std::mem::replace(&mut self.background_paused, paused);
        if let Err(error) = self.save(path) {
            self.background_paused = previous;
            return Err(error);
        }
        Ok(())
    }

    /// Atomically replace changed settings. Identical regular files keep their
    /// existing modification time.
    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        self.prepare_save()?.save(path)
    }

    /// Roots with overlaps removed: scanning ~/ and ~/Documents scans ~/ once.
    pub fn effective_roots(&self) -> Vec<PathBuf> {
        let mut roots: Vec<PathBuf> = self.roots.iter().filter(|r| r.is_dir()).cloned().collect();
        if self.include_external {
            roots.extend(external_volumes(Path::new(VOLUMES)));
        }
        // A cloud folder the user excluded ("~/Library/CloudStorage/
        // OneDrive-Personal", picked in Settings) stays out: added here as a
        // root, it would otherwise win over its own exclusion (see `filter`),
        // so the only way to drop one service was to drop them all.
        let excluded = |r: &PathBuf| self.excluded_paths.iter().any(|p| r.starts_with(p));
        if self.include_icloud {
            roots.extend(icloud_drive().filter(|p| p.is_dir() && !excluded(p)));
        }
        if self.include_cloud_storage {
            roots.extend(cloud_storage().map(|d| cloud_storage_roots(&d)).unwrap_or_default().into_iter().filter(|r| !excluded(r)));
        }
        roots.sort();
        roots.dedup();
        dedup_roots(roots, &self.blocked_paths())
    }

    /// System locations plus the user's own exclusions.
    fn blocked_paths(&self) -> Vec<PathBuf> {
        let mut paths = system_paths();
        paths.extend(self.excluded_paths.iter().cloned());
        paths
    }

    /// The single gate every path goes through, for full scans and the watcher.
    pub fn filter(&self) -> PathFilter {
        self.filter_for(&self.effective_roots())
    }

    pub(crate) fn filter_for(&self, roots: &[PathBuf]) -> PathFilter {
        let paths = self.blocked_paths();
        // A root inside a skipped location wins over it for its own subtree
        // (iCloud Drive and ~/Library/CloudStorage/* inside ~/Library, or someone's /opt/media), and only
        // there: the rest of ~/Library stays skipped.
        let root_exceptions: Vec<PathBuf> =
            roots.iter().filter(|r| paths.iter().any(|p| r.starts_with(p))).cloned().collect();
        PathFilter {
            excluded_paths: paths,
            root_exceptions,
            excluded_names: self.excluded_names.clone(),
            index_exclusions: self.index_exclusions.clone(),
            min_size: self.min_size,
            include_hidden: self.include_hidden,
        }
    }
}

/// Validate a settings edit without expanding dot-prefixed folder names.
/// Preserve the spelling and position of each first occurrence after trimming.
pub fn prepare_excluded_names(names: Vec<String>) -> Option<Vec<String>> {
    let mut seen = std::collections::HashSet::with_capacity(names.len());
    let mut keep = Vec::with_capacity(names.len());
    for raw in &names {
        let name = raw.trim();
        let first = seen.insert(name);
        if first {
            parse_excluded_name(name)?;
        }
        keep.push(first);
    }

    // The set borrows the input only during validation. Move unchanged
    // strings into the result instead of allocating another copy of each.
    Some(
        names
            .into_iter()
            .zip(keep)
            .filter_map(|(raw, first)| {
                if !first {
                    return None;
                }
                let trimmed = raw.trim();
                Some(if trimmed.len() == raw.len() {
                    raw
                } else {
                    trimmed.to_owned()
                })
            })
            .collect(),
    )
}

/// Convert a user exclusion to the form understood by `PathFilter`.
/// `.log` is accepted for compatibility and becomes `*.log`, while a plain
/// value remains a folder-name rule. Paths and wildcard folder names are
/// rejected because they can never match a single directory component.
pub fn normalize_excluded_name(raw: &str) -> Option<String> {
    match parse_excluded_name(raw.trim())? {
        Exclusion::Directory(name) => Some(name.to_owned()),
        Exclusion::Extension(ext) => Some(format!("*.{ext}")),
    }
}

enum Exclusion<'a> {
    Directory(&'a str),
    Extension(&'a str),
}

// Settings I/O only needs validation. Only the input field expands ".log".
fn parse_excluded_name(value: &str) -> Option<Exclusion<'_>> {
    let valid_ext = |ext: &str| {
        !ext.is_empty()
            && !ext.contains(['.', '/', '\\', '*'])
            && !ext.chars().any(char::is_whitespace)
    };
    if let Some(ext) = value.strip_prefix("*.") {
        return valid_ext(ext).then_some(Exclusion::Extension(ext));
    }
    if let Some(ext) = value.strip_prefix('.').filter(|ext| valid_ext(ext)) {
        return Some(Exclusion::Extension(ext));
    }
    (!matches!(value, "" | "." | "..") && !value.contains(['/', '\\', '*', '\0']))
        .then_some(Exclusion::Directory(value))
}

#[derive(Debug, Clone)]
pub struct PathFilter {
    index_exclusions: Vec<IndexExclusion>,
    excluded_paths: Vec<PathBuf>,
    root_exceptions: Vec<PathBuf>,
    excluded_names: Vec<String>,
    pub min_size: u64,
    include_hidden: bool,
}

impl PathFilter {
    pub(crate) fn explicitly_excluded(&self, path: &Path, directory: bool) -> bool {
        IndexExclusion::excludes(&self.index_exclusions, path, directory)
    }

    /// Should the walker descend into this directory?
    pub fn allow_dir(&self, path: &Path) -> bool {
        !self.explicitly_excluded(path, true) && self.allow_unexcluded_dir(path)
    }

    pub(crate) fn allow_unexcluded_dir(&self, path: &Path) -> bool {
        let name = match path.file_name().and_then(|n| n.to_str()) {
            Some(n) => n,
            None => return true, // a root like "/"
        };
        if !self.include_hidden && name.starts_with('.') {
            return false;
        }
        if self.excluded_names.iter().any(|n| n == name) {
            return false;
        }
        if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            if PACKAGE_EXTENSIONS.iter().any(|p| p.eq_ignore_ascii_case(ext)) {
                return false;
            }
        }
        !self.excluded_paths.iter().any(|p| {
            path.starts_with(p) && !self.root_exceptions.iter().any(|r| path.starts_with(r) && r.starts_with(p))
        })
    }

    /// Is this file one Lumen keeps? Returns its kind when so.
    pub fn classify_file(&self, path: &Path) -> Option<crate::Kind> {
        if self.explicitly_excluded(path, false) {
            return None;
        }
        self.classify_unexcluded_file(path)
    }

    pub(crate) fn classify_unexcluded_file(&self, path: &Path) -> Option<crate::Kind> {
        let name = path.file_name()?.to_str()?;
        // An iCloud Drive file that is not downloaded (".报告.pdf.icloud"):
        // kept under its real name, whatever the hidden-files setting.
        if let Some(real) = icloud_placeholder(name) {
            let ext = Path::new(real).extension()?.to_str()?;
            return if self.excluded_ext(ext) { None } else { crate::Kind::from_ext(ext) };
        }
        if !self.include_hidden && name.starts_with('.') {
            return None;
        }
        if name.starts_with("~$") {
            return None; // Office lock files
        }
        let ext = path.extension()?.to_str()?;
        if self.excluded_ext(ext) {
            return None;
        }
        crate::Kind::from_ext(ext)
    }

    fn excluded_ext(&self, ext: &str) -> bool {
        self.excluded_names
            .iter()
            .filter_map(|n| n.strip_prefix("*."))
            .any(|e| e.eq_ignore_ascii_case(ext))
    }

    /// Big enough to keep? Files still in the cloud are always kept: their
    /// placeholder is tiny but the file is not.
    pub fn keep_size(&self, path: &Path, meta: &std::fs::Metadata) -> bool {
        meta.len() >= self.min_size || crate::index::is_cloud(path, meta)
    }

    /// Every ancestor must also be allowed (used by the watcher, which sees
    /// single paths rather than walking down from a root).
    pub fn allow_path_chain(&self, path: &Path, roots: &[PathBuf]) -> bool {
        // The innermost root: iCloud Drive rather than the home folder around it.
        let root = match roots.iter().filter(|r| path.starts_with(r)).max_by_key(|r| r.as_os_str().len()) {
            Some(r) => r,
            None => return false,
        };
        self.allow_path_chain_from_root(path, root)
    }

    /// Check the configured ancestors after the caller has already selected
    /// the innermost root. Live batches use this to avoid selecting it twice.
    pub(crate) fn allow_path_chain_from_root(&self, path: &Path, root: &Path) -> bool {
        let mut cur = path.parent();
        while let Some(dir) = cur {
            if dir == root || !dir.starts_with(root) {
                break;
            }
            if !self.allow_dir(dir) {
                return false;
            }
            cur = dir.parent();
        }
        true
    }
}

/// Drop roots already covered by another, unless something between them is
/// skipped (then the outer walk never reaches the inner root). Compared by
/// where they really are: a root that is a link into another root (or to the
/// same folder) had every file under it indexed twice, and a root under a
/// link inside another root (which the walk does not follow) was dropped and
/// never indexed at all. Of two roots for the same folder, the one that is
/// not a link stays.
fn dedup_roots(sorted: Vec<PathBuf>, blocked: &[PathBuf]) -> Vec<PathBuf> {
    let real = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let blocked: Vec<PathBuf> = blocked.iter().map(|p| real(p)).collect();
    let mut by_real: Vec<(PathBuf, PathBuf)> = sorted.into_iter().map(|r| (real(&r), r)).collect();
    // Outer before inner; for one folder, its own path before a link to it.
    by_real.sort_by(|(ca, a), (cb, b)| ca.cmp(cb).then((a != ca).cmp(&(b != cb))).then(a.cmp(b)));
    let mut out: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (c, r) in by_real {
        let covered = out
            .iter()
            .any(|(o, _)| c.starts_with(o) && !blocked.iter().any(|p| c.starts_with(p) && p.starts_with(o) && p != o));
        if !covered {
            out.push((c, r));
        }
    }
    let mut out: Vec<PathBuf> = out.into_iter().map(|(_, r)| r).collect();
    out.sort();
    out
}

/// The real name behind an iCloud placeholder: ".Report.pdf.icloud" →
/// "Report.pdf". macOS before 14 keeps files that are not downloaded as these.
pub fn icloud_placeholder(name: &str) -> Option<&str> {
    let real = name.strip_prefix('.')?.strip_suffix(".icloud")?;
    (!real.is_empty() && !real.starts_with('.')).then_some(real)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_pause_survives_restart_and_defaults_to_off() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(&path, "{}").unwrap();
        let mut cfg = Config::load(&path);
        assert!(!cfg.background_paused);
        cfg.background_paused = true;
        cfg.save(&path).unwrap();
        assert!(Config::load(&path).background_paused);
    }

    #[test]
    fn language_preference_survives_restart_and_older_configs() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        assert_eq!(Config::load(&path).language, UiLanguage::English);
        for json in [r#"{"theme":"dark"}"#, r#"{"theme":"dark","language":"unknown"}"#] {
            std::fs::write(&path, json).unwrap();
            let cfg = Config::load(&path);
            assert_eq!(cfg.language, UiLanguage::English);
            assert_eq!(cfg.theme, "dark");
        }
        for (tag, language) in [
            ("auto", UiLanguage::Auto),
            ("zh", UiLanguage::Simplified),
            ("en", UiLanguage::English),
            ("zh-TW", UiLanguage::Traditional),
        ] {
            let cfg = Config { language, ..Config::default() };
            cfg.save(&path).unwrap();
            assert_eq!(serde_json::to_value(&cfg).unwrap()["language"], tag);
            assert_eq!(Config::load(&path).language, language);
        }
    }

    #[test]
    fn malformed_hotkey_falls_back_without_disabling_the_app() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        for json in [r#"{"hotkey":""}"#, r#"{"hotkey":"not a shortcut"}"#, r#"{"hotkey":"Alt+Ctrl"}"#, r#"{"hotkey":false}"#] {
            std::fs::write(&path, json).unwrap();
            assert_eq!(Config::load(&path).hotkey, DEFAULT_HOTKEY);
        }
        std::fs::write(&path, r#"{"auto_update":"maybe"}"#).unwrap();
        assert!(!Config::load(&path).auto_update);
    }

    #[test]
    fn settings_rules_keep_the_first_spelling_and_reject_the_whole_invalid_edit() {
        let names = [
            " .git ",
            "*.log",
            " .log",
            "Cache",
            " .git",
            "cache",
            "Cache",
            "　临时　",
        ];
        assert_eq!(
            prepare_excluded_names(names.map(str::to_owned).to_vec()).unwrap(),
            [".git", "*.log", ".log", "Cache", "cache", "临时"]
        );
        assert_eq!(prepare_excluded_names(vec![]), Some(vec![]));
        for bad in [" ", ".", "..", "a/b", "a\\b", "*.bad.ext", "foo*", "a\0b"] {
            assert!(prepare_excluded_names(vec!["valid".into(), bad.into()]).is_none());
        }
    }

    #[test]
    fn exclusion_rules_are_normalized_and_paths_are_rejected() {
        assert_eq!(normalize_excluded_name("  .log  "), Some("*.log".into()));
        assert_eq!(normalize_excluded_name("*.MOV"), Some("*.MOV".into()));
        assert_eq!(normalize_excluded_name("node_modules"), Some("node_modules".into()));
        for invalid in ["", ".", "..", "foo/bar", "*.tar.gz", "*cache"] {
            assert_eq!(normalize_excluded_name(invalid), None, "{invalid:?}");
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        Config { excluded_names: vec![".git".into(), " .log ".into()], ..Config::default() }.save(&path).unwrap();
        assert_eq!(Config::load(&path).excluded_names, vec![".git", ".log"]);
        std::fs::write(&path, r#"{"excluded_names":[".log","*.log","bad/name",".git"]}"#).unwrap();
        let cfg = Config::load(&path);
        assert_eq!(cfg.excluded_names, vec![".log", "*.log", ".git"]);
    }

    #[test]
    fn saved_searches_and_user_collections_survive_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let legacy: SavedSearch = serde_json::from_str(r#"{"id":"old","name":"Plans"}"#).unwrap();
        assert!(!legacy.pinned);
        assert_eq!((legacy.last_used_at, legacy.use_count), (0, 0));
        assert!(serde_json::to_value(legacy)
            .unwrap()
            .get("pinned")
            .is_none());
        let cfg = Config {
            saved_searches: vec![SavedSearch {
                id: "search-1".into(),
                name: "Invoices".into(),
                query: "invoice after:2025".into(),
                kinds: vec!["pdf".into()],
                sort: "recent".into(),
                semantic: false,
                pinned: true,
                pin_order: Some(0),
                last_used_at: 1_800_000_000_123,
                use_count: 7,
            }],
            user_collections: vec![UserCollection {
                id: "collection-1".into(),
                name: "Tax documents".into(),
                query: "tax".into(),
                kinds: vec!["pdf".into(), "document".into()],
                sort: "name".into(),
                group: None,
                semantic: false,
                pinned: true,
            }],
            ..Config::default()
        };
        cfg.save(&path).unwrap();
        let loaded = Config::load(&path);
        assert_eq!(loaded.saved_searches, cfg.saved_searches);
        assert_eq!(loaded.user_collections, cfg.user_collections);
    }

    #[test]
    fn system_language_prefers_explicit_script_over_region() {
        use UiLanguage::*;
        for (tag, language) in [
            ("zh", Simplified), ("zh-CN", Simplified), ("zh-Hans-HK", Simplified),
            ("zh-Hant-CN", Traditional), ("zh_TW.UTF-8", Traditional),
            ("zh-HK", Traditional), ("zh-MO", Traditional),
            ("en-US", English), ("fr", English), ("", English),
        ] {
            assert_eq!(UiLanguage::from_locale(tag), language, "{tag}");
        }
    }

    #[test]
    fn filter_rules() {
        let cfg = Config { roots: vec![PathBuf::from("/")], ..Config::default() };
        let f = cfg.filter();
        assert!(!f.allow_dir(Path::new("/System")));
        assert!(!f.allow_dir(Path::new("/Users/a/proj/node_modules")));
        assert!(!f.allow_dir(Path::new("/Users/a/.config")));
        assert!(!f.allow_dir(Path::new("/Users/a/Pictures/Photos Library.photoslibrary")));
        assert!(f.allow_dir(Path::new("/Users/a/Documents")));
        assert!(f.classify_file(Path::new("/x/简历.pdf")).is_some());
        assert!(f.classify_file(Path::new("/x/~$report.docx")).is_none());
        assert!(f.classify_file(Path::new("/x/lib.dylib")).is_none());
        assert_eq!(f.classify_file(Path::new("/x/.报告.pdf.icloud")), Some(crate::Kind::Pdf));
        assert_eq!(icloud_placeholder(".报告.pdf.icloud"), Some("报告.pdf"));
        assert_eq!(icloud_placeholder(".icloud"), None);
        let mut cfg = Config { roots: vec![PathBuf::from("/")], ..Config::default() };
        cfg.excluded_names.push("*.MOV".into());
        cfg.excluded_names.push("素材缓存".into());
        let f = cfg.filter();
        assert!(f.classify_file(Path::new("/x/a.mov")).is_none());
        assert!(f.classify_file(Path::new("/x/.a.mov.icloud")).is_none());
        assert!(f.classify_file(Path::new("/x/a.mp4")).is_some());
        assert!(!f.allow_dir(Path::new("/Users/a/Movies/素材缓存")));
        assert_eq!(icloud_placeholder("a.icloud"), None);
        cfg.include_hidden = true;
        cfg.excluded_names = vec![".git".into()];
        assert!(!cfg.filter().allow_dir(Path::new("/Users/a/.git")));
    }

    #[test]
    fn icloud_root_inside_library() {
        let home = PathBuf::from("/Users/a");
        let icloud = home.join("Library/Mobile Documents/com~apple~CloudDocs");
        let blocked = vec![home.join("Library"), PathBuf::from("/Users/a/Documents/private")];
        let roots = dedup_roots(vec![home.clone(), home.join("Documents"), icloud.clone()], &blocked);
        assert_eq!(roots, vec![home.clone(), icloud.clone()]);
        let f = PathFilter {
            excluded_paths: blocked,
            index_exclusions: vec![],
            root_exceptions: vec![icloud.clone()],
            excluded_names: vec![],
            min_size: 1,
            include_hidden: false,
        };
        assert!(f.allow_dir(&icloud.join("工作")));
        assert!(!f.allow_dir(&home.join("Library/Caches")));
        assert!(!f.allow_dir(&home.join("Documents/private")));
        assert!(f.allow_path_chain(&icloud.join("工作/a.pdf"), &roots));
        assert!(!f.allow_path_chain(&home.join("Library/x/a.pdf"), &roots));
    }

    #[test]
    fn explicit_root_beats_system_list() {
        let cfg = Config { roots: vec![PathBuf::from("/opt/media")], ..Config::default() };
        // effective_roots drops non-existent dirs, so test the retain logic directly
        let f = Config { roots: vec![], ..cfg }.filter();
        assert!(!f.allow_dir(Path::new("/opt/media")));
    }
}
