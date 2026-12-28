//! Machine-readable query responses for Raycast and Alfred.

use super::{alfred_no_matches, Result};
use lumen_core::FileRecord;
use serde::Serialize;
use std::io::Write;

/// Finish serialization before touching stdout so a serialization error cannot
/// leave a partial document ahead of an Alfred error item.
fn json_line(value: &impl Serialize, hits: usize) -> serde_json::Result<Vec<u8>> {
    // The CLI caps pages at 30 keyword or 20 semantic hits. Reserve for
    // typical records, letting the Vec grow for long paths or excerpts.
    let mut bytes = Vec::with_capacity(128 + 320 * hits);
    serde_json::to_writer(&mut bytes, value)?;
    bytes.push(b'\n');
    Ok(bytes)
}

pub(super) fn print_json(value: &impl Serialize, hits: usize) -> Result<()> {
    let bytes = json_line(value, hits)?;
    std::io::stdout().lock().write_all(&bytes)?;
    Ok(())
}

fn write_subtitle(out: &mut String, file: &FileRecord, home: &str, snippet: Option<&str>) {
    out.clear();
    if file.cloud {
        let name = file.provider.as_ref().map_or("iCloud", |p| p.name.as_str());
        out.push_str("☁ ");
        out.push_str(name);
        out.push_str(" · ");
    }
    if let Some(text) = snippet {
        out.push_str(text);
        out.push_str(" · ");
    }
    // Only shorten a whole leading home directory, never /Users/ab for /Users/a.
    match file.parent.strip_prefix(home) {
        Some(rest) if !home.is_empty() && (rest.is_empty() || rest.starts_with('/')) => {
            out.push('~');
            out.push_str(rest);
        }
        _ => out.push_str(&file.parent),
    }
}

fn alfred_line<'a>(
    hits: impl ExactSizeIterator<Item = (&'a FileRecord, Option<&'a str>)>,
    home: &str,
) -> serde_json::Result<Vec<u8>> {
    // Allow for the envelope and four copies of a typical path per result.
    let mut out = Vec::with_capacity(192 + 480 * hits.len());
    out.extend_from_slice(br#"{"items":["#);
    if hits.len() == 0 {
        // Match the key order of the original JSON object.
        #[derive(Serialize)]
        struct Hint {
            subtitle: &'static str,
            title: &'static str,
            valid: bool,
        }
        let (title, subtitle) = alfred_no_matches();
        serde_json::to_writer(
            &mut out,
            &Hint {
                subtitle,
                title,
                valid: false,
            },
        )?;
    } else {
        let home = home.trim_end_matches('/');
        let mut subtitle = String::with_capacity(128);
        for (i, (file, snippet)) in hits.enumerate() {
            if i != 0 {
                out.push(b',');
            }
            // Only the Script Filter's fixed syntax is literal. Serde quotes all
            // dynamic strings. Copy the encoded path by range, even if out grows.
            out.extend_from_slice(br#"{"arg":"#);
            let start = out.len();
            serde_json::to_writer(&mut out, &file.path)?;
            let path = start..out.len();
            out.extend_from_slice(br#","icon":{"path":"#);
            out.extend_from_within(path.clone());
            out.extend_from_slice(br#","type":"fileicon"},"mods":{"cmd":{"arg":"#);
            out.extend_from_within(path.clone());
            out.extend_from_slice(br#","subtitle":"Reveal in Finder"}},"quicklookurl":"#);
            out.extend_from_within(path);

            out.extend_from_slice(br#","subtitle":"#);
            write_subtitle(&mut subtitle, file, home, snippet);
            serde_json::to_writer(&mut out, &subtitle)?;
            out.extend_from_slice(br#","title":"#);
            serde_json::to_writer(&mut out, &file.name)?;
            out.extend_from_slice(br#","type":"file"}"#);
        }
    }
    // Keep the engine's order even if Alfred has learned a past selection.
    out.extend_from_slice(b"],\"skipknowledge\":true}\n");
    Ok(out)
}

pub(super) fn print_alfred<'a>(
    hits: impl ExactSizeIterator<Item = (&'a FileRecord, Option<&'a str>)>,
) -> Result<()> {
    let home = std::env::var("HOME").unwrap_or_default();
    let bytes = alfred_line(hits, &home)?;
    std::io::stdout().lock().write_all(&bytes)?;
    Ok(())
}

#[cfg(test)]
mod tests;
