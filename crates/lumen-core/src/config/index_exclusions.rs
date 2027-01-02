//! Explicit user rules are independent of the legacy scan-root exceptions.
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(tag = "kind", content = "value", rename_all = "lowercase")]
pub enum IndexExclusion {
    Path(String),
    Folder(String),
    Extension(String),
}

impl IndexExclusion {
    fn normalized(&self) -> Option<Self> {
        let value = match self {
            Self::Path(v) | Self::Folder(v) | Self::Extension(v) => crate::nfc(v.trim()),
        };
        let text = value.as_ref();
        if text.is_empty() || text.chars().any(char::is_control) {
            return None;
        }
        match self {
            Self::Path(_) => {
                if text.contains("//") {
                    return None;
                }
                let path = text
                    .strip_suffix('/')
                    .filter(|_| text != "/")
                    .unwrap_or(text);
                (path == "/" || super::valid_file_path(path)).then(|| Self::Path(path.to_owned()))
            }
            Self::Folder(_) => (!matches!(text, "." | "..") && !text.contains(['/', '\\', '*']))
                .then(|| Self::Folder(text.to_owned())),
            Self::Extension(_) => {
                let ext = text
                    .strip_prefix("*.")
                    .or_else(|| text.strip_prefix('.'))
                    .unwrap_or(text);
                (!ext.is_empty()
                    && !ext.contains(['.', '/', '\\', '*'])
                    && !ext.chars().any(char::is_whitespace))
                .then(|| Self::Extension(ext.to_ascii_lowercase()))
            }
        }
    }

    pub fn prepare(rules: &[Self]) -> Result<Vec<Self>, &'static str> {
        let mut seen = HashSet::new();
        rules
            .iter()
            .map(|rule| {
                let next = rule.normalized().ok_or("invalid_exclusion")?;
                if !seen.insert(next.clone()) {
                    return Err("duplicate_exclusion");
                }
                Ok(next)
            })
            .collect()
    }

    /// The preview, full and partial scans, and watcher use identical
    /// component boundaries, folder ancestry and iCloud placeholder names.
    pub fn excludes(rules: &[Self], path: &Path, directory: bool) -> bool {
        if rules.is_empty() {
            return false;
        }
        let raw = path.to_string_lossy();
        let normalized = crate::nfc(&raw);
        let path = Path::new(normalized.as_ref());
        let parent = if directory { Some(path) } else { path.parent() };
        let name = path
            .file_name()
            .and_then(|part| part.to_str())
            .unwrap_or_default();
        let placeholder = (!directory)
            .then(|| super::icloud_placeholder(name))
            .flatten();
        let file = Path::new(placeholder.unwrap_or(name));
        rules.iter().any(|rule| match rule {
            Self::Path(prefix) => {
                path.starts_with(prefix)
                    || placeholder
                        .is_some_and(|real| path.with_file_name(real) == Path::new(prefix))
            }
            Self::Folder(folder) => parent
                .is_some_and(|dir| dir.iter().any(|part| part == std::ffi::OsStr::new(folder))),
            Self::Extension(ext) => {
                !directory
                    && file
                        .extension()
                        .and_then(|part| part.to_str())
                        .is_some_and(|value| value.eq_ignore_ascii_case(ext))
            }
        })
    }
}

#[test]
fn index_exclusions_share_exact_scanner_and_watcher_semantics() {
    use IndexExclusion::{Extension, Folder, Path as Prefix};
    for row in [
        Folder("  ".into()),
        Prefix("a/b".into()),
        Prefix("//".into()),
        Prefix("/a/../b".into()),
        Folder("a/b".into()),
        Extension("*.".into()),
        Extension("a.b".into()),
    ] {
        assert_eq!(IndexExclusion::prepare(&[row]), Err("invalid_exclusion"));
    }
    for rows in [
        [Extension(".PDF".into()), Extension("*.pdf".into())],
        [Prefix("/Docs".into()), Prefix("/Docs/".into())],
        [Folder("Café".into()), Folder("Cafe\u{301}".into())],
    ] {
        assert_eq!(IndexExclusion::prepare(&rows), Err("duplicate_exclusion"));
    }
    let mut config = super::Config::default();
    config.index_exclusions = vec![
        Prefix("/Docs".into()),
        Folder("Build".into()),
        Extension("pdf".into()),
    ];
    let filter = config.filter_for(&["/Docs/sub".into()]);
    for file in [
        "/Docs/sub/a.txt",
        "/Build/sub/a.txt",
        "/data/a.PdF",
        "/cloud/.f.pdf.icloud",
    ] {
        assert!(filter.classify_file(Path::new(file)).is_none());
    }
    assert!(filter
        .classify_file(Path::new("/Docs-old/Build2/a.txt"))
        .is_some());
    assert!(filter
        .classify_file(Path::new("/other/Build.txt"))
        .is_some());
    assert!(!filter.allow_dir(Path::new("/Build/sub")));
    assert!(filter.allow_dir(Path::new("/data/f.pdf")));
}
