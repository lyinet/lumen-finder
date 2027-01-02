//! Local settings only. Neither rule exports nor workspace merges carry destinations.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CollectionAction {
    pub id: String,
    pub builtin: bool,
    pub operation: String,
    pub policy: String,
    pub target: String,
}

impl CollectionAction {
    pub fn matches(&self, id: &str, builtin: bool) -> bool {
        self.id == id && self.builtin == builtin
    }

    pub fn valid(&self) -> bool {
        !self.id.is_empty()
            && self.id.len() <= 160
            && matches!(self.operation.as_str(), "copy" | "move")
            && matches!(self.policy.as_str(), "skip" | "keepBoth")
            && (self.target == "/" || super::valid_file_path(&self.target))
    }
}

// A malformed local action must not prevent the rest of the config from loading.
pub fn deserialize<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<CollectionAction>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    let mut rows = Vec::new();
    if let serde_json::Value::Array(items) = value {
        for item in items {
            if let Ok(action) = serde_json::from_value::<CollectionAction>(item) {
                if action.valid()
                    && !rows
                        .iter()
                        .any(|r: &CollectionAction| r.matches(&action.id, action.builtin))
                {
                    rows.push(action);
                }
            }
        }
    }
    Ok(rows)
}
