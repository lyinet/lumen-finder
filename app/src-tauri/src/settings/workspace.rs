//! Import is one conditional, append-only edit of the existing config.
//! The preview supplies fresh IDs and resolved names. Validate those choices
//! against the live config before preparing any bytes for the settings file.
use super::*;
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Workspace {
    pub collections: Vec<UserCollection>,
    pub searches: Vec<SavedSearch>,
    pub history: Vec<SearchHistory>,
    pub favorites: Vec<String>,
    pub groups: Vec<FavoriteGroup>,
}

fn valid_rule(
    name: &str,
    query: &str,
    kinds: &[String],
    sort: &str,
    semantic: bool,
    grouped: bool,
) -> bool {
    SearchHistory::clean_name(name).is_some()
        && !query.contains('\0')
        && query.chars().count() <= 2000
        && (!query.trim().is_empty() || (!semantic && (!kinds.is_empty() || grouped)))
        && matches!(sort, "relevance" | "recent" | "oldest" | "largest" | "name")
        && kinds
            .iter()
            .all(|s| lumen_core::Kind::parse(s).is_some_and(|kind| kind.slug() == s))
}

fn unique_new<'a>(rows: impl Iterator<Item = (&'a str, &'a str)>, existing: usize) -> bool {
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for (i, (id, name)) in rows.enumerate() {
        let fresh_id = ids.insert(id);
        let fresh_name = names.insert(preset_name_key(name));
        if i >= existing
            && (!fresh_id
                || !fresh_name
                || id.is_empty()
                || id.len() > 160
                || !id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
        {
            return false;
        }
    }
    true
}

impl Workspace {
    fn valid_merge(&self, old: &Self) -> bool {
        if !self.collections.starts_with(&old.collections)
            || !self.searches.starts_with(&old.searches)
            || !self.favorites.starts_with(&old.favorites)
            || self.history.len() < old.history.len()
            || self.groups.len() < old.groups.len()
            || self.searches.len() > SAVED_SEARCH_LIMIT.max(old.searches.len())
            || self.history.len() > lumen_core::config::SEARCH_HISTORY_LIMIT
            || self.favorites.len() > FAVORITES_LIMIT
            || !unique_new(
                self.collections
                    .iter()
                    .map(|r| (r.id.as_str(), r.name.as_str())),
                old.collections.len(),
            )
            || !unique_new(
                self.searches
                    .iter()
                    .map(|r| (r.id.as_str(), r.name.as_str())),
                old.searches.len(),
            )
        {
            return false;
        }
        for c in &self.collections[old.collections.len()..] {
            if c.semantic
                || c.group
                    .as_ref()
                    .is_some_and(|g| !lumen_core::search::valid_condition_group(g))
                || !valid_rule(
                    &c.name,
                    &c.query,
                    &c.kinds,
                    &c.sort,
                    false,
                    c.group.is_some(),
                )
            {
                return false;
            }
        }
        for s in &self.searches[old.searches.len()..] {
            if s.use_count != 0
                || s.last_used_at != 0
                || !valid_rule(&s.name, &s.query, &s.kinds, &s.sort, s.semantic, false)
            {
                return false;
            }
        }
        let mut normalized = self.searches.clone();
        normalize_saved_search_pin_order(&mut normalized);
        if normalized != self.searches {
            return false;
        }
        for (i, h) in self.history.iter().enumerate() {
            if let Some(prev) = old.history.get(i) {
                if !prev.same_rule(h)
                    || (prev.pinned && !h.pinned)
                    || (!prev.name.is_empty() && prev.name != h.name)
                {
                    return false;
                }
            }
            if !valid_rule(
                if h.name.is_empty() { "_" } else { &h.name },
                &h.query,
                &h.kinds,
                &h.sort,
                h.semantic,
                false,
            ) || self.history[..i].iter().any(|prev| prev.same_rule(h))
            {
                return false;
            }
        }
        let mut paths = HashSet::new();
        if !self
            .favorites
            .iter()
            .all(|p| valid_file_path(p) && paths.insert(p))
        {
            return false;
        }
        if !old
            .groups
            .iter()
            .zip(&self.groups)
            .all(|(prev, next)| next.name == prev.name && next.paths.starts_with(&prev.paths))
        {
            return false;
        }
        let mut groups = self.groups.clone();
        normalize_favorite_groups(&mut groups, &self.favorites);
        groups == self.groups
    }
}

impl RunningConfig {
    pub(crate) fn workspace(&self) -> Workspace {
        Workspace {
            collections: self.user_collections.clone(),
            searches: self.saved_searches.clone(),
            history: self.search_history.clone(),
            favorites: self.favorites.clone(),
            groups: self.favorite_groups.clone(),
        }
    }

    pub(crate) fn import_workspace(
        &mut self,
        path: &Path,
        expected: Workspace,
        mut next: Workspace,
    ) -> Result<(), String> {
        if self.workspace() != expected {
            return Err("workspace_changed".into());
        }
        for row in &mut next.history {
            row.kinds.sort();
            row.kinds.dedup();
        }
        if !next.valid_merge(&expected) {
            return Err("workspace_invalid".into());
        }
        if next == expected {
            return Ok(());
        }

        let mut candidate = (*self.config).clone();
        candidate.user_collections = next.collections;
        candidate.saved_searches = next.searches;
        candidate.search_history = next.history;
        candidate.favorites = next.favorites;
        candidate.favorite_groups = next.groups;
        // PreparedConfig replaces the file by rename. Publish the in-memory
        // snapshot and cached bytes only after the single disk write succeeds.
        let bytes = candidate.prepare_save().map_err(|_| "workspace_write")?;
        bytes.save(path).map_err(|_| "workspace_write")?;
        self.config = Arc::new(candidate);
        self.saved = Some(bytes);
        Ok(())
    }
}
