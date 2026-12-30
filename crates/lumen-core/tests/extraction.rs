//! Single-threaded, warm-file extraction. No scan, OCR, tokenizer or database.
//! cargo test --locked --release -j 1 -p lumen-core --test extraction -- --ignored --exact extraction_throughput --nocapture --test-threads=1

use lumen_core::content::{extract, supported, EXTS, MAX_TEXT_CHARS};
use lumen_core::Kind;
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
            "A<!-- x > y -> 旧 -->B<script>if (a < b) f()</ScRiPt>C<style>p {}</STYLE>D",
            "ABCD",
        ),
        (
            "甲<script>skip</script:p>乙<style>skip</style >丙",
            "甲 乙丙",
        ),
        ("A<x:C>B</x:C>C<S>D</s>E<x:P>F</x:P>G", "A B C D EF G"),
        (
            "a<x:文:Br/>b<x:p data='a:br'>中</x:p>c</x:Td\tattr>d<x:TaB />尾",
            "a b中 c d 尾",
        ),
        (
            "a</p:span>b</divine>c<x:br data='尾' &amp; d",
            "abc<x:br data='尾' & d",
        ),
        ("a<style>hidden</style", "a</style"),
        ("a<!-- x > y -> still hidden", "a"),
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
fn normalization_preserves_ascii_and_unicode_boundaries() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.txt");
    for (input, expected) in [
        ("\0\tA\x7f\x1f B\r\n", "A B"),
        ("\x7f \t A B  C \tD\x1f E  F\x7f\0", "A B C D E F"),
        (" A  中 B \tC　 D  字 \n E", "A 中 B C D 字 E"),
        ("Άρθρο\u{387}  Ἀθήνα\t\u{1f71}", "Άρθρο· Ἀθήνα ά"),
        ("Қазақ  тілі\tа\u{483}\u{323}", "Қазақ тілі а\u{323}\u{483}"),
        ("𠮷田　ﾒﾓ\tｶﾞ  カ\u{3099}\u{2f800}", "𠮷田 ﾒﾓ ｶﾞ ガ丽"),
        ("📝  か\u{3099} ハ\u{309a} 가\u{11a8} 끝", "📝 が パ 각 끝"),
        (
            "e\u{301} 會議 📝 ガ 한글\tA\u{30a}\u{301}",
            "é 會議 📝 ガ 한글 Ǻ",
        ),
        (
            "会議 📝 \u{1100}\u{1161} 🍵\u{fe0f}",
            "会議 📝 가 🍵\u{fe0f}",
        ),
        ("\0会议　「預算」\x7f— café…　", "会议 「預算」 — café…"),
        ("中\u{a0}\u{85}文\u{2028}A\u{fffd}B", "中 文 A B"),
        ("A\u{30a} \u{212b} \u{1100}\u{1161} 📝", "Å Å 가 📝"),
        ("  e\u{301}\t\u{a0}u\u{308}\r\n　 ", "é ü"),
        ("e\u{301}e\u{301}中A\u{30a}\u{301}", "éé中Ǻ"),
        ("a\u{301}\u{323}  \t\u{2028}B", "ạ\u{301} B"),
        ("A\u{301}\u{30a}A\u{30a}\u{301}", "Á\u{30a}Ǻ"),
        (
            "A\u{30a}\u{300}\u{301}  a\u{323}\u{316}\u{302}\u{202f}한글",
            "Å\u{300}\u{301} ậ\u{316} 한글",
        ),
        ("a\u{301}\u{315}\u{323}\u{328}", "ą\u{323}\u{301}\u{315}"),
        (
            "A\u{305}\u{301}\tq\u{315}\u{316}\u{31b}\u{334}  a\u{327}\u{301}中",
            "A\u{305}\u{301} q\u{334}\u{31b}\u{316}\u{315} á\u{327}中",
        ),
        (
            "a\u{327}\u{301} e\u{302}\u{323}\tか\u{3099}",
            "á\u{327} ệ が",
        ),
        (
            "á\u{323}\u{315} A\u{344}\u{323}",
            "ạ\u{301}\u{315} Ạ\u{308}\u{301}",
        ),
        ("ハ\u{309a}\u{301} か\u{3099}\u{323}", "パ\u{301} が\u{323}"),
        ("e\u{301}  \t\u{1100}\u{1161}\u{11a8} ", "é 각"),
        ("e\u{301}📝\u{fffd}B", "é📝 B"),
        ("각가힣", "각가힣"),
        ("각\u{301}\u{323}각", "각\u{323}\u{301}각"),
        ("각ᆨ 가\u{301}ᆨ", "각ᆨ 가\u{301}ᆨ"),
        ("ᄀ\u{202f}ᅡ\u{2009}ᆨ", "ᄀ ᅡ ᆨ"),
        (
            "✈\u{fe0f}\u{200b}Й\u{205f}\u{fffd}Łódź",
            "✈\u{fe0f}\u{200b}Й Łódź",
        ),
        (
            "a\u{301}\u{323}  会议紀要\u{2028}\t  会議メモ か\u{3099}いよう",
            "ạ\u{301} 会议紀要 会議メモ がいよう",
        ),
        (
            "\u{212b} 🧑\u{200d}💻  팀 회의록 \u{1100}\u{1161}\u{11a8}  test",
            "Å 🧑\u{200d}💻 팀 회의록 각 test",
        ),
    ] {
        fs::write(&path, input).unwrap();
        assert_eq!(extract(&path, "txt").unwrap().as_deref(), Some(expected));
    }

    let prefix = "a".repeat(MAX_TEXT_CHARS - 1);
    for (tail, last) in [
        ("\x7fextra", ""),
        ("bc", "b"),
        ("e\u{301}x", "é"),
        ("A\u{30a}\u{301}x", "Ǻ"),
        ("a\u{301}\u{323}more", "ạ"),
        ("e\u{302}\u{323}", "ệ"),
        ("A\u{301}\u{30a}x", "Á"),
        ("a\u{327}\u{301}x", "á"),
        ("a\u{301}\u{315}\u{323}x", "ạ"),
        ("a\u{323}\u{316}\u{302}x", "ậ"),
        ("a\u{301}\u{315}\u{323}\u{328}x", "ą"),
        ("a\u{301}\u{315}\u{323}\u{316}\u{328}x", "ą"),
        ("A\u{305}\u{301}x", "A"),
        ("\u{fb1d}more", "\u{5d9}"),
        ("\u{2028}more", ""),
        ("か\u{3099}x", "が"),
        ("가\u{11a8}x", "각"),
        ("각가", "각"),
        ("각\u{301}x", "각"),
        ("각", "각"),
        ("\u{202f}각", ""),
        ("📝x", "📝"),
        ("𠮷田", "𠮷"),
        ("Α\u{301}𠮷", "Ά"),
        ("\u{1f71}Қ", "ά"),
        ("ｶﾞ", "ｶ"),
        (" \u{1100}\u{1161}", ""),
        (" \u{a0}e\u{301}", ""),
    ] {
        fs::write(&path, format!("{prefix}{tail}")).unwrap();
        assert_eq!(
            extract(&path, "txt").unwrap().unwrap(),
            format!("{prefix}{last}")
        );
    }

    // Discarded bytes extend the read window. A separator that occupies
    // the last slot still counts, even when the final trim removes it.
    for tail in ["\t  Z", " \x7fZ", "\r\n📝", "  \u{301}"] {
        fs::write(
            &path,
            format!("\x7f A  B\t\t{}{tail}", "x".repeat(MAX_TEXT_CHARS - 5)),
        )
        .unwrap();
        let text = extract(&path, "txt").unwrap().unwrap();
        assert_eq!(text.len(), MAX_TEXT_CHARS - 1);
        assert!(text.starts_with("A B ") && text[4..].bytes().all(|b| b == b'x'));
    }
}

#[test]
fn ascii_runs_across_blocks_and_the_character_limit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.txt");
    for padding in 0..8 {
        let leading = "\x7f".repeat(padding);
        let gap = " \r\n\0\t\x7f".repeat(4);
        let body = "x".repeat(MAX_TEXT_CHARS - 4);
        for (tail, expected) in [("Y\tZ", "Y"), ("\r\nYZ", ""), (" YZ", "")] {
            fs::write(&path, format!("{leading}AB{gap}{body}{tail}")).unwrap();
            assert_eq!(
                extract(&path, "txt").unwrap().unwrap(),
                format!("AB {body}{expected}")
            );
        }
    }
    fs::write(&path, "\0 \x7f\t".repeat(MAX_TEXT_CHARS)).unwrap();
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
            "ascii_prose",
            "md",
            16,
            1600,
            "The last draft of the annual report is ready for review. ",
            "The last draft of the annual report is ready for review. ",
        ),
        (
            "ascii_tsv",
            "tsv",
            16,
            3600,
            "2026\tQ4\twest\t42\tpaid\r\n",
            "2026 Q4 west 42 paid ",
        ),
        (
            "ascii_padded",
            "txt",
            16,
            2400,
            "Budget                  42     \t \r\n",
            "Budget 42 ",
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
            "bilingual",
            "txt",
            16,
            1800,
            "Meeting 纪要　「年度預算」— café…\r\n",
            "Meeting 纪要 「年度預算」— café… ",
        ),
        (
            "kana",
            "txt",
            16,
            2400,
            "会議メモ 本日は晴れです。\n",
            "会議メモ 本日は晴れです。 ",
        ),
        (
            "kana_nfd",
            "txt",
            16,
            2100,
            "か\u{3099}いよう 本日もハ\u{309a}ンを食へ\u{3099}た。\n",
            "がいよう 本日もパンを食べた。 ",
        ),
        (
            "kana_dense",
            "txt",
            12,
            1800,
            "カ\u{3099}イト\u{3099}　フ\u{309a}ロク\u{3099}ラム\tつつ\u{3099}く\n",
            "ガイド プログラム つづく ",
        ),
        (
            "hangul",
            "txt",
            16,
            2400,
            "한국어 한글 테스트\t회의록\r\n",
            "한국어 한글 테스트 회의록 ",
        ),
        (
            "korean_notes",
            "md",
            12,
            1200,
            "☑\u{fe0f}  회의 일정\u{202f}변경\t서울　09:30\u{2028}✈\u{fe0f} 부산\r\n",
            "☑\u{fe0f} 회의 일정 변경 서울 09:30 ✈\u{fe0f} 부산 ",
        ),
        (
            "jamo",
            "txt",
            12,
            1200,
            "한글 테스트\t회의록\r\n",
            "한글 테스트 회의록 ",
        ),
        (
            "jamo_mix",
            "txt",
            12,
            1200,
            "회의 서울 보고서  Budget\t预算\r\n",
            "회의 서울 보고서 Budget 预算 ",
        ),
        (
            "latin_ext",
            "txt",
            12,
            1200,
            "Łódź  Český Krumlov\tHồ Chí Minh\n",
            "Łódź Český Krumlov Hồ Chí Minh ",
        ),
        (
            "greek_cyrillic",
            "txt",
            12,
            1200,
            "Отчёт  Αθήνα\tΚόσμος\n",
            "Отчёт Αθήνα Κόσμος ",
        ),
        (
            "greek_extended",
            "txt",
            12,
            1200,
            "Άρθρο  Ἀθήνα\tᾠδή\n",
            "Άρθρο Ἀθήνα ᾠδή ",
        ),
        (
            "kazakh",
            "txt",
            12,
            1200,
            "Қазақ тілі  Алматы\tкездесу\n",
            "Қазақ тілі Алматы кездесу ",
        ),
        (
            "han_ext_b",
            "txt",
            12,
            1200,
            "会議記録　𠮷田\t𠮷野\n",
            "会議記録 𠮷田 𠮷野 ",
        ),
        (
            "halfwidth_kana",
            "txt",
            12,
            1200,
            "会議ﾒﾓ　ﾌﾟﾛｼﾞｪｸﾄ\t確認\n",
            "会議ﾒﾓ ﾌﾟﾛｼﾞｪｸﾄ 確認 ",
        ),
        (
            "symbols",
            "md",
            12,
            1200,
            "☑\u{fe0f}  工作计划\t✈\u{fe0f} Flight  Notes\r\n",
            "☑\u{fe0f} 工作计划 ✈\u{fe0f} Flight Notes ",
        ),
        (
            "spacing",
            "txt",
            12,
            1200,
            "2026\u{202f}年\u{2028}Q4\u{2009}总额\u{205f} 123\n",
            "2026 年 Q4 总额 123 ",
        ),
        (
            "emoji",
            "md",
            16,
            1800,
            "📝 Meeting 纪要　「年度預算」— café…\r\n",
            "📝 Meeting 纪要 「年度預算」— café… ",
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
            "mixed_nfc",
            "md",
            16,
            1200,
            "年度預算　Cafe\u{301}\t已通过。\r\n",
            "年度預算 Café 已通过。 ",
        ),
        (
            "reordered",
            "md",
            12,
            1200,
            "a\u{301}\u{323}  Meeting 纪要　「年度預算」— café…\r\n",
            "ạ\u{301} Meeting 纪要 「年度預算」— café… ",
        ),
        (
            "vietnamese_nfd",
            "txt",
            12,
            1200,
            "Vie\u{323}\u{302}t Nam  Ha\u{300} No\u{323}\u{302}i\tTa\u{302}\u{301}n\n",
            "Việt Nam Hà Nội Tấn ",
        ),
        (
            "extra_marks",
            "txt",
            12,
            1200,
            "a\u{301}\u{323}\u{315}  A\u{30a}\u{301}\u{323}\n",
            "ạ\u{301}\u{315} Ạ\u{30a}\u{301} ",
        ),
        (
            "accent_mix",
            "txt",
            12,
            1200,
            "Łódź  a\u{323}\u{302}\tA\u{30a}\u{301}\u{340}  Hồ Chí Minh\n",
            "Łódź ậ Ǻ\u{300} Hồ Chí Minh ",
        ),
        (
            "retained_marks",
            "txt",
            12,
            1200,
            "a\u{327}\u{301} A\u{305}\u{301}\tq\u{315}\u{316}\u{31b}\u{334}\n",
            "á\u{327} A\u{305}\u{301} q\u{334}\u{31b}\u{316}\u{315} ",
        ),
        (
            "accent_boundary",
            "txt",
            12,
            1200,
            "a\u{323}\u{316}\u{302}\tA\u{30a}\u{300}\u{301}　a\u{301}\u{315}\u{323}\u{328}\n",
            "ậ\u{316} Å\u{300}\u{301} ą\u{323}\u{301}\u{315} ",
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
            "html_tags",
            "html",
            12,
            1000,
            "<article><h1>報告</h1><div id='main'><p>one&nbsp;<a href='x'>link</a></p><br/><span>two</span></div></article>",
            "報告 one link two ",
        ),
        (
            "html_table",
            "html",
            12,
            1000,
            "<tr><td class='item'><b>Q4</b></td><td>预算</td><td><em>42</em></td></tr>",
            "Q4 预算 42 ",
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
        measure(dir.path(), label, ext, files, &bytes, expected);
    }

    // A late combining sequence must still compose with the preceding starter.
    let prefix = "Meeting 会议記錄   ".repeat(3000);
    let clean = "Meeting 会议記錄 ".repeat(3000);
    measure(
        dir.path(),
        "early_nfc",
        "txt",
        16,
        format!("A\u{30a}\u{301}{prefix}").as_bytes(),
        &format!("Ǻ{}", clean.trim_end()),
    );
    measure(
        dir.path(),
        "late_nfc",
        "txt",
        16,
        format!("{prefix}A\u{30a}\u{301}").as_bytes(),
        &format!("{clean}Ǻ"),
    );
}

fn measure(
    dir: &std::path::Path,
    label: &str,
    ext: &str,
    files: usize,
    bytes: &[u8],
    expected: &str,
) {
    let paths: Vec<_> = (0..files)
        .map(|i| dir.join(format!("{label}-{i}.{ext}")))
        .collect();
    for path in &paths {
        fs::write(path, bytes).unwrap();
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
        bytes.len(),
        expected.len(),
        rate * expected.len() as f64 / 1048576.0
    );
}

#[test]
fn office_variants_use_their_document_parts_only() {
    for &ext in EXTS {
        assert!(
            Kind::from_ext(ext).is_some(),
            "{ext} must reach the scanner"
        );
    }
    let dir = tempfile::tempdir().unwrap();
    let data = archive(&[
        ("word/document.xml", "<w:p>Letter</w:p>"),
        ("xl/sharedStrings.xml", "<sst><si><t>Budget</t></si></sst>"),
        ("ppt/slides/slide1.xml", "<a:t>Slides</a:t>"),
        ("content.xml", "<text:p>OpenDocument</text:p>"),
        ("word/vbaProject.bin", "ignored"),
        ("ppt/notesSlides/notesSlide1.xml", "ignored"),
        ("xl/externalLinks/externalLink1.xml", "ignored"),
    ]);
    for (exts, kind, expected) in [
        ("docx docm dotx dotm", Kind::Document, "Letter"),
        ("xlsx xlsm xltx xltm", Kind::Spreadsheet, "Budget"),
        (
            "pptx pptm potx potm ppsx ppsm",
            Kind::Presentation,
            "Slides",
        ),
        ("odt ott", Kind::Document, "OpenDocument"),
        ("ods ots", Kind::Spreadsheet, "OpenDocument"),
        ("odp otp", Kind::Presentation, "OpenDocument"),
    ] {
        for ext in exts.split_whitespace() {
            let path = dir.path().join(format!("sample.{ext}"));
            fs::write(&path, &data).unwrap();
            let ext = ext.to_ascii_uppercase();
            assert_eq!(Kind::from_ext(&ext), Some(kind), "{ext}");
            assert!(supported(&ext), "{ext}");
            assert_eq!(
                extract(&path, &ext).unwrap().as_deref(),
                Some(expected),
                "{ext}"
            );
        }
    }
    for ext in ["doc", "xls", "ppt", "xlsb", "zip"] {
        assert!(!supported(ext), "{ext}");
        assert_eq!(extract(&dir.path().join("sample.docx"), ext).unwrap(), None);
    }
}

#[test]
fn spreadsheet_combines_shared_and_inline_text_without_formulas_or_indices() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("budget.xlsx");
    let sheet = r#"<worksheet><sheetData><row>
      <c t="s"><v>0</v></c><c><f>SUM(A1:A4)</f><v>42000</v></c>
      <c t="inlineStr"><is><t>预算 &amp; sales</t></is></c>
      <c t="inlineStr"><is><r><t>年</t></r><r><t>報</t></r></is></c>
      <!-- <is><t>hidden</t></is> -->
      </row></sheetData></worksheet>"#;
    fs::write(&path, archive(&[("xl/worksheets/sheet2.xml", sheet)])).unwrap();
    assert_eq!(
        extract(&path, "xlsx").unwrap().as_deref(),
        Some("预算 & sales 年報")
    );
    fs::write(
        &path,
        archive(&[
            (
                "xl/worksheets/sheet10.xml",
                "<x:c t='inlineStr'><x:is><x:t>Last</x:t></x:is></x:c>",
            ),
            ("xl/worksheets/sheet2.xml", sheet),
            ("xl/worksheets/_rels/sheet1.xml.rels", sheet),
            (
                "xl/sharedStrings.xml",
                "<sst><si><t>First</t></si><si><t>Second</t></si></sst>",
            ),
        ]),
    )
    .unwrap();
    assert_eq!(
        extract(&path, "xlsx").unwrap().as_deref(),
        Some("First Second 预算 & sales 年報 Last")
    );
}

#[test]
fn shared_strings_keep_item_boundaries_and_resume_after_markup() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("strings.xlsx");
    let table = r#"<?xml version="1.0"?>
        <sst xmlns:x="urn:sheet">
        <si><t>first</t></si><si><t>预算</t></si><si><t></t></si>
        <si><t xml:space="preserve"> A &amp; B </t></si><si><t>&lt;si&gt;</t></si>
        <si><t>net</t></si><si><t xml:space="preserve"> 价格 </t></si>
        <si><r><t>R</t></r><r><t xml:space="preserve"> &amp; D </t></r><r><t>部</t></r></si>
        <!-- <si><t>hidden</t></si> -->
        <si><r><t>Cafe</t></r><r><rPr><b/></rPr><t>&#769;</t></r></si>
        <si><t>pre<!-- </t></si> -->fix</t></si><x:si><x:t>年報</x:t></x:si>
        <si><t>last</t></si><si><t>partial"#;
    let sheet = "<c t='s'><v>0</v></c><is><t>next</t></is>";
    let bytes = archive(&[
        ("xl/worksheets/sheet1.xml", sheet),
        ("xl/sharedStrings.xml", table),
    ]);
    fs::write(&path, bytes).unwrap();
    assert_eq!(
        extract(&path, "xlsx").unwrap().as_deref(),
        Some("first 预算 A & B <si> net 价格 R & D 部 Café prefix 年報 last partial next")
    );
}

#[test]
fn sparse_workbooks_keep_late_inline_text_and_skip_markup_decoys() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sparse.xlsx");
    // Both the shared-only sheet and the late inline value span many windows.
    let rows = "<row><c t='s'><v>0</v></c><c><v>19</v></c></row>".repeat(8000);
    let late = format!("<worksheet>{rows}<x:is><x:t>預算 &amp; sales</x:t></x:is></worksheet>");
    let decoys = r#"<worksheet>
        <!-- <is><t>comment</t></is> -->
        <![CDATA[<a:is><a:t>literal</a:t></a:is>]]>
        <is/><is><t>年</t><rPh><t>phonetic</t></rPh><r><t>报</t></r></is>
        <is><t><![CDATA[<ok>]]></t></is>
    </worksheet>"#;
    fs::write(
        &path,
        archive(&[
            ("xl/worksheets/sheet4.xml", decoys),
            ("xl/worksheets/sheet3.xml", &late),
            ("xl/worksheets/sheet2.xml", &rows),
            (
                "xl/worksheets/sheet1.xml",
                "<worksheet><autoFilter/></worksheet>",
            ),
            ("xl/sharedStrings.xml", "<sst><si><t>Budget</t></si></sst>"),
        ]),
    )
    .unwrap();
    assert_eq!(
        extract(&path, "xlsx").unwrap().as_deref(),
        Some("Budget 預算 & sales 年报 <ok>")
    );
}

#[test]
fn worksheet_keeps_split_inline_tags_and_ignores_split_decoys() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("split.xlsm");
    let window = 32 * 1024;
    let row = r#"<row hidden="1"><c><f>Sales!A1</f><v>2</v></c></row>"#;
    let rows = row.repeat((window - 64) / row.len());
    // Keep the worksheet above the 256 KiB threshold for windowed reads.
    let suffix = rows.repeat(8);
    for (start, rest, expected) in [
        ("<is>", "<t>Q1</t></is>", "Budget Q1 end"),
        (
            "<sheet:is>",
            "<sheet:t>年報</sheet:t></sheet:is>",
            "Budget 年報 end",
        ),
        ("<!--", "<is><t>wrong</t></is> -->", "Budget end"),
        ("<![CDATA[", "<x:is><t>wrong</t></x:is>]]>", "Budget end"),
    ] {
        for split in 0..=start.len() {
            let mut xml = format!("<worksheet>{rows}");
            xml.push_str(&" ".repeat(window - split - xml.len()));
            xml.push_str(start);
            xml.push_str(rest);
            xml.push_str(&suffix);
            xml.push_str("<is><t>end</t></is></worksheet>");
            fs::write(
                &path,
                archive(&[
                    ("xl/sharedStrings.xml", "<sst><si><t>Budget</t></si></sst>"),
                    ("xl/worksheets/sheet1.xml", &xml),
                ]),
            )
            .unwrap();
            assert_eq!(
                extract(&path, "xlsm").unwrap().as_deref(),
                Some(expected),
                "{start} split at {split}"
            );
        }
    }
}

#[test]
fn worksheet_keeps_early_text_when_a_long_comment_spans_windows() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("header.xlsx");
    let rows = "<row><c><v>42</v></c></row>".repeat(10_000);
    let comment = "<is><t>hidden</t></is>".repeat(3000);
    let sheet = format!(
        "<worksheet><is><t>Header</t></is>{rows}<!--{comment}-->\
         <is><r><t>年</t></r><r><t>報</t></r></is><is><t>unfinished"
    );
    fs::write(
        &path,
        archive(&[
            ("xl/sharedStrings.xml", "<sst><si><t>Budget</t></si></sst>"),
            ("xl/worksheets/sheet1.xml", &sheet),
            ("xl/worksheets/sheet2.xml", "<is><t>next</t></is>"),
        ]),
    )
    .unwrap();
    assert_eq!(
        extract(&path, "xlsx").unwrap().as_deref(),
        Some("Budget Header 年報 next")
    );
}

#[test]
fn worksheet_finds_inline_cells_between_formula_groups() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sections.xlsx");
    let rows = r#"<row hidden="1"><c><f>Sales!A1+Costs!B2</f><v>42</v></c></row>"#.repeat(100);
    let group = format!(
        "{rows}<!-- <is><t>hidden</t></is> -->\
         {rows}<x:is><x:t>預算 &amp; sales</x:t></x:is>\
         {rows}<![CDATA[<x:is><t>ignored</t></x:is>]]>\
         {rows}<is><r><t>Q</t></r><r><t>1</t></r></is>"
    );
    // "This" contains the same two bytes as the local name of an inline cell.
    for (count, source) in [(1, "Sales"), (16, "Sales"), (16, "This")] {
        let sheet = format!("<worksheet>{}{rows}</worksheet>", group.repeat(count))
            .replace("Sales!", &format!("{source}!"));
        fs::write(
            &path,
            archive(&[
                ("xl/worksheets/sheet1.xml", &sheet),
                ("xl/worksheets/sheet2.xml", "<is><t>end</t></is>"),
            ]),
        )
        .unwrap();
        let expected = format!("{}end", "預算 & sales Q1 ".repeat(count));
        assert_eq!(
            extract(&path, "xlsx").unwrap().as_deref(),
            Some(expected.as_str()),
            "{count} groups referencing {source}"
        );
    }
}

#[test]
fn worksheet_resumes_after_rich_cells_and_ignores_embedded_markers() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mixed.xlsx");
    let gap = "<row><c t='s'><v>0</v></c><c><f>A1</f><v>72</v></c></row>".repeat(1500);
    let xml = format!(
        r#"<worksheet xmlns:x="urn:sheet"><sheetData>
        <x:is><x:r><x:t>年</x:t></x:r><x:rPh><x:t>skip</x:t></x:rPh><x:t>報</x:t></x:is>
        {gap}<!-- </is><is><t>hidden</t></is> --><is><t>first</t></is>
        <is><t><![CDATA[</is>]]></t><r><t>!</t></r></is>
        {gap}<![CDATA[<is><t>hidden</t></is>]]><is/><is><t xml:space="preserve"> a </t><t>b</t></is>
        <is><t>c &amp; d</t></is><x:is><x:t>尾</x:t></x:is>
        <is><t>kept</t><!-- <is><t>unfinished</t></is>"#
    );
    let bytes = archive(&[
        ("xl/sharedStrings.xml", "<sst><si><t>Shared</t></si></sst>"),
        ("xl/worksheets/sheet1.xml", &xml),
        ("xl/worksheets/sheet2.xml", "<is><t>next</t></is>"),
    ]);
    fs::write(&path, bytes).unwrap();
    assert_eq!(
        extract(&path, "xlsx").unwrap().as_deref(),
        Some("Shared 年報 first </is>! a b c & d 尾 kept next")
    );
}

#[test]
fn worksheet_keeps_spaces_and_entities_across_formatted_runs() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("formatted.xlsx");
    let xml = r#"<worksheet xmlns:x="urn:sheet">
        <c t="inlineStr"><is><t xml:space="preserve"> A &amp; B </t></is></c>
        <c t='inlineStr'><is><r><t>pre</t></r><r><rPr><b/></rPr><t>fix</t></r>
            <r><t xml:space="preserve"> &lt;年&gt; </t></r><r><t>報</t></r></is></c>
        <c t="inlineStr" s="1"><!-- <is><t>hidden</t></is> --><x:is><x:t>tail</x:t></x:is></c>
        <c t="inlineStr"><![CDATA[<is><t>hidden</t></is>]]></c>
        <is><rPh><r><t>hidden</t></r></rPh><r><t>Cafe</t></r><r><t>&#769;</t></r></is>
        <is><t>left</t><t xml:space='preserve'> &amp; </t><t>right</t></is>
        <is><t xml:space="preserve">before<!-- </t></is> -->after</t></is>
        <is><r><t>one<![CDATA[&amp;]]>two</t></r></is>
        <is><t>last</t></is><is><r><t>unfinished"#;
    fs::write(&path, archive(&[("xl/worksheets/sheet1.xml", xml)])).unwrap();
    assert_eq!(
        extract(&path, "xlsx").unwrap().as_deref(),
        Some("A & B prefix <年> 報 tail Café left & right beforeafter one&amp;two last")
    );
}

#[test]
fn short_inline_runs_keep_utf8_entities_and_cell_boundaries() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("labels.xlsx");
    let labels = concat!(
        "<is><r><t>Q</t></r><r><t>4</t></r><r><t>年</t></r>",
        "<r><t>&amp;</t></r><r><t>A</t></r><rPh><t>X</t></rPh></is>",
        "<is><r><t>R</t></r><r><t></t></r><r><t>&#43;</t></r><r><t>D</t></r></is>",
        "<is><r><t xml:space=\"preserve\"> </t></r><r><t>é</t></r><r><t>!</t></r></is>",
    );
    let sheet = format!("{labels}<is><r><t>Z</t></r><r><t>?");
    let bytes = archive(&[
        ("xl/worksheets/sheet1.xml", &sheet),
        ("xl/worksheets/sheet2.xml", "<is><t>next</t></is>"),
    ]);
    fs::write(&path, bytes).unwrap();
    assert_eq!(
        extract(&path, "xlsx").unwrap().as_deref(),
        Some("Q4年&A R+D é! Z next")
    );
}

#[test]
fn inline_values_resume_at_entities_runs_and_incomplete_cells() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mixed.xlsx");
    let rows = concat!(
        "<c t='inlineStr'><is><t>甲</t></is></c><is><t></t></is>",
        "<is><t>&amp;A</t></is><is><t>B&#38;C</t></is>",
        "<is><t>co</t><r><t>s</t></r><r><t>t</t></r><rPh><t>skip</t></rPh></is>",
        "<is><t>pre<!-- hidden -->fix</t></is><is><t><![CDATA[<&>]]></t></is>",
        "<v>123</v><x:is><x:t>乙</x:t></x:is><is><t>last</t></is><is><t>unfinished"
    );
    fs::write(&path, archive(&[("xl/worksheets/sheet1.xml", rows)])).unwrap();
    assert_eq!(
        extract(&path, "xlsx").unwrap().as_deref(),
        Some("甲 &A B&C cost prefix <&> 乙 last")
    );
}

#[test]
fn inline_cells_keep_boundaries_across_plain_and_rich_text() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("runs.xltx");
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file(
        "xl/worksheets/sheet1.xml",
        zip::write::SimpleFileOptions::default(),
    )
    .unwrap();
    zip.write_all(b"<is><t>Cafe&#769; &amp; tea</t></is><is><t></t></is>")
        .unwrap();
    zip.write_all(b"<c><v>42</v></c><is><t>bad\xffbyte</t></is>")
        .unwrap();
    zip.write_all(
        br#"<is><r><t xml:space="preserve">a </t></r><r><t>b</t></r></is>
        <is><t>last</t></is><is><t>unfinished"#,
    )
    .unwrap();
    fs::write(&path, zip.finish().unwrap().into_inner()).unwrap();
    assert_eq!(
        extract(&path, "xltx").unwrap().as_deref(),
        Some("Café & tea bad byte a b last")
    );
}

#[test]
#[ignore]
fn package_throughput() {
    let dir = tempfile::tempdir().unwrap();
    let slides: Vec<_> = (1..=64)
        .rev()
        .map(|i| {
            (
                format!("ppt/slides/slide{i}.xml"),
                format!("<a:p><a:t>Page {i}</a:t></a:p>"),
            )
        })
        .collect();
    let parts: Vec<_> = slides
        .iter()
        .map(|(name, text)| (name.as_str(), text.as_str()))
        .collect();
    let expected = (1..=64)
        .map(|i| format!("Page {i}"))
        .collect::<Vec<_>>()
        .join(" ");
    measure(
        dir.path(),
        "slides64",
        "pptx",
        8,
        &archive(&parts),
        &expected,
    );

    let sheet = "<row><c t='s'><v>0</v></c><c><v>347</v></c></row>".repeat(1500);
    let shared = archive(&[
        ("xl/sharedStrings.xml", "<sst><si><t>Budget</t></si></sst>"),
        ("xl/worksheets/sheet1.xml", &sheet),
    ]);
    measure(dir.path(), "shared", "xlsx", 48, &shared, "Budget");

    let sparse =
        format!("{sheet}<row><c t='inlineStr'><x:is><x:t>預算 &amp; sales</x:t></x:is></c></row>");
    let mixed = archive(&[
        ("xl/sharedStrings.xml", "<sst><si><t>Budget</t></si></sst>"),
        ("xl/worksheets/sheet1.xml", &sparse),
    ]);
    measure(
        dir.path(),
        "sparse",
        "xlsx",
        48,
        &mixed,
        "Budget 預算 & sales",
    );

    // Cross-sheet formulas and row attributes contain many '!' and 'i'
    // bytes. A late inline string must still be found after many windows.
    let mut formulas = String::from("<worksheet><sheetData>");
    let mut sections = formulas.clone();
    for i in 1..=10_000 {
        use std::fmt::Write;
        let start = formulas.len();
        write!(
            formulas,
            r#"<row r="{i}" customHeight="1"><c r="A{i}"><f>Sales!A{i}+Costs!B{i}</f><v>347</v></c></row>"#
        )
        .unwrap();
        if (i - 1) % 125 == 0 {
            sections.push_str("<row><c t='inlineStr'><is><t>Sales</t></is></c></row>");
        }
        sections.push_str(&formulas[start..]);
        if i == 2000 {
            let small = format!("{formulas}</sheetData></worksheet>");
            let bytes = archive(&[
                ("xl/sharedStrings.xml", "<sst><si><t>Budget</t></si></sst>"),
                ("xl/worksheets/sheet1.xml", &small),
            ]);
            measure(dir.path(), "small_formulas", "xlsx", 12, &bytes, "Budget");
        }
    }
    sections.push_str("</sheetData></worksheet>");
    let bytes = archive(&[("xl/worksheets/sheet1.xml", &sections)]);
    measure(
        dir.path(),
        "sections",
        "xlsx",
        4,
        &bytes,
        "Sales ".repeat(80).trim_end(),
    );
    let prefixed = sections
        .replace("<worksheet>", r#"<worksheet xmlns:x="urn:sheet">"#)
        .replace(
            "<is><t>Sales</t></is>",
            "<x:is><x:t>年報 &amp; Q2</x:t></x:is>",
        );
    for (label, sheet) in [
        ("prefix_sections", prefixed.as_str()),
        ("prefix_collisions", &prefixed.replace("Sales!", "This!")),
    ] {
        let bytes = archive(&[("xl/worksheets/sheet1.xml", sheet)]);
        measure(
            dir.path(),
            label,
            "xlsx",
            4,
            &bytes,
            "年報 & Q2 ".repeat(80).trim_end(),
        );
    }
    formulas
        .push_str("<row><c t='inlineStr'><is><t>年報</t></is></c></row></sheetData></worksheet>");
    let late = archive(&[
        ("xl/sharedStrings.xml", "<sst><si><t>Budget</t></si></sst>"),
        ("xl/worksheets/sheet1.xml", &formulas),
    ]);
    measure(dir.path(), "formulas", "xlsx", 4, &late, "Budget 年報");

    // An inline heading should not force buffering the formula rows.
    formulas.insert_str(
        "<worksheet><sheetData>".len(),
        "<row><c t='inlineStr'><is><t>Sales</t></is></c></row>",
    );
    let headed = archive(&[
        ("xl/sharedStrings.xml", "<sst><si><t>Budget</t></si></sst>"),
        ("xl/worksheets/sheet1.xml", &formulas),
    ]);
    measure(
        dir.path(),
        "headed",
        "xlsx",
        4,
        &headed,
        "Budget Sales 年報",
    );
}

#[test]
#[ignore]
fn shared_string_throughput() {
    use std::fmt::Write as _;

    let dir = tempfile::tempdir().unwrap();
    let mut sheet = String::new();
    for i in 0..1500 {
        write!(sheet, "<row><c t='s'><v>{i}</v></c></row>").unwrap();
    }
    for label in [
        "sst_plain",
        "sst_escaped",
        "sst_rich",
        "sst_mixed",
        "sst_preserve",
        "sst_rich_space",
    ] {
        let mut table = String::from(r#"<?xml version="1.0"?><sst uniqueCount="1500">"#);
        let mut expected = String::new();
        for i in 0..1500 {
            match label {
                "sst_escaped" => {
                    write!(table, "<si><t>R&amp;D {i}</t></si>").unwrap();
                    write!(expected, "R&D {i} ").unwrap();
                }
                "sst_rich" => {
                    write!(table, "<si><r><t>Item</t></r><r><t>{i}</t></r></si>").unwrap();
                    write!(expected, "Item{i} ").unwrap();
                }
                "sst_mixed" if i % 5 == 0 => {
                    write!(table, r#"<si><r><rPr><b/></rPr><t>年報</t></r><r><t xml:space="preserve"> {i}</t></r></si>"#).unwrap();
                    write!(expected, "年報 {i} ").unwrap();
                }
                "sst_preserve" => {
                    write!(table, r#"<si><t xml:space="preserve"> Item {i} </t></si>"#).unwrap();
                    write!(expected, "Item {i} ").unwrap();
                }
                "sst_rich_space" => {
                    write!(
                        table,
                        r#"<si><r><t>Item</t></r><r><t xml:space="preserve"> {i}</t></r></si>"#
                    )
                    .unwrap();
                    write!(expected, "Item {i} ").unwrap();
                }
                _ => {
                    write!(table, "<si><t>Item {i}</t></si>").unwrap();
                    write!(expected, "Item {i} ").unwrap();
                }
            }
        }
        table.push_str("</sst>");
        let bytes = archive(&[
            ("xl/sharedStrings.xml", &table),
            ("xl/worksheets/sheet1.xml", &sheet),
        ]);
        measure(dir.path(), label, "xlsx", 12, &bytes, expected.trim_end());
    }
}

#[test]
#[ignore]
fn inline_throughput() {
    let dir = tempfile::tempdir().unwrap();
    let inline = "<row><c t='inlineStr'><is><t>預算</t></is></c></row>".repeat(1500);
    let bytes = archive(&[("xl/worksheets/sheet1.xml", &inline)]);
    measure(
        dir.path(),
        "inline",
        "xlsx",
        12,
        &bytes,
        "預算 ".repeat(1500).trim_end(),
    );
}

#[test]
#[ignore]
fn prefixed_inline_throughput() {
    let dir = tempfile::tempdir().unwrap();
    let numeric = "<row><c><v>347</v></c></row>".repeat(15);
    let gap = numeric.as_str();
    let plain = ("", "年報");
    let preserved = (r#" xml:space="preserve""#, " 年報 ");
    for (label, prefix, gap, (attr, value)) in [
        ("sparse_prefixed", "x:", gap, plain),
        ("sparse_prefixed_ns1", "ns1:", gap, plain),
        ("sparse_plain", "", gap, plain),
        ("dense_prefixed", "x:", "", plain),
        ("sparse_preserve_x", "x:", gap, preserved),
        ("sparse_preserve_ns1", "ns1:", gap, preserved),
        ("dense_preserve_x", "x:", "", preserved),
    ] {
        let row = format!(
            "{gap}<row><c t='inlineStr'><{prefix}is><{prefix}t{attr}>{value}</{prefix}t></{prefix}is></c></row>"
        );
        let sheet = format!(
            "<worksheet xmlns:x='urn:sheet' xmlns:ns1='urn:sheet'><sheetData>{}</sheetData></worksheet>",
            row.repeat(1024)
        );
        let bytes = archive(&[("xl/worksheets/sheet1.xml", &sheet)]);
        measure(
            dir.path(),
            label,
            "xlsx",
            6,
            &bytes,
            "年報 ".repeat(1024).trim_end(),
        );
    }
}

#[test]
#[ignore]
fn mixed_worksheet_throughput() {
    let dir = tempfile::tempdir().unwrap();
    let header = "<row><c t='inlineStr'><is><r><t>Q</t></r><r><t>1</t></r></is></c></row>";
    let shared = "<row><c t='s'><v>0</v></c><c><v>347</v></c></row>";
    let plain = "<row><c t='inlineStr'><is><t>預算</t></is></c></row>";
    for (label, rows, expected) in [
        ("rich_shared", shared.repeat(1500), String::new()),
        ("rich_plain", plain.repeat(1500), "預算 ".repeat(1500)),
        ("rich_dense", header.repeat(1500), "Q1 ".repeat(1500)),
        (
            "rich_labels",
            concat!(
                "<row><c t='inlineStr'><is><r><t>年報</t></r><r><t>-</t></r>",
                "<r><t>Q</t></r><r><t>4</t></r><r><t>&amp;</t></r><r><t>A</t></r></is></c></row>",
            )
            .repeat(1500),
            "年報-Q4&A ".repeat(1500),
        ),
        (
            "inline_mixed",
            r#"<row><c r="A1" t="inlineStr" s="3"><is><t>January</t></is></c><c t="inlineStr"><is><t>R&amp;D</t></is></c><c><is><t>年</t><r><t>報</t></r></is></c></row>"#.repeat(500),
            "January R&D 年報 ".repeat(500),
        ),
        (
            "preserve",
            r#"<row><c t="inlineStr"><is><t xml:space="preserve"> 年報 </t></is></c></row>"#.repeat(1500),
            "年報 ".repeat(1500),
        ),
        (
            "styled",
            r#"<row><c t="inlineStr"><is><r><rPr><b/></rPr><t>R&amp;D</t></r><r><t xml:space="preserve"> 預算</t></r></is></c></row>"#.repeat(1500),
            "R&D 預算 ".repeat(1500),
        ),
    ] {
        let sheet = format!("<worksheet><sheetData>{header}{rows}{plain}</sheetData></worksheet>");
        let bytes = archive(&[
            ("xl/sharedStrings.xml", "<sst><si><t>Budget</t></si></sst>"),
            ("xl/worksheets/sheet1.xml", &sheet),
        ]);
        measure(
            dir.path(),
            label,
            "xlsx",
            12,
            &bytes,
            &format!("Budget Q1 {expected}預算"),
        );
    }
}

#[test]
fn legacy_workbooks_refresh_once_and_keep_searchable_text_until_publish() {
    use lumen_core::{index::NewFile, index_content, Index, SearchRequest};
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };

    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("index.db")).unwrap();
    index.set_content_search(true);
    let sheet = (
        "xl/worksheets/sheet1.xml",
        "<c t='inlineStr'><is><t>Orchard</t></is></c>",
    );
    let shared = ("xl/sharedStrings.xml", "<sst><si><t>Budget</t></si></sst>");
    for (name, data) in [
        ("a.xlsx", archive(&[sheet])),
        ("b.xlsx", archive(&[shared, sheet])),
        ("c.XLSM", archive(&[sheet])),
        ("d.txt", b"unchanged".to_vec()),
    ] {
        let path = dir.path().join(name);
        fs::write(&path, data).unwrap();
        fs::File::open(&path).unwrap().sync_all().unwrap();
        let kind = Kind::from_ext(path.extension().unwrap().to_str().unwrap()).unwrap();
        index
            .insert_files(&[NewFile::from_path(&path, kind, &path.metadata().unwrap()).unwrap()])
            .unwrap();
    }
    index.conn().execute_batch(
        "INSERT INTO content(id,mtime,size,body)
           SELECT id,mtime,size,CASE name WHEN 'a.xlsx' THEN '' WHEN 'b.xlsx' THEN 'Budget' ELSE 'unchanged' END
           FROM files WHERE ext <> 'xlsm';
         INSERT INTO content_fts(rowid,toks) SELECT id,body FROM content WHERE body <> '';
         INSERT INTO vectors(id,mtime,size,model,vec) SELECT id,mtime,size,1,x'01' FROM files;"
    ).unwrap();
    let hits = |q: &str| {
        index
            .search(&SearchRequest {
                query: q.into(),
                limit: 10,
                ..Default::default()
            })
            .unwrap()
            .total
    };
    let run = || index_content(&index, Arc::new(AtomicBool::new(false)), |_| {});
    assert_eq!(hits("orchard"), 0);
    let stop = Arc::new(AtomicBool::new(false));
    let report = index_content(&index, stop.clone(), |_| {
        stop.store(true, Ordering::Release)
    })
    .unwrap();
    assert!(report.cancelled);
    assert_eq!(hits("budget"), 1);
    index.conn().execute_batch(
        "CREATE TRIGGER reject_refresh BEFORE UPDATE ON content BEGIN SELECT RAISE(ABORT, 'retry'); END;"
    ).unwrap();
    assert!(run().is_err());
    assert_eq!(hits("budget"), 1);
    assert_eq!(hits("orchard"), 0);
    index
        .conn()
        .execute_batch("DROP TRIGGER reject_refresh")
        .unwrap();
    let report = run().unwrap();
    assert_eq!((report.read, report.with_text, report.failed), (3, 3, 0));
    assert_eq!(hits("orchard"), 3);
    assert_eq!(hits("budget"), 1);
    assert_eq!(hits("unchanged"), 1);
    let retained: String = index
        .conn()
        .query_row(
            "SELECT group_concat(name) FROM files JOIN vectors USING(id)",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(retained, "d.txt");
    assert_eq!(run().unwrap().read, 0);
}

#[test]
fn large_packages_still_seek_and_ignore_unrelated_entries() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("report.xlsm");
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    zip.start_file("xl/vbaProject.bin", options).unwrap();
    zip.write_all(&vec![b'x'; 300 * 1024]).unwrap();
    zip.start_file("xl/worksheets/sheet1.xml", options).unwrap();
    zip.write_all(b"<c t='inlineStr'><is><t>Cafe&#769;</t><rPh><t>ignore</t></rPh><r><t><![CDATA[ & tea]]></t></r></is></c>").unwrap();
    fs::write(&path, zip.finish().unwrap().into_inner()).unwrap();
    assert_eq!(
        extract(&path, "xlsm").unwrap().as_deref(),
        Some("Café & tea")
    );
    let cloud = dir.path().join(".report.xlsm.icloud");
    fs::rename(path, &cloud).unwrap();
    assert!(extract(&cloud, "xlsm").is_err());
}
