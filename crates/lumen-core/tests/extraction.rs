//! Single-threaded, warm-file extraction. No scan, OCR, tokenizer or database.
//! cargo test --locked --release -j 1 -p lumen-core --test extraction -- --ignored --exact extraction_throughput --nocapture --test-threads=1

use lumen_core::content::{extract, MAX_TEXT_CHARS};
use std::fs;
use std::io::{Cursor, Write};
use std::time::Instant;

fn archive(parts: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for &(name, xml) in parts {
        zip.start_file(name, options).unwrap();
        zip.write_all(xml.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[test]
fn markup_preserves_text_boundaries_and_malformed_input() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("page.html");
    for (source, expected) in [
        (
            "<P>中文<Br/>English</P><DIV>繁體</DIV>tail",
            "中文 English 繁體 tail",
        ),
        (
            "<sCrIpT>if (a < b) x()</SCRIPT>A<Style>p {}</stYle>B<!--注释-->C",
            "ABC",
        ),
        (
            "a < b &amp; c &#X4E2D; &中文; &#xD800;",
            "a < b & c 中 &中文; &#xD800;",
        ),
        ("前缀 <bad <more &lt; 末尾", "前缀 <bad <more < 末尾"),
        ("text<script>not visible", "text"),
        ("before<!-- draft", "before"),
    ] {
        fs::write(&path, source).unwrap();
        assert_eq!(extract(&path, "HTML").unwrap().as_deref(), Some(expected));
    }
}

#[test]
fn slide_parts_keep_numeric_order_and_separate_buffers() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("slides.pptx");
    let slides = archive(&[
        ("ppt/slides/slide10.xml", "<a:t>十</a:t>"),
        ("ppt/notesSlides/notesSlide1.xml", "<a:t>hidden</a:t>"),
        (
            "ppt/slides/slide2.xml",
            "<a:t>二</a:t><a:TAB/><a:t>two</a:t>",
        ),
        ("ppt/slides/slide1.xml", "<a:p><a:t>一</a:t></a:p>one"),
    ]);
    fs::write(&path, slides).unwrap();
    assert_eq!(
        extract(&path, "pptx").unwrap().as_deref(),
        Some("一 one 二 two 十")
    );
}

#[test]
fn normalization_caps_composed_characters_and_trims_a_final_separator() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.txt");
    let prefix = "界".repeat(MAX_TEXT_CHARS - 1);
    fs::write(&path, format!("{prefix}e\u{301}extra")).unwrap();
    let text = extract(&path, "txt").unwrap().unwrap();
    assert_eq!(text.chars().count(), MAX_TEXT_CHARS);
    assert!(text.ends_with("界é"));
    fs::write(&path, format!("\0\t{prefix}\r\nextra")).unwrap();
    assert_eq!(
        extract(&path, "txt").unwrap().as_deref(),
        Some(prefix.as_str())
    );
    fs::write(&path, "\0\t\r\n\u{fffd}\u{3000}").unwrap();
    assert_eq!(extract(&path, "txt").unwrap(), None);
}

#[test]
fn text_reads_require_a_local_file_and_still_stop_at_the_byte_limit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("file.txt");
    let cloud = dir.path().join(".file.txt.icloud");
    fs::write(&cloud, "placeholder").unwrap();
    for unavailable in [dir.path(), &path, &cloud] {
        assert!(extract(unavailable, "txt").is_err());
    }
    fs::write(&path, "").unwrap();
    assert_eq!(extract(&path, "txt").unwrap(), None);
    fs::write(&path, " ".repeat(MAX_TEXT_CHARS * 4) + "past the limit").unwrap();
    assert_eq!(extract(&path, "txt").unwrap(), None);
}

#[test]
fn decoding_handles_boms_and_truncated_utf8() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.txt");
    for bytes in [
        b"\xef\xbb\xbfA\xe4\xb8\xad\xffB".as_slice(),
        b"\xff\xfeA\0\x2d\x4e\x20\0B\0",
        b"\xfe\xff\0A\x4e\x2d\0\x20\0B",
        b"A\xe4\xb8\xad\x7fB\xe4\xb8",
    ] {
        fs::write(&path, bytes).unwrap();
        assert_eq!(extract(&path, "txt").unwrap().as_deref(), Some("A中 B"));
    }
}

#[test]
#[ignore]
fn extraction_throughput() {
    let dir = tempfile::tempdir().unwrap();
    for (label, ext, files, repeats, input, expected) in [
        (
            "notes",
            "md",
            128,
            16,
            "## Draft\n\n- Budget\tapproval\n",
            "## Draft - Budget approval ",
        ),
        (
            "ascii",
            "txt",
            16,
            2400,
            "Quarterly report 2026\t approved.\r\n",
            "Quarterly report 2026 approved. ",
        ),
        (
            "cjk",
            "txt",
            16,
            2400,
            "会议记录　年度預算\t已通过。\n",
            "会议记录 年度預算 已通过。 ",
        ),
        (
            "nfc",
            "txt",
            16,
            1800,
            "Cafe\u{301}  Mu\u{308}nchen\n",
            "Café München ",
        ),
        (
            "html",
            "html",
            12,
            1500,
            "<P class='entry'>预算 &amp; <b>costs</b></P><!--old--><script>x()</script>",
            "预算 & costs ",
        ),
        (
            "docx",
            "docx",
            12,
            1500,
            "<w:p><w:r><w:t>合同</w:t><w:tab/><w:t>draft</w:t></w:r></w:p>",
            "合同 draft ",
        ),
    ] {
        let source = input.repeat(repeats);
        let expected = expected.repeat(repeats);
        let expected = expected.trim_end();
        assert!(expected.chars().count() < MAX_TEXT_CHARS);
        let bytes = if ext == "docx" {
            archive(&[("word/document.xml", &source)])
        } else {
            source.into_bytes()
        };
        let paths: Vec<_> = (0..files)
            .map(|i| dir.path().join(format!("{label}-{i}.{ext}")))
            .collect();
        for path in &paths {
            fs::write(path, &bytes).unwrap();
            // Warm the page cache and verify all output before starting the clock.
            assert_eq!(extract(path, ext).unwrap().as_deref(), Some(expected));
        }
        let mut samples = [0.0; 5];
        for seconds in &mut samples {
            let start = Instant::now();
            let mut total = 0;
            for path in &paths {
                let body = extract(path, ext).unwrap().unwrap();
                total += std::hint::black_box(body).len();
            }
            *seconds = start.elapsed().as_secs_f64();
            assert_eq!(total, files * expected.len());
        }
        samples.sort_by(f64::total_cmp);
        let rate = files as f64 / samples[samples.len() / 2];
        eprintln!(
            "{label} files={files} input_bytes={} output_bytes={} files/s={rate:.1} output_MiB/s={:.2}",
            bytes.len(), expected.len(), rate * expected.len() as f64 / 1048576.0
        );
    }
}
