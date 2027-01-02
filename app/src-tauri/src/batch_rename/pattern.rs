//! Match only the original stems. This command cannot create a review or
//! move files. The normal filesystem verifier still checks every final name.
use regex::RegexBuilder;

// Normalize numeric references before replace_all so "$1_final" is capture
// one followed by "_final". Reject typos even if no stem matches the pattern.
fn expansion(text: &str, captures: usize) -> Result<String, &'static str> {
    let mut out = String::new();
    let mut rest = text;
    while let Some((literal, tail)) = rest.split_once('$') {
        out.push_str(literal);
        if let Some(next) = tail.strip_prefix('$') {
            out.push_str("$$");
            rest = next;
        } else {
            let end = tail.bytes().take_while(u8::is_ascii_digit).count();
            let index = tail[..end].parse::<usize>().map_err(|_| "badCapture")?;
            if index >= captures {
                return Err("badCapture");
            }
            out.push_str(&format!("${{{index}}}"));
            rest = &tail[end..];
        }
    }
    out.push_str(rest);
    Ok(out)
}

pub fn replace_stems(
    stems: Vec<String>,
    find: &str,
    replacement: &str,
) -> Result<Vec<String>, &'static str> {
    if find.is_empty() || find.len() > 1024 || replacement.len() > 1024 {
        return Err("badRegex");
    }
    let pattern = RegexBuilder::new(find)
        .size_limit(512 * 1024)
        .build()
        .map_err(|_| "badRegex")?;
    let replacement = expansion(replacement, pattern.captures_len())?;
    Ok(stems
        .into_iter()
        .map(|stem| {
            pattern
                .replace_all(&stem, replacement.as_str())
                .into_owned()
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rename_regex_expands_all_matches_and_keeps_unmatched_text() {
        let names = replace_stems(
            vec!["图12-a3".into(), "other".into()],
            r"(\p{L})([0-9]+)",
            "$2_$1-$$-$0",
        )
        .unwrap();
        assert_eq!(names, ["12_图-$-图12-3_a-$-a3", "other"]);
        let names = replace_stems(vec!["ab".into()], r"^|$", "_").unwrap();
        assert_eq!(names, ["_ab_"]);
    }

    #[test]
    fn rename_regex_rejects_invalid_rules_before_review() {
        for find in ["", "[", "(?=abc)", r"(\w{100000})"] {
            assert_eq!(replace_stems(vec![], find, ""), Err("badRegex"));
        }
        for replacement in ["$2", "$x", "$", "$9999999999999999999999"] {
            assert_eq!(
                replace_stems(vec!["other".into()], "(a)", replacement),
                Err("badCapture")
            );
        }
    }
}
