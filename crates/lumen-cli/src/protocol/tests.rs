use super::*;
use lumen_core::{Kind, Provider, SearchResponse, SemanticEvidence, SemanticHit, SemanticResponse};
use serde_json::{json, Value};
use std::hint::black_box;
use std::time::Instant;

const HOME: &str = "/Users/demo";

fn file(id: i64) -> FileRecord {
    let parent = "/Users/demo/Work papers/簡報";
    let name = format!("報告 \"plan\" \\ {id}.txt");
    FileRecord {
        id,
        path: format!("{parent}/{name}"),
        name,
        parent: parent.into(),
        ext: "txt".into(),
        kind: Kind::Document,
        size: 12345,
        mtime: 1700000000,
        offline: false,
        cloud: id % 2 == 0,
        provider: (id % 4 == 0).then(|| Provider {
            id: "dropbox".into(),
            name: "Dropbox".into(),
        }),
        snippet: (id % 3 == 0).then(|| "预览\n\t🔎 \"budget\" · 預算".into()),
        snippet_edges: (id % 6 == 0).then_some([Some(true), None]),
        ocr: id % 3 == 0,
    }
}

fn keyword() -> SearchResponse {
    SearchResponse {
        hits: (0..30).map(file).collect(),
        total: 42,
        kind_counts: [("document".to_owned(), 42)].into(),
        result_counts: None,
        took_us: 150,
    }
}

fn meaning() -> SemanticResponse {
    SemanticResponse {
        hits: (0..20)
            .map(|id| SemanticHit {
                file: FileRecord {
                    snippet: None,
                    snippet_edges: None,
                    ocr: false,
                    ..file(id)
                },
                score: 0.75,
                evidence: SemanticEvidence {
                    semantic: 0.8,
                    keyword: 0.6,
                },
            })
            .collect(),
        indexed: 42,
        took_us: 800,
    }
}

fn document(bytes: &[u8]) -> Value {
    assert_eq!(bytes.last(), Some(&b'\n'));
    assert_eq!(bytes.iter().filter(|&&b| b == b'\n').count(), 1);
    serde_json::from_slice(bytes).unwrap()
}

fn compact_line(value: &impl Serialize) -> Vec<u8> {
    let mut bytes = serde_json::to_vec(value).unwrap();
    bytes.push(b'\n');
    bytes
}

#[test]
fn string_fragments_match_serde_across_block_boundaries() {
    // Check every ASCII byte in every lane, in the tail and after a clean block.
    for offset in 0..=32 {
        let prefix = "a".repeat(offset);
        for byte in 0..=127u8 {
            let text = format!("{prefix}{}繁简🔎\u{2028}\u{2029}", char::from(byte));
            let expected = serde_json::to_vec(&text).unwrap();
            let mut encoded = Vec::new();
            write_fragment(&mut encoded, &text).unwrap();
            assert_eq!(encoded, expected[1..expected.len() - 1], "{offset} {byte}");
        }
    }
}

#[test]
fn every_short_escape_pattern_matches_serde() {
    // Check each short string both on its own and after a fully escaped
    // block. The overlapping tail scan must ignore all earlier matches.
    let escapes = b"\"\\\n\t\r\x08\x0c\0\x1f";
    let mut bytes = [b'"'; 2 * BLOCK_BYTES];
    let mut actual = Vec::new();
    let mut expected = Vec::new();
    for len in 0..=BLOCK_BYTES {
        let sample = &mut bytes[..BLOCK_BYTES + len];
        for mask in 0..(1usize << len) {
            for (i, byte) in sample[BLOCK_BYTES..].iter_mut().enumerate() {
                *byte = if mask & (1 << i) == 0 {
                    b'a'
                } else {
                    escapes[i % escapes.len()]
                };
            }
            for start in [BLOCK_BYTES, 0] {
                let text = std::str::from_utf8(&sample[start..]).unwrap();
                actual.clear();
                write_fragment(&mut actual, text).unwrap();
                expected.clear();
                serde_json::to_writer(&mut expected, text).unwrap();
                assert_eq!(actual, expected[1..expected.len() - 1], "{text:?}");
            }
        }
    }
}

#[test]
fn overlapping_blocks_escape_each_byte_once() {
    // Cover every pair of escape positions in short names and partial blocks.
    let mut encoded = Vec::new();
    for len in 2..=3 * BLOCK_BYTES {
        let mut bytes = vec![b'a'; len];
        for left in 0..len {
            bytes[left] = b'"';
            for right in left + 1..len {
                bytes[right] = [b'\\', b'\n', b'\x08', b'\x0c', b'\x1f'][right % 5];
                let text = std::str::from_utf8(&bytes).unwrap();
                let expected = serde_json::to_vec(text).unwrap();
                encoded.clear();
                write_fragment(&mut encoded, text).unwrap();
                assert_eq!(
                    encoded,
                    expected[1..expected.len() - 1],
                    "{len} {left} {right}"
                );
                bytes[right] = b'a';
            }
            bytes[left] = b'a';
        }
    }
}

#[test]
fn single_bytes_between_escapes_survive_block_and_buffer_boundaries() {
    let mut text = String::new();
    for byte in 0x20..=0x7f {
        text.push('"');
        text.push(char::from(byte));
        text.push('\\');
        text.push(',');
    }
    for offset in 0..2 * BLOCK_BYTES {
        let snippet = format!("{}简\n{text}\t繁🔎", "x".repeat(offset));
        let mut response = keyword();
        response.hits[1].snippet = Some(snippet.clone());
        assert_eq!(search_line(&response).unwrap(), compact_line(&response));

        let f = &response.hits[1];
        let bytes = alfred_line(std::iter::once((f, f.snippet.as_deref())), HOME).unwrap();
        assert_eq!(
            document(&bytes)["items"][0]["subtitle"],
            format!("{snippet} · ~/Work papers/簡報")
        );
    }
}

#[test]
fn quotes_and_backslashes_next_to_controls_match_serde() {
    let mut actual = Vec::new();
    for offset in 0..2 * BLOCK_BYTES {
        let mut text = "a".repeat(offset);
        for control in '\0'..='\u{1f}' {
            text.push_str("\\\"");
            text.push(control);
            text.push_str("\"\\檔案");
        }
        actual.clear();
        write_fragment(&mut actual, &text).unwrap();
        let expected = serde_json::to_vec(&text).unwrap();
        assert_eq!(actual, expected[1..expected.len() - 1], "offset {offset}");
    }
}

#[test]
fn fully_escaped_blocks_preserve_prefix_gaps_and_tail() {
    let controls: String = ('\0'..='\u{1f}').collect();
    let run = format!("{controls}\"\\{controls}");
    for offset in 0..2 * BLOCK_BYTES {
        let prefix = format!("前🔎{}\\{}", "x".repeat(offset), "é".repeat(18));
        for gap in 0..=2 * BLOCK_BYTES {
            let mut middle = vec![b'"'; 2 * BLOCK_BYTES];
            if gap < middle.len() {
                middle[gap] = b'/';
            }
            let middle = std::str::from_utf8(&middle).unwrap();
            let text = format!("{prefix}{run}{middle}{run}尾🔎\n");
            let initial = b"subtitle: ";
            let mut actual = initial.to_vec();
            write_fragment(&mut actual, &text).unwrap();
            let expected = serde_json::to_vec(&text).unwrap();
            assert_eq!(&actual[..initial.len()], initial);
            assert_eq!(
                &actual[initial.len()..],
                &expected[1..expected.len() - 1],
                "{offset} {gap}"
            );
        }
    }
}

#[test]
fn sparse_escapes_preserve_multibyte_text_on_both_sides() {
    // Shift two-, three- and four-byte characters through both cut points.
    // A fragment can begin in a buffer already containing part of a subtitle.
    for left in 0..16 {
        for right in 0..16 {
            let prefix = format!("{}{}", "a".repeat(left), "é简🔎".repeat(5));
            let suffix = format!("{}{}", "🔎繁é".repeat(5), "z".repeat(right));
            for middle in ["", "\"", "\\", "\0", "\n中\t", "\r文件摘要與正文🗂️\u{1f}"]
            {
                let text = format!("{prefix}{middle}{suffix}");
                let start = b"prefix: ";
                let mut actual = start.to_vec();
                write_fragment(&mut actual, &text).unwrap();
                let expected = serde_json::to_vec(&text).unwrap();
                assert_eq!(&actual[..start.len()], start);
                assert_eq!(
                    &actual[start.len()..],
                    &expected[1..expected.len() - 1],
                    "{text:?}"
                );
            }
        }
    }
}

#[test]
fn separated_escapes_match_serde_across_utf8_boundaries() {
    // Vary the alignment and spacing of three escapes independently of
    // the clean prefix and suffix. Both gaps may split multibyte characters.
    for left in 0..BLOCK_BYTES {
        for right in 0..BLOCK_BYTES {
            for repeats in [4, 6, 8, 12] {
                let first = "é简🔎".repeat(repeats);
                let second = "🔎繁é".repeat(10);
                let text = format!(
                    "前缀{}\"{first}{}\n{second}\\\u{1f}{}",
                    "a".repeat(left),
                    "b".repeat(right),
                    "後綴".repeat(6)
                );
                let mut actual = Vec::new();
                write_fragment(&mut actual, &text).unwrap();
                let expected = serde_json::to_vec(&text).unwrap();
                assert_eq!(actual, expected[1..expected.len() - 1], "{text:?}");
            }
        }
    }
}

#[test]
fn query_json_preserves_both_response_shapes() {
    fn check(response: &impl Serialize, bytes: Vec<u8>) {
        let pretty = serde_json::to_vec_pretty(response).unwrap();
        assert_eq!(bytes, compact_line(response));
        assert_eq!(
            document(&bytes),
            serde_json::from_slice::<Value>(&pretty).unwrap()
        );
        assert!(bytes.len() < pretty.len());
    }
    let search = keyword();
    check(&search, search_line(&search).unwrap());
    let ask = meaning();
    check(&ask, ask_line(&ask).unwrap());
}

#[test]
fn query_json_matches_serde_for_sparse_records_and_numeric_limits() {
    let mut search = keyword();
    let mut ask = meaning();
    search.hits.clear();
    search.total = 0;
    search.kind_counts.clear();
    ask.hits.clear();
    assert_eq!(search_line(&search).unwrap(), compact_line(&search));
    assert_eq!(ask_line(&ask).unwrap(), compact_line(&ask));

    for (i, kind) in Kind::ALL.into_iter().enumerate() {
        let mut f = file(i as i64);
        f.kind = kind;
        f.ext = "a\"\0\\b".into();
        f.size = i64::MAX;
        f.mtime = i64::MIN;
        f.offline = i % 2 == 0;
        f.cloud = i % 4 < 2;
        f.snippet = (i % 2 == 0).then(String::new);
        f.ocr = i % 3 == 1;
        search.hits.push(f.clone());
        ask.hits.push(SemanticHit {
            file: f,
            score: [-0.0, f32::NAN, f32::INFINITY, f32::MAX][i % 4],
            evidence: SemanticEvidence {
                semantic: f32::MIN_POSITIVE,
                keyword: f32::NEG_INFINITY,
            },
        });
    }
    search.took_us = u64::MAX;
    search.total = i64::MAX;
    search.kind_counts = [("a\n\"".into(), 1), ("文檔".into(), i64::MAX)].into();
    ask.indexed = i64::MAX;
    ask.took_us = u64::MAX;
    assert_eq!(search_line(&search).unwrap(), compact_line(&search));
    assert_eq!(ask_line(&ask).unwrap(), compact_line(&ask));
}

#[test]
fn ask_evidence_matches_serde_for_distinct_float_encodings() {
    let values = [
        0.0,
        -0.0,
        f32::from_bits(1),
        -f32::MIN_POSITIVE,
        0.3,
        0.92,
        f32::from_bits(1.0f32.to_bits() - 1),
        1.0,
        f32::MAX,
        f32::NEG_INFINITY,
        f32::INFINITY,
        f32::NAN,
    ];
    let mut ask = meaning();
    for &keyword in &values {
        for (i, hit) in ask.hits.iter_mut().enumerate() {
            hit.score = values[(i + 1) % values.len()];
            hit.evidence.semantic = values[i % values.len()];
            hit.evidence.keyword = keyword;
        }
        assert_eq!(ask_line(&ask).unwrap(), compact_line(&ask));
    }
}

#[test]
fn display_name_and_literal_disk_path_remain_independent() {
    let mut search = keyword();
    search.hits.truncate(3);
    for (f, (path, name)) in search.hits.iter_mut().zip([
        ("/Cafe\u{301}/e\u{301}.txt", "é.txt"),
        ("/.晚報 \"A\".txt.icloud", "晚報 \"A\".txt"),
        ("/\"prefix\\\n/name\t.txt", "name\t.txt"),
    ]) {
        f.path = path.into();
        f.name = name.into();
        f.parent = "/Café".into();
    }
    assert_eq!(search_line(&search).unwrap(), compact_line(&search));
    let bytes = alfred_line(search.hits.iter().map(|f| (f, None)), HOME).unwrap();
    let response = document(&bytes);
    for (i, f) in search.hits.iter().enumerate() {
        let item = &response["items"][i];
        assert_eq!(item["arg"], f.path);
        assert_eq!(item["title"], f.name);
        assert_eq!(item["quicklookurl"], f.path);
    }
}

#[test]
fn json_parent_reuse_requires_exact_path_components() {
    let long = "/文檔\n\"draft\"\\\u{1f}🗂️".repeat(100);
    let cases = [
        (long.as_str(), format!("{long}/a\"\n.txt"), "a\"\n.txt"),
        ("/work", "/work/sub/a".into(), "a"),
        ("/work", "/work-a".into(), "a"),
        ("/work", "/Work/a".into(), "a"),
        ("/Café", "/Cafe\u{301}/a".into(), "a"),
        ("/work", "/work/.a.icloud".into(), "a"),
        ("/work", "/work/".into(), ""),
        ("/", "/a".into(), "a"),
        ("", "/a".into(), "a"),
        ("", "a".into(), "a"),
        ("", "".into(), ""),
    ];
    let mut search = keyword();
    let mut ask = meaning();
    search.hits.truncate(cases.len());
    ask.hits.truncate(cases.len());
    for (i, (parent, path, name)) in cases.into_iter().enumerate() {
        let record = &mut search.hits[i];
        record.parent = parent.into();
        record.path = path;
        record.name = name.into();
        ask.hits[i].file = record.clone();
    }
    assert_eq!(search_line(&search).unwrap(), compact_line(&search));
    assert_eq!(ask_line(&ask).unwrap(), compact_line(&ask));
}

#[test]
fn alfred_preserves_actions_order_and_escaped_subtitles() {
    let files = [file(0), file(1), file(2)];
    let bytes = alfred_line(files.iter().map(|f| (f, f.snippet.as_deref())), HOME).unwrap();
    let items: Vec<_> = files
        .iter()
        .zip([
            "☁ Dropbox · 预览\n\t🔎 \"budget\" · 預算 · ~/Work papers/簡報",
            "~/Work papers/簡報",
            "☁ iCloud · ~/Work papers/簡報",
        ])
        .map(|(f, subtitle)| {
            json!({
                "arg": f.path,
                "icon": { "path": f.path, "type": "fileicon" },
                "mods": { "cmd": { "arg": f.path, "subtitle": "Reveal in Finder" } },
                "quicklookurl": f.path, "subtitle": subtitle, "title": f.name, "type": "file",
            })
        })
        .collect();
    let expected = json!({ "items": items, "skipknowledge": true });
    assert_eq!(bytes, compact_line(&expected));
    assert_eq!(document(&bytes), expected);

    // Meaning search never forwards a snippet in Alfred, even if a record carries one.
    let bytes = alfred_line(std::iter::once((&files[0], None)), "").unwrap();
    assert_eq!(
        document(&bytes)["items"][0]["subtitle"],
        "☁ Dropbox · /Users/demo/Work papers/簡報"
    );
}

#[test]
fn alfred_escaped_paths_survive_growth_and_subtitles_reset() {
    let controls: String = ('\0'..='\u{1f}').collect();
    let name = format!("{controls}\"\\🔎").repeat(32);
    let mut first = file(0);
    first.name = name.clone();
    first.parent = format!("{HOME}/報告\n");
    first.path = format!("{}/{name}", first.parent);
    first.provider.as_mut().unwrap().name = "A\\B\"".into();
    first.snippet = Some(name.clone());
    let second = file(1);
    let hits = [(&first, first.snippet.as_deref()), (&second, None)];
    let bytes = alfred_line(hits.into_iter(), HOME).unwrap();
    let response = document(&bytes);
    let items = &response["items"];
    let item = &items[0];
    for path in [
        &item["arg"],
        &item["icon"]["path"],
        &item["mods"]["cmd"]["arg"],
        &item["quicklookurl"],
    ] {
        assert_eq!(path, &first.path);
    }
    assert_eq!(item["title"], name);
    assert_eq!(item["subtitle"], format!("☁ A\\B\" · {name} · ~/報告\n"));
    assert_eq!(items[1]["arg"], second.path);
    assert_eq!(items[1]["subtitle"], "~/Work papers/簡報");

    let mut search = keyword();
    search.hits = vec![first, second];
    assert_eq!(search_line(&search).unwrap(), compact_line(&search));
}

#[test]
fn alfred_parent_reuse_respects_disk_spelling_and_home_escapes() {
    let suffix = "/文檔\n\"draft\"\\\u{1f}🗂️".repeat(48);
    for home in [HOME, "/用戶/歷史", "/home/a\\b\"c\n\u{1f}"] {
        let mut exact = file(1);
        exact.parent = format!("{home}{suffix}");
        exact.path = format!("{}/{}", exact.parent, exact.name);
        let mut other = exact.clone();
        other.parent = format!("{home}/different{suffix}");
        let mut placeholder = exact.clone();
        placeholder.path = format!("{}/.{}.icloud", exact.parent, exact.name);
        let files = [&exact, &other, &placeholder];
        let bytes = alfred_line(files.iter().map(|&f| (f, None)), &format!("{home}/")).unwrap();
        let doc = document(&bytes);
        for (i, file) in files.iter().enumerate() {
            let item = &doc["items"][i];
            assert_eq!(item["arg"], file.path);
            assert_eq!(item["title"], file.name);
            assert_eq!(item["subtitle"], format!("~{}", &file.parent[home.len()..]));
        }
        let bytes = alfred_line(std::iter::once((&exact, None)), "/other").unwrap();
        assert_eq!(document(&bytes)["items"][0]["subtitle"], exact.parent);
    }
}

#[test]
fn home_becomes_tilde_only_as_a_prefix() {
    let tilde = |path: &str, home: &str| {
        let mut local = file(1);
        local.parent = path.to_owned();
        let bytes = alfred_line(std::iter::once((&local, None)), home).unwrap();
        document(&bytes)["items"][0]["subtitle"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    assert_eq!(tilde("/Users/a/Documents", "/Users/a"), "~/Documents");
    assert_eq!(tilde("/Users/a", "/Users/a/"), "~");
    assert_eq!(tilde("/Users/ab/x", "/Users/a"), "/Users/ab/x");
    assert_eq!(
        tilde("/Volumes/Users/a/x", "/Users/a"),
        "/Volumes/Users/a/x"
    );
    assert_eq!(tilde("/Users/a/x", ""), "/Users/a/x");
    assert_eq!(tilde("/Users/a/x", "/"), "/Users/a/x");
}

/// Measure fixed responses only. Exclude database, model, environment and pipe I/O.
#[test]
#[ignore = "short release-mode CLI protocol benchmark"]
fn protocol_throughput() {
    fn measure(label: &str, encode: impl Fn() -> Vec<u8>) {
        const N: usize = 100;
        let first = encode();
        document(&first);
        let mut samples = [0; 7];
        for elapsed in &mut samples {
            let start = Instant::now();
            for _ in 0..N {
                black_box(encode());
            }
            *elapsed = start.elapsed().as_nanos();
        }
        samples.sort_unstable();
        eprintln!(
            "{label} bytes={} responses/s={:.0}",
            first.len(),
            N as f64 * 1e9 / samples[samples.len() / 2] as f64
        );
    }
    let search = keyword();
    let ask = meaning();
    measure("search-json", || search_line(&search).unwrap());
    measure("ask-json", || ask_line(&ask).unwrap());
    measure("search-alfred", || {
        alfred_line(search.hits.iter().map(|f| (f, f.snippet.as_deref())), HOME).unwrap()
    });
    measure("ask-alfred", || {
        alfred_line(ask.hits.iter().map(|h| (&h.file, None)), HOME).unwrap()
    });

    // Include distinct similarities, both with and without keyword matches.
    let mut varied = meaning();
    for (label, keywords) in [
        ("ask-mixed-json", &[1.0, 0.92, 0.6, 0.3, 0.0][..]),
        ("ask-no-keyword-json", &[0.0][..]),
    ] {
        for (i, hit) in varied.hits.iter_mut().enumerate() {
            let semantic = 0.9137 - i as f32 * 0.01731;
            let keyword = keywords[i % keywords.len()];
            hit.evidence = SemanticEvidence { semantic, keyword };
            hit.score = semantic * 0.75 + keyword * 0.25;
        }
        assert_eq!(ask_line(&varied).unwrap(), compact_line(&varied));
        measure(label, || ask_line(&varied).unwrap());
    }

    let mut excerpts = keyword();
    for f in &mut excerpts.hits {
        let text = "正文 🗂️ 片段".repeat(24);
        f.snippet = Some(if f.id % 2 == 0 {
            format!("first word\n{text}")
        } else {
            format!("{text}\nlast word")
        });
    }
    assert_eq!(search_line(&excerpts).unwrap(), compact_line(&excerpts));
    measure("excerpts-json", || search_line(&excerpts).unwrap());
    measure("excerpts-alfred", || {
        alfred_line(
            excerpts.hits.iter().map(|f| (f, f.snippet.as_deref())),
            HOME,
        )
        .unwrap()
    });

    for f in &mut excerpts.hits {
        f.snippet = Some(format!("開始：\n{}\n完。", "正文與預算數字📁".repeat(9)));
    }
    assert_eq!(search_line(&excerpts).unwrap(), compact_line(&excerpts));
    measure("gaps-json", || search_line(&excerpts).unwrap());
    measure("gaps-alfred", || {
        alfred_line(
            excerpts.hits.iter().map(|f| (f, f.snippet.as_deref())),
            HOME,
        )
        .unwrap()
    });

    for f in &mut excerpts.hits {
        f.snippet = Some(format!(
            "{}\t{}\n{}\r{}",
            "file".repeat(45),
            "💡".repeat(61),
            "文件".repeat(24),
            "chapter".repeat(27),
        ));
    }
    assert_eq!(search_line(&excerpts).unwrap(), compact_line(&excerpts));
    measure("multi-json", || search_line(&excerpts).unwrap());
    measure("multi-alfred", || {
        alfred_line(
            excerpts.hits.iter().map(|f| (f, f.snippet.as_deref())),
            HOME,
        )
        .unwrap()
    });

    for (json, alfred, text) in [
        ("quotes-json", "quotes-alfred", "x\"".repeat(300)),
        (
            "csv-json",
            "csv-alfred",
            "\"a\",\"b\",\"c\",\"報告\",\"計画\"\r\n".repeat(10),
        ),
        ("dense-json", "dense-alfred", "\"".repeat(400)),
        (
            "slashes-json",
            "slashes-alfred",
            r#"C:\Users\demo\docs\work\file"#.repeat(16),
        ),
        ("lines-json", "lines-alfred", "a\nb\tc\r".repeat(80)),
        (
            "controls-json",
            "controls-alfred",
            "\0\u{1f}\u{b}\u{2}".repeat(64),
        ),
        (
            "mixed-controls-json",
            "mixed-controls-alfred",
            format!("前🔎{}尾", "\0\"\n\\\u{1f}\t\r\u{b}".repeat(32)),
        ),
        (
            "spaced-controls-json",
            "spaced-controls-alfred",
            "line\u{1b}[0m\0".repeat(32),
        ),
    ] {
        for f in &mut excerpts.hits {
            f.snippet = Some(text.clone());
        }
        assert_eq!(search_line(&excerpts).unwrap(), compact_line(&excerpts));
        measure(json, || search_line(&excerpts).unwrap());
        measure(alfred, || {
            alfred_line(
                excerpts.hits.iter().map(|f| (f, f.snippet.as_deref())),
                HOME,
            )
            .unwrap()
        });
    }

    let mut plain = keyword();
    for f in &mut plain.hits {
        f.name = format!("plan-{}.txt", f.id);
        f.parent = format!("{HOME}/Documents");
        f.path = format!("{}/{}", f.parent, f.name);
        f.snippet = None;
        f.ocr = false;
        f.cloud = false;
        f.provider = None;
    }
    assert_eq!(search_line(&plain).unwrap(), compact_line(&plain));
    measure("plain-json", || search_line(&plain).unwrap());
    measure("plain-alfred", || {
        alfred_line(plain.hits.iter().map(|f| (f, None)), HOME).unwrap()
    });

    for f in &mut plain.hits {
        f.parent = format!("{HOME}/{}{}", "簡報\n\"2026\"/draft/".repeat(8), f.id);
        f.path = format!("{}/{}", f.parent, f.name);
    }
    assert_eq!(search_line(&plain).unwrap(), compact_line(&plain));
    measure("escaped-parent-json", || search_line(&plain).unwrap());
    measure("escaped-parent-alfred", || {
        alfred_line(plain.hits.iter().map(|f| (f, None)), HOME).unwrap()
    });

    for f in &mut plain.hits {
        f.parent = format!(
            "{HOME}/Archive/報告 \"Budget\" 2025/{}/Folder {}/Q1 \\ Q2/{}",
            "簡歷/".repeat(13),
            f.id,
            "最後版本/".repeat(5)
        );
        f.path = format!("{}/{}", f.parent, f.name);
    }
    assert_eq!(search_line(&plain).unwrap(), compact_line(&plain));
    measure("folders-json", || search_line(&plain).unwrap());
    measure("folders-alfred", || {
        alfred_line(plain.hits.iter().map(|f| (f, None)), HOME).unwrap()
    });
}
