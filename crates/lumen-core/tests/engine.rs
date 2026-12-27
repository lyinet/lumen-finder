use lumen_core::*;
use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// The OCR helper is process-wide; tests that read content take turns.
static CONTENT: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn touch(p: &Path, bytes: &[u8]) {
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, bytes).unwrap();
}

fn setup() -> (tempfile::TempDir, Index, Config) {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    touch(&home.join("Documents/工作/2024年终总结.key"), b"keynote");
    touch(&home.join("Documents/工作/劳动合同.pdf"), b"pdf-a");
    touch(&home.join("Downloads/invoice-march.pdf"), b"pdf-b");
    touch(&home.join("Music/Album/01 Intro.flac"), b"flac");
    touch(&home.join("Movies/trip.mov"), &vec![7u8; 4096]);
    touch(&home.join("Desktop/old/trip copy.mov"), &vec![7u8; 4096]);
    // Things that must be ignored
    touch(&home.join("Library/Caches/thing.pdf"), b"x");
    touch(&home.join("code/app/node_modules/pkg/readme.md"), b"x");
    touch(&home.join(".config/notes.md"), b"x");
    touch(&home.join("Pictures/Photos Library.photoslibrary/originals/a.jpg"), b"x");
    touch(&home.join("Documents/lib.dylib"), b"x");
    touch(&home.join("Documents/~$draft.docx"), b"x");
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let cfg = Config { roots: vec![home], excluded_paths: vec![dir.path().join("home/Library")], ..Config::default() };
    (dir, index, cfg)
}

fn q(index: &Index, query: &str) -> Vec<String> {
    let r = index.search(&SearchRequest { query: query.into(), ..Default::default() }).unwrap();
    r.hits.into_iter().map(|h| h.name).collect()
}

#[test]
fn full_scan_search_and_incremental() {
    let (dir, index, cfg) = setup();
    let cancel = Arc::new(AtomicBool::new(false));
    let mut ticks = 0;
    let r = scan(&index, &cfg, cancel.clone(), |_| ticks += 1).unwrap();
    assert!(r.full);
    assert_eq!(r.files, 6, "only personal files are indexed");
    assert_eq!(r.added, 6);
    assert!(ticks > 0);

    // Text, Chinese substrings (2 chars → LIKE path), pinyin, initials, filters.
    assert_eq!(q(&index, "合同"), vec!["劳动合同.pdf"]);
    assert_eq!(q(&index, "年终总结"), vec!["2024年终总结.key"]);
    assert_eq!(q(&index, "hetong"), vec!["劳动合同.pdf"]);
    assert_eq!(q(&index, "nzzj"), vec!["2024年终总结.key"]);
    assert_eq!(q(&index, "invoice"), vec!["invoice-march.pdf"]);
    assert_eq!(q(&index, "kind:pdf").len(), 2);
    assert_eq!(q(&index, "类型:音乐"), vec!["01 Intro.flac"]);
    assert_eq!(q(&index, "trip in:Desktop"), vec!["trip copy.mov"]);
    assert_eq!(q(&index, "pdf in:工作"), vec!["劳动合同.pdf"]); // folder name hit via FTS? no: ext-less term matches parent
    assert_eq!(q(&index, ">1kb").len(), 2);

    // Relevance: exact stem first
    let names = q(&index, "trip");
    assert_eq!(names[0], "trip.mov");

    // Facets ignore the kind filter
    let r = index.search(&SearchRequest { query: "pdf".into(), kinds: vec![Kind::Video], ..Default::default() }).unwrap();
    assert!(r.kind_counts.get("pdf").copied().unwrap_or(0) >= 1);

    // Duplicates
    let d = index.duplicates(1024, 10).unwrap();
    assert_eq!(d.len(), 1);
    assert_eq!(d[0].files.len(), 2);
    let paths: Vec<_> = d[0].files.iter().map(|f| f.path.as_str()).collect();
    assert!(paths.windows(2).all(|pair| pair[0] <= pair[1]), "duplicate members must have stable path order");

    // Incremental: add, change, delete
    let home = dir.path().join("home");
    touch(&home.join("Documents/new idea.md"), b"hello");
    std::thread::sleep(std::time::Duration::from_millis(1100));
    touch(&home.join("Downloads/invoice-march.pdf"), b"pdf-b-v2-longer");
    fs::remove_file(home.join("Music/Album/01 Intro.flac")).unwrap();
    let r = scan(&index, &cfg, cancel, |_| {}).unwrap();
    assert!(!r.full);
    assert_eq!((r.added, r.changed, r.removed), (1, 1, 1));
    assert_eq!(r.files, 6);
    assert!(q(&index, "Intro").is_empty());

    let ov = index.overview().unwrap();
    assert!(ov.kinds.iter().any(|k| k.kind == Kind::Pdf && k.files == 2));
}

#[test]
fn watcher_apply_paths() {
    let (dir, index, cfg) = setup();
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    let _w = Watcher::start(&index, &cfg, move |b| { let _ = tx.send(b); }).unwrap();
    let home = dir.path().join("home");
    std::thread::sleep(std::time::Duration::from_millis(300));
    touch(&home.join("Documents/fresh/报价单.xlsx"), b"xlsx");
    let batch = rx.recv_timeout(std::time::Duration::from_secs(10)).expect("watcher event");
    assert!(batch.upserted >= 1);
    assert_eq!(q(&index, "报价"), vec!["报价单.xlsx"]);
    fs::remove_dir_all(home.join("Documents/fresh")).unwrap();
    let _ = rx.recv_timeout(std::time::Duration::from_secs(10));
    assert!(q(&index, "报价").is_empty());
}

fn docx(p: &Path, text: &str) {
    use std::io::Write;
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    let mut z = zip::ZipWriter::new(fs::File::create(p).unwrap());
    let o = zip::write::SimpleFileOptions::default();
    z.start_file("[Content_Types].xml", o).unwrap();
    z.write_all(b"<Types/>").unwrap();
    z.start_file("word/document.xml", o).unwrap();
    write!(z, "<w:document><w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>").unwrap();
    z.finish().unwrap();
}

/// A one-page PDF with a real text layer, built by hand.
fn pdf(p: &Path, text: &str) {
    let stream = format!("BT /F1 12 Tf 72 720 Td ({text}) Tj ET");
    let objs = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".to_string(),
        format!("<< /Length {} >>\nstream\n{stream}\nendstream", stream.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
    ];
    let mut out = String::from("%PDF-1.4\n");
    let mut offs = Vec::new();
    for (i, o) in objs.iter().enumerate() {
        offs.push(out.len());
        out.push_str(&format!("{} 0 obj\n{o}\nendobj\n", i + 1));
    }
    let xref = out.len();
    out.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1));
    for o in offs {
        out.push_str(&format!("{o:010} 00000 n \n"));
    }
    out.push_str(&format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objs.len() + 1));
    touch(p, out.as_bytes());
}

#[test]
fn content_search() {
    let _turn = CONTENT.lock().unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    touch(&home.join("Notes/随手记.md"), "# 周末\n去京都看红叶，顺便买抹茶。".as_bytes());
    docx(&home.join("Work/agreement.docx"), "本合同期限为三年，自 2024 年 1 月 1 日起生效。");
    let (gbk, _, _) = encoding_rs::GB18030.encode("老电脑里的会议纪要：预算批准");
    touch(&home.join("Old/minutes.txt"), &gbk);
    pdf(&home.join("Finance/report.pdf"), "Quarterly revenue grew forty percent");
    touch(&home.join("Movies/clip.mov"), b"not text");
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let cfg = Config { roots: vec![home.clone()], ..Config::default() };
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();

    let mut last = None;
    let r = index_content(&index, Arc::new(AtomicBool::new(false)), |p| last = Some(p.clone())).unwrap();
    assert_eq!(r.read, 4, "md, docx, txt, pdf");
    assert_eq!(r.with_text, 4);
    assert!(last.unwrap().finished);
    assert_eq!(index.status().unwrap().content_files, 4);

    // ≥3 chars → content FTS; 2 CJK chars → substring scan.
    assert_eq!(q(&index, "看红叶"), vec!["随手记.md"]);
    assert_eq!(q(&index, "抹茶"), vec!["随手记.md"]);
    assert_eq!(q(&index, "期限为三年"), vec!["agreement.docx"]);
    assert_eq!(q(&index, "会议纪要"), vec!["minutes.txt"]);
    assert_eq!(q(&index, "revenue grew"), vec!["report.pdf"]);
    assert_eq!(q(&index, "revenue kind:pdf"), vec!["report.pdf"]);
    assert!(q(&index, "name:revenue").is_empty(), "name: skips content");

    let res = index.search(&SearchRequest { query: "期限".into(), ..Default::default() }).unwrap();
    let snip = res.hits[0].snippet.clone().unwrap();
    assert!(snip.contains("期限"), "{snip}");
    let res = index.search(&SearchRequest { query: "期限".into(), names_only: true, ..Default::default() }).unwrap();
    assert_eq!(res.total, 0);

    // Second pass reads nothing; an edited file is read again.
    assert_eq!(index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap().read, 0);
    std::thread::sleep(std::time::Duration::from_millis(1100));
    touch(&home.join("Notes/随手记.md"), "改成去北海道滑雪".as_bytes());
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert_eq!(index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap().read, 1);
    assert!(q(&index, "看红叶").is_empty());
    assert_eq!(q(&index, "北海道"), vec!["随手记.md"]);

    // Deleting the file drops its text too.
    fs::remove_file(home.join("Work/agreement.docx")).unwrap();
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert!(q(&index, "期限为三年").is_empty());
    assert_eq!(index.status().unwrap().content_files, 3);
}

#[test]
fn volume_paths() {
    use std::path::PathBuf;
    assert_eq!(config::volume_root(Path::new("/Volumes/Passport/Movies/a.mp4")), Some(PathBuf::from("/Volumes/Passport")));
    assert_eq!(config::volume_root(Path::new("/Users/a/x")), None);
    assert!(config::volume_offline(Path::new("/Volumes/__lumen_not_mounted__/a.mp4")));
    assert!(!config::volume_offline(Path::new("/Users/a/x")));
}

#[cfg(unix)]
#[test]
fn ocr_and_collections() {
    let _turn = CONTENT.lock().unwrap_or_else(|e| e.into_inner());
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let big = |tag: &str| { let mut v = tag.as_bytes().to_vec(); v.resize(30 * 1024, b' '); v };
    touch(&home.join("Pictures/IMG_0412.jpg"), &big("RECEIPT"));
    touch(&home.join("Pictures/IMG_0413.heic"), &big("IDCARD"));
    touch(&home.join("Pictures/beach.jpg"), &big("NOTHING"));
    touch(&home.join("Desktop/Screenshot 2026-11-01 at 10.02.11.png"), &big("NOTHING"));
    touch(&home.join("Pictures/tiny-icon.png"), b"RECEIPT");
    docx(&home.join("Work/服务协议.docx"), "甲方与乙方经友好协商。");
    docx(&home.join("Work/notes.docx"), "本合同自签字之日起生效。");
    docx(&home.join("Work/plain.docx"), "nothing to see");
    // A stand-in for lumen-ocr: the "image" starts with a tag naming its text.
    let helper = dir.path().join("fake-ocr");
    touch(&helper, b"#!/bin/sh\ncase \"$(head -c 7 \"$1\")\" in\n  RECEIPT) echo '\xe5\x8f\x91\xe7\xa5\xa8\xe4\xbb\xa3\xe7\xa0\x81 044031900111 \xe4\xbb\xb7\xe7\xa8\x8e\xe5\x90\x88\xe8\xae\xa1 \xc2\xa5128.00';;\n  IDCARD*) echo '\xe5\xb1\x85\xe6\xb0\x91\xe8\xba\xab\xe4\xbb\xbd\xe8\xaf\x81 \xe5\x85\xac\xe6\xb0\x91\xe8\xba\xab\xe4\xbb\xbd\xe5\x8f\xb7\xe7\xa0\x81';;\n  *) ;;\nesac\n");
    fs::set_permissions(&helper, fs::Permissions::from_mode(0o755)).unwrap();

    let index = Index::open(dir.path().join("index.db")).unwrap();
    let cfg = Config { roots: vec![home.clone()], ..Config::default() };
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    set_ocr_helper(Some(helper));
    let r = index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    set_ocr_helper(None);
    assert_eq!(r.read, 7, "3 docx + 4 images over the size floor");

    assert_eq!(q(&index, "价税合计"), vec!["IMG_0412.jpg"]);
    assert_eq!(q(&index, "居民身份证"), vec!["IMG_0413.heic"]);

    let names = |id: &str| {
        let mut v: Vec<String> = index.collection(id, 50, 0).unwrap().into_iter().map(|f| f.name).collect();
        v.sort();
        v
    };
    assert_eq!(names("invoices"), vec!["IMG_0412.jpg"]);
    assert_eq!(names("ids"), vec!["IMG_0413.heic"]);
    assert_eq!(names("contracts"), vec!["notes.docx", "服务协议.docx"]);
    assert_eq!(names("screenshots"), vec!["Screenshot 2026-11-01 at 10.02.11.png"]);
    let stats = index.collections().unwrap();
    assert_eq!(stats.iter().find(|s| s.id == "contracts").unwrap().files, 2);
    assert_eq!(stats.iter().find(|s| s.id == "resumes").unwrap().files, 0);
}

#[cfg(unix)]
#[test]
fn failed_ocr_is_reported_and_the_same_image_is_retryable() {
    let _turn = CONTENT.lock().unwrap_or_else(|e| e.into_inner());
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let image = home.join("Pictures/receipt.jpg");
    touch(&image, &vec![b'R'; 30 * 1024]);
    let helper = dir.path().join("fake-ocr");
    touch(&helper, b"#!/bin/sh\nexit 7\n");
    fs::set_permissions(&helper, fs::Permissions::from_mode(0o755)).unwrap();
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let cfg = Config { roots: vec![home.clone()], ..Config::default() };
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    set_ocr_helper(Some(helper.clone()));
    let failed = index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert_eq!((failed.read, failed.failed, failed.ocr_failed), (1, 1, 1));
    assert_eq!(index.content(1).unwrap(), None);

    fs::write(&helper, "#!/bin/sh\necho '发票识别结果'\n".as_bytes()).unwrap();
    fs::set_permissions(&helper, fs::Permissions::from_mode(0o755)).unwrap();
    let retried = index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    set_ocr_helper(None);
    assert_eq!((retried.read, retried.failed, retried.with_text), (1, 0, 1));
    assert_eq!(q(&index, "识别结果"), vec!["receipt.jpg"]);
}

#[test]
fn timeline_by_month() {
    let (dir, index, cfg) = setup();
    let old = dir.path().join("home/Documents/工作/劳动合同.pdf");
    // 2023-06-15 12:00 UTC: mid-month, so any local time zone lands in June.
    let t = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_686_830_400);
    fs::File::options().write(true).open(&old).unwrap().set_modified(t).unwrap();
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();

    let months = index.timeline(24).unwrap();
    assert_eq!(months.iter().map(|m| m.files).sum::<i64>(), 6);
    let june = months.iter().find(|m| m.month == "2023-06").expect("June 2023 is on the timeline");
    assert_eq!(june.files, 1);
    assert_eq!(june.kinds[0].kind, Kind::Pdf);
    assert_eq!(months.last().unwrap().month, "2023-06", "newest month first");

    let files = index.month("2023-06", None, 50, 0).unwrap();
    assert_eq!(files.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), vec!["劳动合同.pdf"]);
    assert!(index.month("2023-06", Some(Kind::Image), 50, 0).unwrap().is_empty());
    assert!(index.month("2023-06'--", None, 50, 0).unwrap().is_empty());
}

/// Stand-in for Apple's sentence model: a few concepts that several words in
/// either language point to, so "北海道的雪景" lands near "hokkaido snow".
struct ConceptEmbedder;

impl Embedder for ConceptEmbedder {
    fn embed(&self, items: &[(semantic::Model, String)]) -> anyhow::Result<Vec<Option<Vec<f32>>>> {
        const CONCEPTS: &[&[&str]] = &[
            &["雪", "snow", "ski"],
            &["北海道", "hokkaido", "japan", "日本"],
            &["合同", "协议", "contract", "lease"],
            &["预算", "budget", "money", "开销"],
            &["旅行", "trip", "travel"],
        ];
        Ok(items
            .iter()
            .map(|(_, t)| {
                let t = t.to_lowercase();
                let mut v: Vec<f32> = CONCEPTS
                    .iter()
                    .map(|ws| ws.iter().filter(|w| t.contains(*w)).count() as f32)
                    .collect();
                v.extend([0.05; 4]);
                (!t.trim().is_empty()).then_some(v)
            })
            .collect())
    }
}

#[test]
fn semantic_search_finds_by_meaning() {
    let _g = CONTENT.lock().unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    touch(&home.join("Movies/hokkaido-snow-day.mov"), b"mov");
    touch(&home.join("Documents/租房协议.pdf"), b"pdf");
    touch(&home.join("Documents/family budget 2025.xlsx"), b"xlsx");
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let cfg = Config { roots: vec![home], content_search: false, ..Config::default() };
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();

    set_embedder(Some(Arc::new(ConceptEmbedder)));
    let r = index_semantic(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert_eq!(r.embedded, 3);
    // Nothing left to do on a second pass.
    assert_eq!(index_semantic(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap().embedded, 0);

    let top = |q: &str| {
        let r = semantic_search(&index, &SemanticRequest { query: q.into(), ..Default::default() }).unwrap();
        assert_eq!(r.indexed, 3);
        r.hits.first().map(|h| h.file.name.clone())
    };
    assert_eq!(top("北海道的雪景视频").as_deref(), Some("hokkaido-snow-day.mov"));
    assert_eq!(top("lease contract").as_deref(), Some("租房协议.pdf"));
    assert_eq!(top("我们家的开销").as_deref(), Some("family budget 2025.xlsx"));
    // Kind filter.
    let r = semantic_search(&index, &SemanticRequest { query: "snow".into(), kinds: vec![Kind::Pdf], limit: 5 }).unwrap();
    assert!(r.hits.is_empty());
    set_embedder(None);
}

/// A Chinese model that shows up later (macOS fetched it): files it skipped
/// are embedded on the next pass, English vectors are kept.
struct LateZh(std::sync::atomic::AtomicBool);

impl Embedder for LateZh {
    fn embed(&self, items: &[(semantic::Model, String)]) -> anyhow::Result<Vec<Option<Vec<f32>>>> {
        let zh = self.0.load(std::sync::atomic::Ordering::Relaxed);
        let all = ConceptEmbedder.embed(items)?;
        Ok(items
            .iter()
            .zip(all)
            .map(|((m, _), v)| if *m == semantic::Model::Zh && !zh { None } else { v })
            .collect())
    }
    fn signature(&self, model: semantic::Model) -> Option<String> {
        let zh = self.0.load(std::sync::atomic::Ordering::Relaxed);
        Some(match model {
            semantic::Model::Zh if !zh => "none".into(),
            _ => "test:9".into(),
        })
    }
}

#[test]
fn semantic_reembeds_when_a_model_arrives() {
    let _g = CONTENT.lock().unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    touch(&home.join("Movies/hokkaido-snow-day.mov"), b"mov");
    touch(&home.join("Documents/租房协议.pdf"), b"pdf");
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let cfg = Config { roots: vec![home], content_search: false, ..Config::default() };
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();

    let emb = Arc::new(LateZh(AtomicBool::new(false)));
    set_embedder(Some(emb.clone()));
    let r = index_semantic(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert_eq!((r.embedded, r.failed), (1, 1));
    assert_eq!(index_semantic(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap().embedded, 0);

    emb.0.store(true, std::sync::atomic::Ordering::Relaxed);
    let r = index_semantic(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert_eq!((r.embedded, r.failed), (1, 0), "only the Chinese file is redone");
    assert_eq!(semantic::semantic_count(&index).unwrap(), 2);
    set_embedder(None);
}

#[test]
fn icloud_placeholders_are_kept_but_never_read() {
    let _g = CONTENT.lock().unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    touch(&home.join("iCloud/.季度预算.md.icloud"), b"bplist00 placeholder");
    touch(&home.join("iCloud/本地笔记.md"), "预算已经批准".as_bytes());
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let cfg = Config { roots: vec![home], ..Config::default() };
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert_eq!(index.file_count().unwrap(), 2);

    let r = index.search(&SearchRequest { query: "季度预算".into(), limit: 10, ..Default::default() }).unwrap();
    let hit = r.hits.first().expect("found by its real name");
    assert_eq!(hit.name, "季度预算.md");
    assert_eq!(hit.ext, "md");
    assert!(hit.cloud);
    assert_eq!(hit.size, 0);

    let r = index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert_eq!(r.read, 1, "only the local note is opened");
}

#[test]
fn opened_files_rank_first_and_suggestions() {
    let (dir, index, cfg) = setup();
    let home = dir.path().join("home");
    touch(&home.join("Desktop/trip plan.pdf"), b"plan");
    // Older than the others for sure (same-second mtimes made the "newest"
    // below a coin toss on a busy machine).
    fs::File::options()
        .write(true)
        .open(home.join("Desktop/old/trip copy.mov"))
        .unwrap()
        .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600))
        .unwrap();
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    // All three start with "tri" (same tier); the newest wins until one is opened.
    let before = q(&index, "tri");
    assert_eq!(before.len(), 3);
    assert_ne!(before[0], "trip copy.mov");
    let target = home.join("Desktop/old/trip copy.mov");
    index.record_open(target.to_str().unwrap()).unwrap();
    index.record_open(target.to_str().unwrap()).unwrap();
    assert_eq!(q(&index, "tri")[0], "trip copy.mov");
    // An exact name still beats an opened file.
    assert_eq!(q(&index, "trip")[0], "trip.mov");
    // A better name match still beats an opened file.
    assert_eq!(q(&index, "trip plan")[0], "trip plan.pdf");
    let opened = index.recently_opened(5).unwrap();
    assert_eq!(opened.len(), 1);
    assert_eq!(opened[0].name, "trip copy.mov");

    let s = index.suggestions(3).unwrap();
    assert!(s.iter().any(|s| s.query == "nzzj" || s.query == "ldht"), "{s:?}");
    for s in &s {
        assert_eq!(q(&index, &s.query)[0], s.name, "suggestion {} must find {}", s.query, s.name);
    }
}

#[test]
fn damaged_index_is_rebuilt_and_reset_forgets() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("index.db");
    fs::write(&path, b"this is not a database, it is a crash").unwrap();
    fs::write(format!("{}-wal", path.display()), b"old wal").unwrap();
    fs::write(format!("{}-shm", path.display()), b"old shm").unwrap();
    let (index, reset) = Index::open_or_reset(&path).unwrap();
    assert!(reset);
    assert_eq!(index.file_count().unwrap(), 0);
    let backup = fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .find(|e| {
            e.file_name().to_string_lossy().contains("damaged")
                && e.path().extension().is_some_and(|ext| ext == "db")
        })
        .expect("corrupt index must be isolated");
    assert_eq!(
        fs::read(format!("{}-wal", backup.path().display())).unwrap(),
        b"old wal"
    );
    assert!(Path::new(&format!("{}-shm", backup.path().display())).exists());
    drop(index);
    let (index, reset) = Index::open_or_reset(&path).unwrap();
    assert!(!reset, "a healthy index opens as is");
    assert!(index.check_integrity().unwrap());
    // A second Lumen (or one still quitting) holding the file is not damage:
    // the index opens alongside it and nothing is set aside.
    let holder = rusqlite::Connection::open(&path).unwrap();
    holder.execute_batch("BEGIN IMMEDIATE; INSERT INTO meta(key, value) VALUES ('x', '1');").unwrap();
    let (again, reset) = Index::open_or_reset(&path).unwrap();
    assert!(!reset);
    drop(again);
    holder.execute_batch("ROLLBACK").unwrap();
    assert_eq!(fs::read_dir(dir.path()).unwrap().flatten().filter(|e| {
        e.file_name().to_string_lossy().contains("damaged")
            && e.path().extension().and_then(|x| x.to_str()) == Some("db")
    }).count(), 1);

    let (_d, idx2, cfg) = setup();
    scan(&idx2, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert_eq!(idx2.file_count().unwrap(), 6);
    idx2.reset().unwrap();
    assert_eq!(idx2.file_count().unwrap(), 0);
    assert_eq!(idx2.status().unwrap().generation, 0, "next scan is a first scan");
    let r = scan(&idx2, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert!(r.full);
    assert_eq!(q(&idx2, "nzzj"), vec!["2024年终总结.key"]);
    drop(index);
}

#[test]
fn future_index_version_is_isolated_without_deleting_the_old_cache() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("index.db");
    {
        let index = Index::open(&path).unwrap();
        index.insert_files(&[lumen_core::index::NewFile {
            path: "/private/keep-me.txt".into(),
            name: "keep-me.txt".into(),
            name_py: String::new(),
            parent: "/private".into(),
            ext: "txt".into(),
            kind: Kind::Document,
            size: 4,
            mtime: 1,
            ctime: 1,
            cloud: false,
        }]).unwrap();
        index.conn().pragma_update(None, "user_version", 99).unwrap();
    }
    assert!(Index::open(&path).is_err(), "direct open must refuse a future schema");
    assert!(fs::metadata(&path).unwrap().len() > 0, "refusal must not truncate the old cache");
    let (fresh, recovery) = Index::open_or_recover(&path).unwrap();
    let recovery = recovery.unwrap();
    assert_eq!(recovery.reason, RecoveryReason::VersionMismatch);
    let recovery_json = serde_json::to_value(recovery).unwrap();
    assert_eq!(recovery_json["backupCreated"], true);
    assert!(recovery_json.get("backup_created").is_none());
    assert_eq!(fresh.file_count().unwrap(), 0);
    let backup = fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .find(|e| {
            e.file_name().to_string_lossy().contains("damaged")
                && e.path().extension().is_some_and(|ext| ext == "db")
        })
        .expect("future index must be preserved under a damaged backup name");
    assert!(fs::metadata(backup.path()).unwrap().len() > 0);
    let backup_conn = rusqlite::Connection::open(backup.path()).unwrap();
    assert_eq!(
        backup_conn
            .query_row("SELECT count(*) FROM files WHERE path = '/private/keep-me.txt'", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1,
        "the isolated cache must retain the old row"
    );
}

#[test]
fn supported_legacy_version_migrates_without_isolation() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("legacy.db");
    {
        let index = Index::open(&path).unwrap();
        index.insert_files(&[lumen_core::index::NewFile {
            path: "/private/legacy.txt".into(),
            name: "legacy.txt".into(),
            name_py: String::new(),
            parent: "/private".into(),
            ext: "txt".into(),
            kind: Kind::Document,
            size: 6,
            mtime: 1,
            ctime: 1,
            cloud: false,
        }]).unwrap();
        index.conn().pragma_update(None, "user_version", 2).unwrap();
    }
    let (index, recovery) = Index::open_or_recover(&path).unwrap();
    assert!(recovery.is_none());
    assert_eq!(index.file_count().unwrap(), 1);
    assert!(!fs::read_dir(dir.path()).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains("damaged")));
}

#[test]
fn diagnostics_contain_scale_but_no_index_paths_or_content() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("private-index.db");
    let index = Index::open(&path).unwrap();
    index.insert_files(&[lumen_core::index::NewFile {
        path: "/Users/alice/Private/secret.txt".into(),
        name: "secret.txt".into(),
        name_py: String::new(),
        parent: "/Users/alice/Private".into(),
        ext: "txt".into(),
        kind: Kind::Document,
        size: 12,
        mtime: 1,
        ctime: 1,
        cloud: false,
    }]).unwrap();
    let json = serde_json::to_string(&index.diagnostics().unwrap()).unwrap();
    assert!(json.contains("files") && json.contains("database_bytes"));
    assert!(!json.contains("/Users/alice") && !json.contains("secret.txt"));
}

#[cfg(unix)]
#[test]
fn read_only_index_location_is_an_error_without_isolation() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let locked = dir.path().join("locked");
    fs::create_dir(&locked).unwrap();
    let path = locked.join("index.db");
    let index = Index::open(&path).unwrap();
    drop(index);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o555)).unwrap();
    let can_write = fs::OpenOptions::new().write(true).open(&path).is_ok();
    if can_write {
        // Root can bypass directory mode bits in the test sandbox.
        return;
    }
    let result = Index::open_or_recover(&path);
    assert!(result.is_err());
    assert!(!fs::read_dir(dir.path()).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains("damaged")));
}

#[cfg(unix)]
#[test]
fn ocr_matches_in_scanned_pdfs_are_marked() {
    // The UI labels a scanned PDF's match "in image" from `ocr`; nothing sent
    // it, so every OCR'd PDF said "in text".
    let _turn = CONTENT.lock().unwrap_or_else(|e| e.into_inner());
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    touch(&home.join("Scans/lease-scan.pdf"), b"SCANNED no text layer here");
    docx(&home.join("Work/lease.docx"), "租赁合同 押金条款");
    let helper = dir.path().join("fake-ocr");
    touch(&helper, "#!/bin/sh\ncase \"$(head -c 7 \"$1\")\" in\n  SCANNED) echo '租赁合同 押金 扫描';;\n  *) ;;\nesac\n".as_bytes());
    fs::set_permissions(&helper, fs::Permissions::from_mode(0o755)).unwrap();
    let index = Index::open(dir.path().join("index.db")).unwrap();
    let cfg = Config { roots: vec![home.clone()], ..Config::default() };
    scan(&index, &cfg, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    set_ocr_helper(Some(helper));
    index_content(&index, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    set_ocr_helper(None);
    let r = index.search(&SearchRequest { query: "押金".into(), ..Default::default() }).unwrap();
    let mut got: Vec<(String, bool, bool)> = r.hits.iter().map(|h| (h.name.clone(), h.ocr, h.snippet.is_some())).collect();
    got.sort();
    assert_eq!(got, vec![("lease-scan.pdf".into(), true, true), ("lease.docx".into(), false, true)]);
    let json = serde_json::to_value(r.hits.iter().find(|h| h.name == "lease-scan.pdf").unwrap()).unwrap();
    assert_eq!(json["ocr"], true);
}
