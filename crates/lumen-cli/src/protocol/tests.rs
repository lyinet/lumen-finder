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
        ocr: id % 3 == 0,
    }
}

fn keyword() -> SearchResponse {
    SearchResponse {
        hits: (0..30).map(file).collect(),
        total: 42,
        kind_counts: [("document".to_owned(), 42)].into(),
        took_us: 150,
    }
}

fn meaning() -> SemanticResponse {
    SemanticResponse {
        hits: (0..20)
            .map(|id| SemanticHit {
                file: FileRecord {
                    snippet: None,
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

#[test]
fn query_json_preserves_both_response_shapes() {
    fn check(response: &impl Serialize) {
        let pretty = serde_json::to_vec_pretty(response).unwrap();
        let bytes = json_line(response).unwrap();
        assert_eq!(
            document(&bytes),
            serde_json::from_slice::<Value>(&pretty).unwrap()
        );
        assert!(bytes.len() < pretty.len());
    }
    check(&keyword());
    check(&meaning());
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
                "type": "file", "title": f.name, "subtitle": subtitle,
                "arg": f.path, "quicklookurl": f.path,
                "icon": { "type": "fileicon", "path": f.path },
                "mods": { "cmd": { "arg": f.path, "subtitle": "Reveal in Finder" } },
            })
        })
        .collect();
    assert_eq!(
        document(&bytes),
        json!({ "items": items, "skipknowledge": true })
    );

    // Meaning search never forwards a snippet, even if a record carries one.
    let bytes = alfred_line(std::iter::once((&files[0], None)), "").unwrap();
    assert_eq!(
        document(&bytes)["items"][0]["subtitle"],
        "☁ Dropbox · /Users/demo/Work papers/簡報"
    );
}

#[test]
fn home_becomes_tilde_only_as_a_prefix() {
    let tilde = |path: &str, home: &str| subtitle(path, home, None, None);
    assert_eq!(tilde("/Users/a/Documents", "/Users/a"), "~/Documents");
    assert_eq!(tilde("/Users/a", "/Users/a/"), "~");
    assert_eq!(tilde("/Users/ab/x", "/Users/a"), "/Users/ab/x");
    assert_eq!(
        tilde("/Volumes/Users/a/x", "/Users/a"),
        "/Volumes/Users/a/x"
    );
    assert_eq!(tilde("/Users/a/x", ""), "/Users/a/x");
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
    measure("search-json", || json_line(&search).unwrap());
    measure("ask-json", || json_line(&ask).unwrap());
    measure("search-alfred", || {
        alfred_line(search.hits.iter().map(|f| (f, f.snippet.as_deref())), HOME).unwrap()
    });
    measure("ask-alfred", || {
        alfred_line(ask.hits.iter().map(|h| (&h.file, None)), HOME).unwrap()
    });
}
