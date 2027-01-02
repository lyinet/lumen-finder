//! Shared parser for live searches, saved queries and collection operands.
pub(super) mod expression;
use super::Parsed;
use crate::kind::Kind;
use serde::Serialize;

/// Half-open UTF-16 offsets in the original input, before NFC normalization.
/// These are directly usable with HTMLInputElement.setSelectionRange.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct QueryIssue {
    pub code: &'static str,
    pub start: usize,
    pub end: usize,
}

pub fn query_issue(query: &str) -> Option<QueryIssue> {
    parse_at(query, crate::index::now()).1
}

pub(crate) fn parse(query: &str) -> Parsed {
    parse_at(query, crate::index::now()).0
}

struct Token {
    start: usize,
    end: usize,
    value: String,
    literal: bool,
    closed: bool,
}

fn tokenize(q: &str) -> Vec<Token> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let (mut opened, mut keyed) = (false, false);
    let (mut start, mut offset) = (0, 0);
    for c in q.chars() {
        let end = offset + c.len_utf16();
        if !opened && cur.is_empty() {
            start = offset;
        }
        match c {
            '"' | '“' | '”' if opened => {
                out.push(Token {
                    start,
                    end,
                    value: std::mem::take(&mut cur),
                    literal: !keyed,
                    closed: true,
                });
                opened = false;
                keyed = false;
            }
            '"' | '“' | '”' => {
                keyed = cur.ends_with([':', '：']);
                if !keyed {
                    if !cur.is_empty() {
                        out.push(Token {
                            start,
                            end: offset,
                            value: std::mem::take(&mut cur),
                            literal: false,
                            closed: true,
                        });
                    }
                    start = offset;
                }
                opened = true;
            }
            c if c.is_whitespace() && !opened => {
                if !cur.is_empty() {
                    out.push(Token {
                        start,
                        end: offset,
                        value: std::mem::take(&mut cur),
                        literal: false,
                        closed: true,
                    });
                }
            }
            c => cur.push(c),
        }
        offset = end;
    }
    if !cur.is_empty() || opened {
        out.push(Token {
            start,
            end: offset,
            value: cur,
            literal: opened && !keyed,
            closed: !opened,
        });
    }
    out
}

fn parse_at(query: &str, now: i64) -> (Parsed, Option<QueryIssue>) {
    let mut parsed = Parsed::default();
    if expression::recognizes(query) {
        let result = expression::parse(query, now);
        let issue = result.as_ref().err().map(|&code| QueryIssue {
            code,
            start: 0,
            end: query.encode_utf16().count(),
        });
        parsed.expression = Some(result.unwrap_or(expression::Expression::Invalid));
        return (parsed, issue);
    }
    let mut first = None;
    for token in tokenize(query) {
        let value = crate::nfc(&token.value);
        let result = if !token.closed {
            Err("quotes")
        } else if token.literal {
            Ok(false)
        } else {
            apply(&mut parsed, &value, now)
        };
        match result {
            Ok(true) => continue,
            Err(code) if first.is_none() => {
                first = Some(QueryIssue {
                    code,
                    start: token.start,
                    end: token.end,
                });
            }
            _ => {}
        }
        // Invalid filters retain the original text-search behavior. Never
        // silently broaden an old saved query by dropping a malformed token.
        if !value.is_empty() {
            parsed.terms.push(value.into_owned());
        }
    }
    (parsed, first)
}

fn apply(p: &mut Parsed, token: &str, now: i64) -> Result<bool, &'static str> {
    let lower = token.to_lowercase();
    if lower.starts_with(['>', '＞', '<', '＜']) {
        add_size(p, &lower)?;
        return Ok(true);
    }
    let Some((key, val)) = lower.split_once([':', '：']) else {
        return Ok(false);
    };
    if key.is_empty() {
        return Ok(false);
    }
    if val.trim().is_empty() {
        return Err("missing_value");
    }
    let original = || token.split_once([':', '：']).unwrap().1.to_string();
    match key {
        "kind" | "type" | "类型" | "類型" | "is" => {
            p.kinds.push(Kind::parse(val).ok_or("kind_value")?)
        }
        "name" | "名" | "文件名" | "檔名" | "檔案名稱" => p.name_terms.push(original()),
        "ext" | "后缀" | "後綴" | "副檔名" => {
            let ext = val.strip_prefix('.').unwrap_or(val);
            if ext.is_empty()
                || !ext
                    .chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
            {
                return Err("ext_value");
            }
            p.exts.push(ext.to_owned());
        }
        "in" | "folder" | "在" | "資料夾" => p.folders.push(original()),
        "cloud" | "云盘" | "雲碟" | "雲端" | "雲端硬碟" | "云" | "雲" => {
            p.clouds.push(crate::config::provider_alias(val))
        }
        "size" | "大小" | "檔案大小" | "文件大小" => add_size(p, val)?,
        "date" | "日期" => {
            let (start, end) = date_window(val, now).ok_or("date_value")?;
            p.after = Some(p.after.map_or(start, |old| old.max(start)));
            p.before = Some(p.before.map_or(end, |old| old.min(end)));
        }
        "after" | "since" | "之后" | "之後" => {
            let t = parse_date(val, false).ok_or("date_value")?;
            p.after = Some(p.after.map_or(t, |old| old.max(t)));
        }
        "before" | "until" | "之前" => {
            let t = parse_date(val, true).ok_or("date_value")?;
            p.before = Some(p.before.map_or(t, |old| old.min(t)));
        }
        "https" | "http" | "file" | "mailto" => return Ok(false),
        _ => return Err("unknown_key"),
    }
    Ok(true)
}

fn add_size(p: &mut Parsed, value: &str) -> Result<(), &'static str> {
    let (min, max) = size_range(value).ok_or("size_value")?;
    if let Some(min) = min {
        p.min_size = Some(p.min_size.map_or(min, |old| old.max(min)));
    }
    if let Some(max) = max {
        p.max_size = Some(p.max_size.map_or(max, |old| old.min(max)));
    }
    Ok(())
}

fn date_window(value: &str, now: i64) -> Option<(i64, i64)> {
    const DAY: i64 = 86_400;
    if let Some(count) = value.strip_suffix(['d', '天']) {
        let count = count.strip_prefix('-').unwrap_or(count);
        if !count.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let days = count.parse::<u32>().ok()?;
        let end = (now.div_euclid(DAY) + 1) * DAY;
        return (days > 0).then_some((end - i64::from(days) * DAY, end));
    }
    let (from, to) = value.split_once("..").unwrap_or((value, value));
    let start = parse_date(from, false)?;
    let end = parse_date(to, true)?;
    (start < end).then_some((start, end))
}

/// Convert to an inclusive integer range once. For example, <1.5 bytes
/// permits one byte, while <1 byte permits only a zero-byte placeholder.
fn byte_count(s: &str) -> Option<f64> {
    let idx = s
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(s.len());
    let (num, unit) = s.split_at(idx);
    if num.ends_with('.') {
        return None;
    }
    let n: f64 = num.parse().ok()?;
    let mul = match unit.trim() {
        "" | "b" => 1.0,
        "k" | "kb" => 1024.0,
        "m" | "mb" => 1024.0 * 1024.0,
        "g" | "gb" => 1024.0 * 1024.0 * 1024.0,
        "t" | "tb" => 1024.0f64.powi(4),
        _ => return None,
    };
    let bytes = n * mul;
    (bytes < i64::MAX as f64).then_some(bytes)
}

fn size_range(value: &str) -> Option<(Option<i64>, Option<i64>)> {
    let (lower, s) = if let Some(rest) = value.strip_prefix(['>', '＞']) {
        (true, rest)
    } else if let Some(rest) = value.strip_prefix(['<', '＜']) {
        (false, rest)
    } else {
        let bytes = byte_count(value.strip_prefix(['=', '＝']).unwrap_or(value))?;
        if bytes.fract() != 0.0 {
            return None;
        }
        return Some((Some(bytes as i64), Some(bytes as i64)));
    };
    let inclusive = s.strip_prefix(['=', '＝']);
    let bytes = byte_count(inclusive.unwrap_or(s))?;
    Some(match (lower, inclusive.is_some()) {
        (true, false) => (Some(bytes.floor() as i64 + 1), None),
        (true, true) => (Some(bytes.ceil() as i64), None),
        (false, false) => (None, Some(bytes.ceil() as i64 - 1)),
        (false, true) => (None, Some(bytes.floor() as i64)),
    })
}

/// YYYY, YYYY-MM or YYYY-MM-DD (also with / or .), local-agnostic UTC days.
/// `end` gives the first second after the period, for exclusive upper bounds.
pub(super) fn parse_date(s: &str, end: bool) -> Option<i64> {
    let parts: Vec<&str> = s.split(['-', '/', '.']).collect();
    if parts[0].len() != 4
        || parts
            .iter()
            .any(|part| !part.bytes().all(|b| b.is_ascii_digit()))
        || parts.iter().skip(1).any(|part| part.len() > 2)
    {
        return None;
    }
    let y: i64 = parts.first()?.parse().ok()?;
    if parts.len() > 3 || !(1970..=2100).contains(&y) {
        return None;
    }
    let m: i64 = parts.get(1).map(|v| v.parse().ok()).unwrap_or(Some(1))?;
    let d: i64 = parts.get(2).map(|v| v.parse().ok()).unwrap_or(Some(1))?;
    let days = match m {
        2 if y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return None,
    };
    if !(1..=days).contains(&d) {
        return None;
    }
    let start = days_from_civil(y, m, d) * 86_400;
    if !end {
        return Some(start);
    }
    Some(match parts.len() {
        1 => days_from_civil(y + 1, 1, 1) * 86_400,
        2 => {
            let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
            days_from_civil(ny, nm, 1) * 86_400
        }
        _ => start + 86_400,
    })
}

/// Howard Hinnant's days-from-civil.
pub(super) fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests;
