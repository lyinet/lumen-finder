use super::read_text;

#[test]
fn bounded_text_rejects_binary_but_keeps_utf16() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.txt");
    for bytes in [
        b"fox\0xyz".as_slice(),
        b"PK\x03\x04fox",
        b"\x01\x02fox",
        b"%PDF-1.5 fox",
    ] {
        std::fs::write(&path, bytes).unwrap();
        assert!(read_text(&path, bytes.len() as u64).unwrap().is_empty());
    }
    let utf16: Vec<_> = "\u{feff}fox 合同"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    std::fs::write(&path, &utf16).unwrap();
    assert_eq!(read_text(&path, utf16.len() as u64).unwrap(), "fox 合同");
}
