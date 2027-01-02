use super::*;
use std::fs;
use std::io::{Cursor, Write};
use std::os::unix::fs::symlink;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

struct Tree(PathBuf);
impl Drop for Tree {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn make_archive(files: &[(&str, &[u8])], stored: bool) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let method = if stored {
        CompressionMethod::Stored
    } else {
        CompressionMethod::Deflated
    };
    let options = SimpleFileOptions::default().compression_method(method);
    for (name, data) in files {
        if name.ends_with('/') {
            zip.add_directory(*name, options).unwrap();
        } else if *name == "link" {
            zip.add_symlink(*name, "../outside", options).unwrap();
        } else {
            zip.start_file(*name, options).unwrap();
            zip.write_all(data).unwrap();
        }
    }
    zip.set_comment("synthetic");
    zip.finish().unwrap().into_inner()
}

impl Tree {
    fn new(bytes: &[u8]) -> Self {
        let path = std::env::temp_dir().join(format!(
            "lumen-zip-{}-{}",
            std::process::id(),
            std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        fs::create_dir(&path).unwrap();
        let tree = Self(path.canonicalize().unwrap());
        fs::create_dir(tree.out()).unwrap();
        tree.replace(bytes);
        tree
    }
    fn replace(&self, bytes: &[u8]) {
        let mut file = File::create(self.0.join("test.ZIP")).unwrap();
        file.write_all(bytes).unwrap();
        file.sync_all().unwrap();
    }
    fn out(&self) -> PathBuf {
        self.0.join("out")
    }
    fn call(&self, extract: Option<Extraction>) -> Result<Reply> {
        run(Request {
            id: 1,
            path: self.0.join("test.ZIP").to_str().unwrap().into(),
            extract,
        })
    }
    fn list(&self) -> (String, Vec<Entry>) {
        let Reply::Listing { revision, entries } = self.call(None).unwrap() else {
            panic!()
        };
        (revision, entries)
    }
    fn extract(&self, revision: &str, index: usize) -> Result<Reply> {
        self.call(Some(Extraction {
            revision: revision.into(),
            index,
            directory: self.out(),
        }))
    }
    fn assert_empty(&self) {
        assert_eq!(fs::read_dir(self.out()).unwrap().count(), 0);
    }
}

#[test]
fn browses_and_extracts_one_leaf_without_recreating_archive_directories() {
    for stored in [true, false] {
        let data = make_archive(
            &[
                ("docs/", b""),
                ("docs/资料.txt", b"hello"),
                ("other/second", b"x"),
                ("empty", b""),
            ],
            stored,
        );
        let tree = Tree::new(&data);
        let (revision, entries) = tree.list();
        assert_eq!(entries.len(), 4);
        assert_eq!(entries[1].name, "docs/资料.txt");
        assert_eq!(entries[1].size, 5);
        assert!(entries[1].compressed > 0);
        assert_eq!(tree.extract(&revision, 0).unwrap_err(), Error::Folder);
        let Reply::Extracted { path } = tree.extract(&revision, 1).unwrap() else {
            panic!()
        };
        assert_eq!(path, tree.out().join("资料.txt"));
        assert_eq!(fs::read(path).unwrap(), b"hello");
        assert_eq!(fs::read_dir(tree.out()).unwrap().count(), 1);
        tree.extract(&revision, 3).unwrap();
        assert_eq!(fs::metadata(tree.out().join("empty")).unwrap().len(), 0);
    }
}

#[test]
fn rejects_traversal_absolute_windows_and_links_even_if_invoked_directly() {
    let paths = [
        "../escape",
        "dir/../escape",
        "/absolute",
        "C:/root",
        "a\\..\\bad",
        "//server/b",
        "a//b",
        "./dot",
        "link",
    ];
    let files: Vec<_> = paths.iter().map(|v| (*v, &b"bad"[..])).collect();
    let tree = Tree::new(&make_archive(&files, true));
    let (rev, entries) = tree.list();
    for (index, entry) in entries.iter().enumerate() {
        assert_eq!(entry.issue, Some(Error::Unsafe), "{}", entry.name);
        assert_eq!(tree.extract(&rev, index).unwrap_err(), Error::Unsafe);
    }
    tree.assert_empty();
    assert!(!tree.0.join("escape").exists());
}

#[test]
fn refuses_existing_files_dangling_links_and_symlinked_directories() {
    let tree = Tree::new(&make_archive(
        &[
            ("one/data", b"first"),
            ("two/data", b"second"),
            ("link.txt", b"value"),
        ],
        true,
    ));
    let (rev, _) = tree.list();
    tree.extract(&rev, 0).unwrap();
    assert_eq!(tree.extract(&rev, 1).unwrap_err(), Error::Exists);
    assert_eq!(fs::read(tree.out().join("data")).unwrap(), b"first");
    symlink("../absent", tree.out().join("link.txt")).unwrap();
    assert_eq!(tree.extract(&rev, 2).unwrap_err(), Error::Exists);
    assert!(!tree.0.join("absent").exists());
    assert_eq!(fs::read_dir(tree.out()).unwrap().count(), 2);
    symlink(&tree.0, tree.0.join("alias")).unwrap();
    let attempt = Extraction {
        revision: rev,
        index: 0,
        directory: tree.0.join("alias/out"),
    };
    assert_eq!(tree.call(Some(attempt)).unwrap_err(), Error::Write);
}

fn central(bytes: &[u8]) -> usize {
    bytes.windows(4).position(|s| s == b"PK\x01\x02").unwrap()
}

#[test]
fn limits_directory_count_declared_sizes_ratio_and_actual_output() {
    let data = make_archive(&[("big", &[0; 65536])], false);
    let tree = Tree::new(&data);
    let (rev, entries) = tree.list();
    assert_eq!(entries[0].issue, Some(Error::Limit));
    assert_eq!(tree.extract(&rev, 0).unwrap_err(), Error::Limit);
    for value in [MAX_MEMBER as u32 + 1, 4] {
        let mut forged = data.clone();
        let pos = central(&data);
        forged[pos + 24..pos + 28].copy_from_slice(&value.to_le_bytes());
        forged[22..26].copy_from_slice(&value.to_le_bytes());
        tree.replace(&forged);
        let (rev, entries) = tree.list();
        if value == 4 {
            assert_eq!(entries[0].issue, None);
        }
        assert_eq!(tree.extract(&rev, 0).unwrap_err(), Error::Limit);
        tree.assert_empty();
    }
    let end = data.len() - 22 - "synthetic".len();
    let mut forged = data.clone();
    forged[end + 10..end + 12].copy_from_slice(&10001u16.to_le_bytes());
    tree.replace(&forged);
    assert_eq!(tree.call(None).unwrap_err(), Error::Limit);
    let mut forged = data;
    forged[end + 12..end + 16].copy_from_slice(&(MAX_DIRECTORY as u32 + 1).to_le_bytes());
    tree.replace(&forged);
    assert_eq!(tree.call(None).unwrap_err(), Error::Limit);
}

#[test]
fn corrupt_payload_mismatched_local_header_and_stale_selection_never_publish() {
    let mut bytes = make_archive(&[("data", b"synthetic text")], true);
    let tree = Tree::new(&bytes);
    let (old, _) = tree.list();
    tree.replace(b"not a zip");
    assert_eq!(tree.extract(&old, 0).unwrap_err(), Error::Changed);
    assert_eq!(tree.call(None).unwrap_err(), Error::Invalid);
    bytes[34] ^= 1;
    tree.replace(&bytes);
    let (rev, _) = tree.list();
    assert_eq!(tree.extract(&rev, 0).unwrap_err(), Error::Invalid);
    tree.assert_empty();
    bytes[30..34].copy_from_slice(b"../x");
    tree.replace(&bytes);
    let (rev, _) = tree.list();
    assert_eq!(tree.extract(&rev, 0).unwrap_err(), Error::Invalid);
    assert_eq!(tree.extract(&rev, 99).unwrap_err(), Error::Changed);
    tree.assert_empty();
}

// The local header and central directory can agree on a length that includes
// padding after the final Deflate block. The payload and its CRC stay valid.
fn check_deflate_padding(payload: &[u8], expected: Error) {
    let mut data = make_archive(&[("sample.txt", payload)], false);
    let before = central(&data);
    let actual = u32_at(&data, before + 20);
    let declared = actual + 1024;
    assert_eq!(u16_at(&data, 8), 8);
    assert_eq!(u32_at(&data, 18), actual);
    assert_eq!(
        payload.len() as u64 > actual as u64 * MAX_RATIO,
        expected == Error::Limit
    );
    data.splice(before..before, [0u8; 1024]);
    let after = before + 1024;
    let end = data.len() - 22 - "synthetic".len();
    data[18..22].copy_from_slice(&declared.to_le_bytes());
    data[after + 20..after + 24].copy_from_slice(&declared.to_le_bytes());
    data[end + 16..end + 20].copy_from_slice(&(after as u32).to_le_bytes());
    let tree = Tree::new(&data);
    let (rev, entries) = tree.list();
    assert_eq!(entries[0].issue, None);
    let outcome = tree.extract(&rev, 0).map(|_| ());
    let published = tree.out().join("sample.txt").exists();
    assert_eq!(
        (outcome, published),
        (Err(expected), false),
        "output={}, stream={actual}, declared={declared}",
        payload.len()
    );
    tree.assert_empty();
}

#[test]
fn deflate_padding_cannot_hide_excessive_ratio() {
    check_deflate_padding(&[0; 65536], Error::Limit);
}

#[test]
fn deflate_padding_is_invalid_even_within_ratio_limit() {
    check_deflate_padding(b"synthetic sample", Error::Invalid);
}

mod workbench;
