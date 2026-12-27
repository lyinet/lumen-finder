//! The `lumen` binary's machine-readable output.

use std::path::PathBuf;
use std::process::Command;

fn scratch(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("lumen-cli-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(d.join("home")).unwrap();
    d
}

fn lumen(args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_lumen")).args(args).env_remove("LUMEN_HELPER").output().unwrap()
}

#[test]
fn scan_json_is_one_document() {
    // With content search on (the default), `scan --json` printed the scan
    // report and then the reading report: two JSON documents, which no
    // parser reads as one.
    let d = scratch("scan");
    std::fs::write(d.join("home/notes.txt"), b"hello world").unwrap();
    let db = d.join("i.db");
    let out = lumen(&["--db", db.to_str().unwrap(), "--json", "scan", d.join("home").to_str().unwrap()]);
    assert!(out.status.success());
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).expect("one JSON document");
    assert_eq!(v["files"], 1);
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn alfred_gets_an_item_not_an_error() {
    // Alfred shows a Script Filter's JSON only; an error left the list blank.
    let d = scratch("alfred");
    let db = d.join("i.db");
    let out = Command::new(env!("CARGO_BIN_EXE_lumen"))
        .args(["--db", db.to_str().unwrap(), "--alfred", "ask", "snow"])
        .env("HOME", d.join("home"))
        .env("XDG_DATA_HOME", d.join("data"))
        .env("LUMEN_HELPER", d.join("no-such-helper"))
        .output()
        .unwrap();
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).expect("Alfred JSON");
    assert_eq!(v["items"][0]["valid"], false);
    assert_eq!(v["items"][0]["title"], "Lumen search failed");
    assert!(v["items"][0]["subtitle"].as_str().unwrap().starts_with("lumen: "));
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn version_is_available_without_opening_an_index() {
    let d = scratch("version");
    let db = d.join("sub/i.db");
    let out = Command::new(env!("CARGO_BIN_EXE_lumen"))
        .args(["--db", db.to_str().unwrap(), "--version"])
        .output()
        .unwrap();
    assert!(out.status.success());
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), format!("lumen {}", env!("CARGO_PKG_VERSION")));
    assert!(!db.exists());
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn help_does_not_create_an_index() {
    let d = scratch("help");
    let db = d.join("sub/i.db");
    let out = lumen(&["--db", db.to_str().unwrap()]);
    assert!(out.status.success());
    assert!(!db.exists());
    let _ = std::fs::remove_dir_all(&d);
}

fn count(db: &std::path::Path) -> i64 {
    let out = lumen(&["--db", db.to_str().unwrap(), "--json", "stats"]);
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    v["kinds"].as_array().unwrap().iter().map(|k| k["files"].as_i64().unwrap()).sum()
}

#[test]
fn scanning_a_mistyped_folder_does_not_empty_the_index() {
    // `lumen scan ~/Documnets` scanned no roots and then deleted every row
    // not seen, emptying the index the app shares.
    let d = scratch("typo");
    std::fs::write(d.join("home/notes.txt"), b"hello").unwrap();
    let db = d.join("i.db");
    assert!(lumen(&["--db", db.to_str().unwrap(), "scan", d.join("home").to_str().unwrap()]).status.success());
    assert_eq!(count(&db), 1);
    let out = lumen(&["--db", db.to_str().unwrap(), "scan", d.join("hmoe").to_str().unwrap()]);
    assert!(!out.status.success(), "a missing folder is an error");
    assert_eq!(count(&db), 1);
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn relative_roots_are_stored_as_full_paths() {
    // `lumen scan .` stored "./notes.txt": the app could not open or reveal
    // it, and a later scan of the full path listed every file twice.
    let d = scratch("rel");
    std::fs::write(d.join("home/notes.txt"), b"hello").unwrap();
    let db = d.join("i.db");
    let out = Command::new(env!("CARGO_BIN_EXE_lumen"))
        .args(["--db", db.to_str().unwrap(), "scan", "."])
        .current_dir(d.join("home"))
        .output()
        .unwrap();
    assert!(out.status.success());
    let out = lumen(&["--db", db.to_str().unwrap(), "--json", "search", "notes"]);
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    let path = v["hits"][0]["path"].as_str().unwrap().to_string();
    assert!(std::path::Path::new(&path).is_absolute(), "{path}");
    assert!(std::path::Path::new(&path).exists(), "{path}");
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn unknown_command_fails() {
    // `lumen serch x` printed the usage and exited 0: scripts saw success.
    let d = scratch("unknown");
    let out = lumen(&["--db", d.join("i.db").to_str().unwrap(), "serch", "x"]);
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("lumen scan"));
    assert!(lumen(&["help"]).status.success());
    assert!(lumen(&["--help"]).status.success());
    assert!(lumen(&[]).status.success());
    let _ = std::fs::remove_dir_all(&d);
}

#[cfg(unix)]
#[test]
fn a_non_utf8_argument_does_not_panic() {
    use std::os::unix::ffi::OsStrExt;
    let d = scratch("bytes");
    let out = Command::new(env!("CARGO_BIN_EXE_lumen"))
        .arg("--db")
        .arg(d.join("i.db"))
        .arg("search")
        .arg(std::ffi::OsStr::from_bytes(b"caf\xff"))
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let _ = std::fs::remove_dir_all(&d);
}

#[cfg(unix)]
#[test]
fn a_closed_pipe_ends_quietly() {
    // `lumen search x | head -1`: the reader goes away and the next line
    // printed used to panic with "failed printing to stdout: Broken pipe".
    use std::os::unix::process::ExitStatusExt;
    use std::process::Stdio;
    let d = scratch("pipe");
    for i in 0..40 {
        std::fs::write(d.join(format!("home/report-{i}.txt")), b"x").unwrap();
    }
    let db = d.join("i.db");
    assert!(lumen(&["--db", db.to_str().unwrap(), "scan", d.join("home").to_str().unwrap()]).status.success());
    for _ in 0..3 {
        let mut child = Command::new(env!("CARGO_BIN_EXE_lumen"))
            .args(["--db", db.to_str().unwrap(), "search", "report"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        drop(child.stdout.take()); // the reader is gone before the first line
        let out = child.wait_with_output().unwrap();
        let err = String::from_utf8_lossy(&out.stderr);
        assert!(!err.contains("panicked") && !err.contains("Broken pipe"), "{err}");
        // Ended by SIGPIPE (the shell reports 141), or done before it noticed.
        assert!(out.status.success() || out.status.signal() == Some(13), "{:?}", out.status);
    }
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn search_ignores_accents_and_tells_the_cloud_service() {
    let d = scratch("accents");
    std::fs::create_dir_all(d.join("home/Dropbox")).unwrap();
    std::fs::write(d.join("home/R\u{e9}sum\u{e9}.pdf"), b"x").unwrap();
    std::fs::write(d.join("home/Dropbox/plan.pdf"), b"x").unwrap();
    let db = d.join("i.db");
    assert!(lumen(&["--db", db.to_str().unwrap(), "scan", d.join("home").to_str().unwrap()]).status.success());
    let out = lumen(&["--db", db.to_str().unwrap(), "--json", "search", "resume"]);
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(v["hits"][0]["name"], "R\u{e9}sum\u{e9}.pdf");
    // ~/Dropbox is Dropbox's only when it is directly in the home folder.
    let out = Command::new(env!("CARGO_BIN_EXE_lumen"))
        .args(["--db", db.to_str().unwrap(), "search", "cloud:dropbox"])
        .env("HOME", d.join("home"))
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(text.contains("plan.pdf") && text.contains("(Dropbox)"), "{text}");
    assert!(!text.contains("sum"), "{text}");
    let _ = std::fs::remove_dir_all(&d);
}

/// Keep both the desktop settings and the shared database inside the fixture.
#[cfg(unix)]
fn configured(d: &std::path::Path, args: &[&str]) -> serde_json::Value {
    let out = Command::new(env!("CARGO_BIN_EXE_lumen"))
        .env("HOME", d.join("home"))
        .env("XDG_DATA_HOME", d.join("data"))
        .env_remove("LUMEN_HELPER")
        .arg("--json")
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    if matches!(args.first().copied(), Some("search" | "s" | "--alfred")) {
        assert_eq!(out.stdout.last(), Some(&b'\n'));
        assert_eq!(out.stdout.iter().filter(|&&b| b == b'\n').count(), 1);
    }
    serde_json::from_slice(&out.stdout).unwrap()
}

#[cfg(unix)]
#[test]
fn partial_scan_and_search_follow_desktop_settings_across_processes() {
    let d = scratch("shared");
    let home = d.join("home");
    let a = home.join("Docs");
    let b = home.join("Docs2");
    let cloud = home.join("Library/CloudStorage/Provider");
    for root in [&a, &b, &cloud] {
        std::fs::create_dir_all(root).unwrap();
        std::fs::write(root.join("paper.txt"), "archivedword").unwrap();
    }
    let data = if cfg!(target_os = "macos") { home.join("Library/Application Support") } else { d.join("data") };
    let settings = data.join("app.lumen.desktop/config.json");
    let mut cfg = lumen_core::Config {
        roots: vec![a.clone(), b.clone()],
        include_external: false,
        include_icloud: false,
        include_cloud_storage: true,
        ..Default::default()
    };
    cfg.save(&settings).unwrap();
    let scan_a = ["scan", a.to_str().unwrap()];
    let full = configured(&d, &["scan"]);
    assert_eq!(full["files"], 3);
    assert_eq!(full["content"]["read"], 3);
    std::fs::remove_file(a.join("paper.txt")).unwrap();
    std::fs::write(cloud.join("unseen.txt"), "cloudonly").unwrap();
    let invalid = Command::new(env!("CARGO_BIN_EXE_lumen"))
        .env("HOME", &home)
        .env("XDG_DATA_HOME", d.join("data"))
        .current_dir(&home)
        .args(["scan", "missing/.."])
        .output()
        .unwrap();
    assert!(!invalid.status.success());
    assert_eq!(configured(&d, &["search", "archivedword"])["total"], 3);
    let local = configured(&d, &scan_a);
    assert_eq!(local["files"], 0);
    assert_eq!(local["removed"], 1);
    assert_eq!(configured(&d, &["search", "archivedword"])["total"], 2);
    assert_eq!(configured(&d, &["search", "unseen"])["total"], 0);
    cfg.content_search = false;
    cfg.save(&settings).unwrap();
    std::fs::write(a.join("notes.txt"), "pendingword").unwrap();
    assert!(configured(&d, &scan_a).get("content").is_none());
    assert_eq!(configured(&d, &["s", "archivedword"])["total"], 0);
    let by_name = configured(&d, &["search", "paper"]);
    assert_eq!(by_name["total"], 2);
    assert!(by_name["hits"][0]["snippet"].is_null());
    let read = configured(&d, &["content"]);
    assert_eq!(read["disabled"], true);
    assert_eq!(read["read"], 0);
    cfg.content_search = true;
    cfg.save(&settings).unwrap();
    assert_eq!(configured(&d, &["search", "archivedword"])["total"], 2);
    assert_eq!(configured(&d, &["search", "pendingword"])["total"], 0);
    assert_eq!(configured(&d, &scan_a)["content"]["read"], 1);
    assert_eq!(configured(&d, &["search", "pendingword"])["total"], 1);
    assert_eq!(configured(&d, &["scan"])["content"]["read"], 1);
    assert_eq!(configured(&d, &["search", "cloudonly"])["total"], 1);
    let _ = std::fs::remove_dir_all(d);
}

#[cfg(unix)]
fn desktop_data(d: &std::path::Path) -> PathBuf {
    let root = if cfg!(target_os = "macos") { d.join("home/Library/Application Support") } else { d.join("data") };
    root.join("app.lumen.desktop")
}

#[cfg(unix)]
#[test]
fn desktop_quick_cli_raycast_and_alfred_agree_on_order() {
    use lumen_core::{Config, Index, SearchRequest};
    let d = scratch("order");
    let docs = d.join("home/Work papers");
    let data = desktop_data(&d);
    std::fs::create_dir_all(docs.join("nzzj")).unwrap();
    for name in [
        "年终总结.txt", "年终总结-草稿.txt", "nzzj/folder.txt", "Résumé.txt", "resume-old.txt", "my resume.txt",
        "budget plan.txt", "budget.txt", "article.txt", "--db.txt", "--json.txt", "--alfred.txt",
    ] {
        let file = docs.join(name);
        std::fs::write(&file, "budget plan hiddenphrase").unwrap();
        std::fs::File::open(&file).unwrap().sync_all().unwrap();
    }
    let mut cfg = Config {
        roots: vec![docs],
        include_cloud_storage: false,
        include_external: false,
        include_icloud: false,
        ocr: false,
        ..Default::default()
    };
    let settings = data.join("config.json");
    cfg.save(&settings).unwrap();
    assert_eq!(configured(&d, &["scan"])["files"], 12);
    let desktop = Index::open(data.join("index.db")).unwrap();
    for content in [true, false] {
        cfg.content_search = content;
        cfg.save(&settings).unwrap();
        desktop.set_content_search(content);
        for query in [
            "nzzj", "名：nzzj", "年终", "nianzhong", "Re\u{301}sume\u{301}", "RESUME", "budget plan",
            r#"in:"Work papers" 類型:文件 副檔名:.txt >=10b 之後:1970 之前:2100"#,
            "--db", "--json", "--alfred",
        ] {
            let search = |limit| {
                let req = SearchRequest { query: query.into(), limit, ..Default::default() };
                desktop.search(&req).unwrap().hits.into_iter().map(|h| h.path).collect::<Vec<_>>()
            };
            let expected = search(80);
            assert!(!expected.is_empty(), "{query}");
            assert_eq!(search(8), expected[..expected.len().min(8)]);
            for cmd in ["search", "s"] {
                let json = configured(&d, &[cmd, "--", query]);
                let hits = json["hits"].as_array().unwrap();
                assert_eq!(json["total"], expected.len());
                assert_eq!(hits.iter().map(|f| f["path"].as_str().unwrap()).collect::<Vec<_>>(), expected, "{query}");
                if !content {
                    assert!(hits.iter().all(|f| f["snippet"].is_null()));
                }
            }
            let alfred = configured(&d, &["--alfred", "search", "--", query]);
            assert_eq!(alfred["skipknowledge"], true);
            let items = alfred["items"].as_array().unwrap();
            assert_eq!(items.iter().map(|f| f["arg"].as_str().unwrap()).collect::<Vec<_>>(), expected, "{query}");
            if !content {
                assert!(items.iter().all(|f| !f["subtitle"].as_str().unwrap().contains("hiddenphrase")));
            }
        }
    }
    drop(desktop);
    let _ = std::fs::remove_dir_all(d);
}

#[cfg(unix)]
#[test]
fn alfred_empty_response_uses_one_language_for_title_and_hint() {
    use lumen_core::{config::UiLanguage, Config};
    let d = scratch("empty");
    let settings = desktop_data(&d).join("config.json");
    for (language, title, hint) in [
        (UiLanguage::English, "No matches", "Try fewer words, or search by meaning with “la”"),
        (UiLanguage::Simplified, "没有匹配结果", "请减少关键词，或使用“la”按意思搜索。"),
        (UiLanguage::Traditional, "沒有符合項目", "請減少詞語，或使用「la」按意義搜尋。"),
    ] {
        Config { language, ..Default::default() }.save(&settings).unwrap();
        let result = configured(&d, &["--alfred", "s", "--", "--json"]);
        assert_eq!(result, serde_json::json!({
            "items": [{"title": title, "subtitle": hint, "valid": false}],
            "skipknowledge": true
        }));
    }
    let _ = std::fs::remove_dir_all(d);
}

#[cfg(unix)]
#[test]
fn disabled_meaning_and_damaged_config_are_respected_by_new_processes() {
    use lumen_core::{config::UiLanguage, Config};
    let d = scratch("recovery");
    let data = desktop_data(&d);
    let settings = data.join("config.json");
    let mut cfg = Config {
        roots: vec![d.join("home")],
        include_cloud_storage: false,
        include_external: false,
        include_icloud: false,
        semantic: false,
        ..Default::default()
    };
    std::fs::write(d.join("home/notes.txt"), "searchinside").unwrap();
    cfg.save(&settings).unwrap();
    assert_eq!(configured(&d, &["scan"])["files"], 1);
    assert_eq!(configured(&d, &["search", "searchinside"])["total"], 1);
    for (language, message) in [
        (UiLanguage::English, "Search by meaning is off"),
        (UiLanguage::Simplified, "语义搜索已关闭"),
        (UiLanguage::Traditional, "語意搜尋已關閉"),
    ] {
        cfg.language = language;
        cfg.save(&settings).unwrap();
        let alfred = configured(&d, &["--alfred", "ask", "--", "winter"]);
        assert_eq!(alfred["items"][0]["valid"], false);
        assert!(alfred["items"][0]["subtitle"].as_str().unwrap().contains(message));
    }
    std::fs::write(&settings, "{broken").unwrap();
    std::fs::remove_file(d.join("home/notes.txt")).unwrap();
    let scan = Command::new(env!("CARGO_BIN_EXE_lumen")).env("HOME", d.join("home"))
        .env("XDG_DATA_HOME", d.join("data")).arg("scan").output().unwrap();
    assert!(!scan.status.success());
    assert_eq!(configured(&d, &["search", "notes"])["total"], 1);
    assert_eq!(configured(&d, &["search", "searchinside"])["total"], 0);
    assert_eq!(std::fs::read_to_string(settings).unwrap(), "{broken");
    let _ = std::fs::remove_dir_all(d);
}
