//! Literal search over the bounded, local document index. A prefix FTS query
//! would discard short words, punctuation and matches inside a token.
use super::{Result, Value, Where};
use crate::content::{binary_text, EXTS, MAX_FILE_BYTES, MAX_TEXT_CHARS};
use rusqlite::{functions::FunctionFlags, Connection};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::ops::Range;

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct TextMatch {
    pub case_sensitive: bool,
    pub whole_word: bool,
}

pub(super) fn require_body(w: &mut Where, terms: &[String], options: TextMatch) -> Result<()> {
    // Read only current, supported document versions. The predicate runs
    // before pagination, facets, folder totals and timeline grouping.
    let types = EXTS.join("','");
    w.sql.push(format!(
        "f.id IN (SELECT c.id FROM content c JOIN files doc ON doc.id=c.id
         WHERE c.ocr=0 AND c.size BETWEEN 0 AND {MAX_FILE_BYTES}
         AND c.size=doc.size AND c.mtime=doc.mtime AND doc.ext IN ('{types}')
         AND lumen_text(?, c.body))"
    ));
    w.args
        .push(Value::Text(serde_json::to_string(&(terms, options))?));
    Ok(())
}

pub(crate) fn register_text_match(conn: &Connection) -> rusqlite::Result<()> {
    conn.create_scalar_function(
        "lumen_text",
        2,
        FunctionFlags::SQLITE_UTF8
            | FunctionFlags::SQLITE_DETERMINISTIC
            | FunctionFlags::SQLITE_DIRECTONLY,
        |ctx| {
            // SQLite retains the parsed query for this bound parameter only.
            let matcher = ctx.get_or_create_aux(0, |value| {
                let (terms, options): (Vec<String>, TextMatch) =
                    serde_json::from_slice(value.as_bytes()?)?;
                Ok::<_, Box<dyn std::error::Error + Send + Sync>>(Matcher::new(&terms, options))
            })?;
            let body = ctx
                .get_raw(1)
                .as_str()
                .map_err(|e| rusqlite::Error::UserFunctionError(Box::new(e)))?;
            Ok(matcher.first(body).is_some())
        },
    )
}

// Simple lowercase keeps one scalar per original character. Byte offsets
// can still change (e.g. the Kelvin sign), so excerpts use character indices.
fn lower(s: &str) -> String {
    if s.is_ascii() {
        s.to_ascii_lowercase()
    } else {
        s.chars()
            .map(|ch| ch.to_lowercase().next().unwrap())
            .collect()
    }
}

fn word(ch: char) -> bool {
    ch == '_' || ch.is_alphanumeric() || unicode_normalization::char::is_combining_mark(ch)
}

pub(super) struct Excerpt {
    pub text: String,
    pub edges: [Option<bool>; 2],
}

pub(super) struct Matcher {
    terms: Vec<String>,
    options: TextMatch,
}

impl Matcher {
    pub(super) fn new(terms: &[String], options: TextMatch) -> Self {
        let terms = terms
            .iter()
            .map(|s| {
                if options.case_sensitive {
                    s.clone()
                } else {
                    lower(s)
                }
            })
            .collect();
        Self { terms, options }
    }

    fn locate(&self, hay: &str, needle: &str) -> Option<Range<usize>> {
        if needle.is_empty() {
            return None;
        }
        let mut offset = 0;
        while let Some(pos) = hay[offset..].find(needle) {
            let start = offset + pos;
            let end = start + needle.len();
            if !self.options.whole_word
                || (!hay[..start].chars().next_back().is_some_and(word)
                    && !hay[end..].chars().next().is_some_and(word))
            {
                return Some(start..end);
            }
            // A rejected occurrence can overlap a valid one.
            offset = start + hay[start..].chars().next()?.len_utf8();
        }
        None
    }

    fn first(&self, body: &str) -> Option<Range<usize>> {
        if body.is_empty()
            || body.len() > MAX_TEXT_CHARS * 4
            || (body.len() > MAX_TEXT_CHARS && body.chars().count() > MAX_TEXT_CHARS)
            || binary_text(body)
        {
            return None;
        }
        let hay = if self.options.case_sensitive {
            Cow::Borrowed(body)
        } else {
            Cow::Owned(lower(body))
        };
        let mut first = None;
        for term in &self.terms {
            let found = self.locate(&hay, term)?;
            if first
                .as_ref()
                .is_none_or(|prev: &Range<usize>| found.start < prev.start)
            {
                first = Some(found);
            }
        }
        let range = first?;
        let start = hay[..range.start].chars().count();
        Some(start..start + hay[range].chars().count())
    }

    pub(super) fn snippet(&self, body: &str) -> Option<Excerpt> {
        let hit = self.first(body)?;
        let left = hit.start.saturating_sub(28);
        let right = hit.end + 56;
        let mut chars = body.chars();
        let before = left.checked_sub(1).and_then(|i| chars.nth(i));
        let mut text = String::new();
        if before.is_some() {
            text.push('…');
        }
        text.extend(chars.by_ref().take(right - left));
        let after = chars.next();
        if after.is_some() {
            text.push('…');
        }
        Some(Excerpt {
            text,
            edges: [before.map(word), after.map(word)],
        })
    }
}

#[cfg(test)]
mod tests;
