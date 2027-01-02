//! Explicit boolean groups in keyword and saved searches. Keep in sync with
//! app/ui/query-expression.js. Values are bound parameters, never SQL syntax.
use super::super::{build_where, Parsed, Result, TextMatch, Value};
use rusqlite::{Connection, OpenFlags};
use std::{path::Path, sync::OnceLock};

type Checked<T> = std::result::Result<T, &'static str>;

#[derive(Debug, PartialEq)]
pub(in crate::search) enum Expression {
    Invalid,
    Filter(Box<Parsed>),
    Tag(String, OnceLock<String>),
    Group(&'static str, Vec<Expression>),
}

pub(in crate::search) fn recognizes(text: &str) -> bool {
    let text = text.trim_start();
    if !text.contains(['(', ':']) {
        return false;
    }
    let lower = text.to_ascii_lowercase();
    let fields = [
        "name:", "ext:", "size:", "date:", "after:", "before:", "tag:", "content:", "word:",
    ];
    let field = |s: &str| fields.iter().any(|f| s.starts_with(f));
    if ["and", "or", "not"].iter().any(|op| {
        lower
            .strip_prefix(op)
            .is_some_and(|s| s.trim_start().starts_with('('))
    }) || fields[6..].iter().any(|k| lower.starts_with(k))
        || lower.starts_with('(') && field(lower.trim_start_matches('(').trim_start())
        || lower
            .strip_prefix("not")
            .filter(|s| s.starts_with(char::is_whitespace))
            .is_some_and(|s| field(s.trim_start()))
    {
        return true;
    }
    if !field(&lower) {
        return false;
    }
    if lower.contains(r#"\""#) || lower.contains(r"\\") {
        return true;
    }
    let mut quote = false;
    for (i, c) in lower.char_indices() {
        if c == '"' {
            quote = !quote;
        }
        if c.is_whitespace() && !quote {
            let tail = &lower[i + c.len_utf8()..];
            if fields[6..].iter().any(|k| tail.starts_with(k))
                || ["and", "or", "not"].iter().any(|op| {
                    tail.strip_prefix(op)
                        .is_some_and(|s| s.starts_with(char::is_whitespace))
                })
            {
                return true;
            }
        }
    }
    false
}

pub(in crate::search) fn parse(text: &str, now: i64) -> Checked<Expression> {
    if text.chars().count() > 2000 {
        return Err("limits");
    }
    let mut parser = Parser {
        rest: text,
        now,
        nodes: 0,
    };
    let result = parser.any(0)?;
    if !parser.rest.trim().is_empty() {
        return Err("syntax");
    }
    Ok(result)
}

struct Parser<'a> {
    rest: &'a str,
    now: i64,
    nodes: usize,
}
impl Parser<'_> {
    fn take(&mut self, c: char) -> bool {
        self.rest = self.rest.trim_start();
        if let Some(next) = self.rest.strip_prefix(c) {
            self.rest = next;
            return true;
        }
        false
    }
    fn operator(&mut self, op: &str) -> bool {
        self.rest = self.rest.trim_start();
        if self
            .rest
            .get(..op.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(op))
        {
            let tail = &self.rest[op.len()..];
            if tail.is_empty() || tail.starts_with(char::is_whitespace) || tail.starts_with('(') {
                self.rest = tail;
                return true;
            }
        }
        false
    }
    fn any(&mut self, depth: usize) -> Checked<Expression> {
        let mut items = vec![self.all(depth)?];
        while self.operator("OR") {
            items.push(self.all(depth)?);
        }
        Ok(group("OR", items))
    }
    fn all(&mut self, depth: usize) -> Checked<Expression> {
        let mut items = vec![self.atom(depth)?];
        loop {
            self.rest = self.rest.trim_start();
            let rest = self.rest;
            if rest.is_empty() || rest.starts_with([',', ')']) || self.operator("OR") {
                self.rest = rest;
                break;
            }
            self.operator("AND");
            items.push(self.atom(depth)?);
        }
        Ok(group("AND", items))
    }
    fn atom(&mut self, depth: usize) -> Checked<Expression> {
        self.nodes += 1;
        if self.nodes > 64 || depth > 12 {
            return Err("limits");
        }
        for op in ["NOT", "AND", "OR"] {
            if !self.operator(op) {
                continue;
            }
            if !self.take('(') {
                if op != "NOT" {
                    return Err("syntax");
                }
                return Ok(Expression::Group(op, vec![self.atom(depth + 1)?]));
            }
            if self.take(')') {
                return Err("empty");
            }
            let mut children = vec![self.any(depth + 1)?];
            while self.take(',') {
                children.push(self.any(depth + 1)?);
            }
            if !self.take(')') {
                return Err("syntax");
            }
            return Ok(Expression::Group(op, children));
        }
        if self.take('(') {
            let child = self.any(depth + 1)?;
            if !self.take(')') {
                return Err("syntax");
            }
            return Ok(child);
        }
        let delimiter = |c: char| c.is_whitespace() || "(),\":".contains(c);
        let end = self.rest.find(delimiter).unwrap_or(self.rest.len());
        let field = if self.rest[end..].starts_with(':') {
            let key = self.rest[..end].to_ascii_lowercase();
            self.rest = self.rest[end + 1..].trim_start();
            key
        } else {
            "word".into()
        };
        let value = if self.take('"') {
            let mut value = String::new();
            let mut chars = self.rest.chars();
            loop {
                match chars.next().ok_or("quotes")? {
                    '"' => break,
                    '\\' => match chars.next() {
                        Some(c @ ('"' | '\\')) => value.push(c),
                        _ => return Err("quotes"),
                    },
                    c => value.push(c),
                }
            }
            self.rest = chars.as_str();
            value
        } else {
            let end = self.rest.find(delimiter).unwrap_or(self.rest.len());
            let raw = &self.rest[..end];
            self.rest = &self.rest[end..];
            raw.to_owned()
        };
        if !self.rest.is_empty()
            && !self.rest.starts_with([',', ')'])
            && !self.rest.starts_with(char::is_whitespace)
        {
            return Err("syntax");
        }
        if value.trim().is_empty() || value.chars().any(char::is_control) {
            return Err("missing_value");
        }
        let mut p = Parsed::default();
        match field.as_str() {
            "tag" => {
                if value.trim().chars().count() > 64 || value.contains([',', '，']) {
                    return Err("badTag");
                }
                return Ok(Expression::Tag(value.trim().to_owned(), OnceLock::new()));
            }
            "word" | "content" => {
                p.terms.push(crate::nfc(&value).into_owned());
                if field == "content" {
                    p.text_match = Some(TextMatch::default());
                }
            }
            "name" | "ext" | "size" | "date" | "before" | "after" => {
                super::apply(&mut p, &format!("{field}:{}", crate::nfc(&value)), self.now)?;
            }
            _ => return Err("unknown_key"),
        }
        Ok(Expression::Filter(Box::new(p)))
    }
}

fn group(op: &'static str, mut items: Vec<Expression>) -> Expression {
    if items.len() == 1 {
        items.pop().unwrap()
    } else {
        Expression::Group(op, items)
    }
}

// The annotation database belongs to the app, beside index.db. Never
// create it on lookup, touch annotated files or follow a symlink.
fn paths(conn: &Connection, tag: &str) -> Result<String> {
    let Some(dir) = conn
        .path()
        .filter(|p| !p.is_empty())
        .and_then(|p| Path::new(p).parent())
    else {
        return Ok("[]".into());
    };
    let db = dir.join("file-tags.sqlite3");
    if !db.try_exists()? {
        return Ok("[]".into());
    }
    let db = Connection::open_with_flags(
        db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    Ok(db.query_row(
        "SELECT json_group_array(path) FROM tags WHERE tag=?",
        [tag],
        |r| r.get(0),
    )?)
}

impl Expression {
    pub(in crate::search) fn sql(
        &self,
        conn: &Connection,
        content: bool,
        args: &mut Vec<Value>,
    ) -> Result<String> {
        Ok(match self {
            Self::Invalid => "0".into(),
            Self::Tag(tag, snapshot) => {
                // The page and the facet pass must use the same paths.
                if snapshot.get().is_none() {
                    let _ = snapshot.set(paths(conn, tag)?);
                }
                args.push(Value::Text(snapshot.get().unwrap().clone()));
                "f.path IN (SELECT value FROM json_each(?))".into()
            }
            Self::Filter(filter) => {
                let part = build_where(conn, filter, &[], true, content)?;
                args.extend(part.args);
                format!("({})", part.sql.join(" AND "))
            }
            Self::Group(op, items) => {
                let clauses = items
                    .iter()
                    .map(|e| e.sql(conn, content, args))
                    .collect::<Result<Vec<_>>>()?;
                let join = if *op == "OR" { " OR " } else { " AND " };
                let negate = if *op == "NOT" { "NOT " } else { "" };
                format!("({negate}({}))", clauses.join(join))
            }
        })
    }
}

#[cfg(test)]
mod tests;
