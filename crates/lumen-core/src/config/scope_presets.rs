//! Named copies of the explicit scan locations and all user exclusion lists.
//! Automatic drive locations and indexing preferences remain global.
use super::{prepare_excluded_names, Config, IndexExclusion};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::hash::Hash;
use std::path::PathBuf;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IndexScope {
    pub roots: Vec<PathBuf>,
    pub excluded_paths: Vec<PathBuf>,
    pub excluded_names: Vec<String>,
    pub index_exclusions: Vec<IndexExclusion>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScopePreset {
    pub name: String,
    pub scope: IndexScope,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ScopeImpact {
    pub total: u64,
    pub outside: u64,
    pub unavailable: Vec<PathBuf>,
}

impl From<&Config> for IndexScope {
    fn from(c: &Config) -> Self {
        Self {
            roots: c.roots.clone(),
            excluded_paths: c.excluded_paths.clone(),
            excluded_names: c.excluded_names.clone(),
            index_exclusions: c.index_exclusions.clone(),
        }
    }
}

impl IndexScope {
    pub fn valid(&self) -> bool {
        !self.roots.is_empty()
            && self.roots.iter().chain(&self.excluded_paths).all(|p| Config::valid_scope_path(p))
            && prepare_excluded_names(self.excluded_names.clone()).as_ref() == Some(&self.excluded_names)
            && IndexExclusion::prepare(&self.index_exclusions).as_ref() == Ok(&self.index_exclusions)
    }

    // Order has no effect on inclusion, but keep the original order for editing.
    pub fn equivalent(&self, other: &Self) -> bool {
        fn same<T: Hash + Eq>(a: &[T], b: &[T]) -> bool {
            a.iter().collect::<HashSet<_>>() == b.iter().collect::<HashSet<_>>()
        }
        same(&self.roots, &other.roots)
            && same(&self.excluded_paths, &other.excluded_paths)
            && same(&self.excluded_names, &other.excluded_names)
            && same(&self.index_exclusions, &other.index_exclusions)
    }
}

impl ScopePreset {
    pub fn valid(&self) -> bool {
        !self.name.trim().is_empty()
            && self.name.trim() == self.name
            && self.name.chars().count() <= 80
            && !self.name.chars().any(char::is_control)
            && crate::nfc(&self.name) == self.name
            && self.scope.valid()
    }
}
