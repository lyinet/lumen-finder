//! This binary owns the process-wide embedder for the duration of the test.
use lumen_core::index::NewFile;
use lumen_core::semantic::{clear_vectors, Model};
use lumen_core::{semantic_search, set_embedder, Embedder, Index, Kind, SemanticRequest};
use std::sync::Arc;

struct Axis;

impl Embedder for Axis {
    fn embed(&self, items: &[(Model, String)]) -> anyhow::Result<Vec<Option<Vec<f32>>>> {
        Ok(items.iter().map(|_| Some(vec![1.0, 0.0])).collect())
    }
}

#[test]
fn tied_page_and_evidence_follow_the_committed_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("index.db");
    let index = Index::open(&path).unwrap();
    let files: Vec<_> = (1..=600)
        .map(|id| NewFile {
            path: format!("/docs/note-{id}.txt"),
            name: format!("note-{id}.txt"),
            name_py: String::new(),
            parent: "/docs".into(),
            ext: "txt".into(),
            kind: Kind::Document,
            size: 1,
            mtime: if id > 590 { 2 } else { 1 },
            ctime: 1,
            cloud: false,
        })
        .collect();
    index.insert_files(&files).unwrap();
    // Unit scale, signed bytes [1, 0]. Include an empty vector and a
    // dimension mismatch between usable vectors in the packed buffer.
    index
        .conn()
        .execute_batch(
            "INSERT INTO vectors SELECT id,mtime,size,1,x'0000803f0100' FROM files;
         UPDATE vectors SET vec=x'' WHERE id=4;
         UPDATE vectors SET vec=x'00' WHERE id=5;
         INSERT INTO name_vectors SELECT id,mtime,size,0,vec FROM vectors WHERE id=6;",
        )
        .unwrap();
    set_embedder(Some(Arc::new(Axis)));
    let ask = |index: &Index, query: &str, limit| {
        semantic_search(
            index,
            &SemanticRequest {
                query: query.into(),
                limit,
                ..Default::default()
            },
        )
        .unwrap()
    };
    let first = ask(&index, "snow", 0);
    assert_eq!((first.indexed, first.hits.len()), (599, 40));
    let expected: Vec<_> = (591..=600)
        .chain((1..=32).filter(|i| *i != 4 && *i != 5))
        .collect();
    assert_eq!(
        first.hits.iter().map(|h| h.file.id).collect::<Vec<_>>(),
        expected
    );
    assert_eq!(ask(&index, "snow", usize::MAX).hits.len(), 200);
    assert_eq!(
        ask(&index, "snow name:note-389.txt", 1).hits[0].file.id,
        389
    );

    // No vec_rev or count change. A write through the main connection
    // must be visible only after commit, including its keyword evidence.
    index
        .conn()
        .execute("UPDATE files SET name='snow.txt' WHERE id=580", [])
        .unwrap();
    let top = ask(&index, "snow", 1);
    let hit = &top.hits[0];
    assert_eq!((hit.file.id, hit.file.name.as_str()), (580, "snow.txt"));
    assert_eq!(
        (hit.score, hit.evidence.semantic, hit.evidence.keyword),
        (1.0, 1.0, 1.0)
    );

    let other = Index::open(&path).unwrap();
    let mut writer = other.conn();
    let tx = writer.transaction().unwrap();
    tx.execute("UPDATE vectors SET vec=x'0000803fff00' WHERE id=580", [])
        .unwrap();
    assert_eq!(ask(&index, "snow", 1).hits[0].file.id, 580);
    tx.commit().unwrap();
    drop(writer);
    assert_eq!(ask(&index, "snow", 1).hits[0].file.id, 591);
    assert_eq!(ask(&other, "snow", 1).hits[0].file.id, 591);
    index.set_content_search(false);
    let names = ask(&index, "snow", 1);
    assert_eq!((names.indexed, names.hits[0].file.id), (1, 6));
    assert_eq!(names.hits[0].evidence.semantic, 0.85);
    assert_eq!(ask(&index, "雪", 1).hits[0].evidence.semantic, 1.0);
    index.set_content_search(true);
    assert_eq!(ask(&index, "snow", 1).indexed, 599);
    clear_vectors(&index).unwrap();
    assert_eq!(ask(&index, "snow", 1).indexed, 0);
    assert!(ask(&other, "snow", 1).hits.is_empty());
    set_embedder(None);
}
