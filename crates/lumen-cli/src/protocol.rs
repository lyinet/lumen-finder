//! Machine-readable query responses for Raycast and Alfred.

use super::{alfred_no_matches, Result};
use lumen_core::FileRecord;
use serde::Serialize;
use std::io::Write;

/// Finish serialization before touching stdout so a serialization error cannot
/// leave a partial document ahead of an Alfred error item.
fn json_line(value: &impl Serialize) -> serde_json::Result<Vec<u8>> {
    let mut bytes = serde_json::to_vec(value)?;
    bytes.push(b'\n');
    Ok(bytes)
}

pub(super) fn print_json(value: &impl Serialize) -> Result<()> {
    let bytes = json_line(value)?;
    std::io::stdout().lock().write_all(&bytes)?;
    Ok(())
}

#[derive(Serialize)]
struct Filter<T> {
    items: T,
    // Keep the engine's order even if Alfred has learned a past selection.
    skipknowledge: bool,
}

// Borrow all four references to the file path. Preserve the field order of the
// original Script Filter output as well as its open, reveal and preview actions.
#[derive(Serialize)]
struct Item<'a> {
    arg: &'a str,
    icon: Icon<'a>,
    mods: Mods<'a>,
    quicklookurl: &'a str,
    subtitle: String,
    title: &'a str,
    r#type: &'static str,
}

#[derive(Serialize)]
struct Icon<'a> {
    path: &'a str,
    r#type: &'static str,
}

#[derive(Serialize)]
struct Mods<'a> {
    cmd: Reveal<'a>,
}

#[derive(Serialize)]
struct Reveal<'a> {
    arg: &'a str,
    subtitle: &'static str,
}

// Serialize the lazy map in engine order, keeping only one subtitle alive.
struct Items<I>(I);

impl<I> Serialize for Items<I>
where
    I: Iterator + Clone,
    I::Item: Serialize,
{
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        serializer.collect_seq(self.0.clone())
    }
}

fn subtitle(parent: &str, home: &str, provider: Option<&str>, snippet: Option<&str>) -> String {
    let mut out = String::with_capacity(
        parent.len() + provider.map_or(0, |p| p.len() + 8) + snippet.map_or(0, |s| s.len() + 4),
    );
    if let Some(name) = provider {
        out.push_str("☁ ");
        out.push_str(name);
        out.push_str(" · ");
    }
    if let Some(text) = snippet {
        out.push_str(text);
        out.push_str(" · ");
    }
    // Only shorten a whole leading home directory, never /Users/ab for /Users/a.
    let home = home.trim_end_matches('/');
    match parent.strip_prefix(home) {
        Some(rest) if !home.is_empty() && (rest.is_empty() || rest.starts_with('/')) => {
            out.push('~');
            out.push_str(rest);
        }
        _ => out.push_str(parent),
    }
    out
}

fn alfred_line<'a>(
    hits: impl ExactSizeIterator<Item = (&'a FileRecord, Option<&'a str>)> + Clone,
    home: &str,
) -> serde_json::Result<Vec<u8>> {
    if hits.len() == 0 {
        let (title, subtitle) = alfred_no_matches();
        return json_line(&Filter {
            items: [serde_json::json!({ "title": title, "subtitle": subtitle, "valid": false })],
            skipknowledge: true,
        });
    }
    let items = hits.map(|(file, snippet)| {
        let provider = file
            .cloud
            .then(|| file.provider.as_ref().map_or("iCloud", |p| p.name.as_str()));
        let subtitle = subtitle(&file.parent, home, provider, snippet);
        let path = file.path.as_str();
        Item {
            arg: path,
            icon: Icon {
                path,
                r#type: "fileicon",
            },
            mods: Mods {
                cmd: Reveal {
                    arg: path,
                    subtitle: "Reveal in Finder",
                },
            },
            quicklookurl: path,
            subtitle,
            title: &file.name,
            r#type: "file",
        }
    });
    json_line(&Filter {
        items: Items(items),
        skipknowledge: true,
    })
}

pub(super) fn print_alfred<'a>(
    hits: impl ExactSizeIterator<Item = (&'a FileRecord, Option<&'a str>)> + Clone,
) -> Result<()> {
    let home = std::env::var("HOME").unwrap_or_default();
    let bytes = alfred_line(hits, &home)?;
    std::io::stdout().lock().write_all(&bytes)?;
    Ok(())
}

#[cfg(test)]
mod tests;
