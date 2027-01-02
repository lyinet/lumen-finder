use super::*;
use crate::config::{CollectionCondition, ConditionGroup};
use crate::search::Sort;
use crate::Kind;

const PARENT: &str = "/virtual/100%_ '资料' [a]";
const CHILD: &str = "/virtual/100%_ '资料' [a]/nested";
const OTHER: &str = "/other/100%_ '资料' [a]";
const JAN: i64 = 1_704_067_200;

fn populate(index: &Index) {
    let mut db = index.conn();
    let tx = db.transaction().unwrap();
    for i in 0..107 {
        let (parent, ext, kind) = match i {
            0..=100 => (PARENT, "pdf", Kind::Pdf),
            101..=102 => (CHILD, "pdf", Kind::Pdf),
            103 => (OTHER, "pdf", Kind::Pdf),
            104 => (PARENT, "jpg", Kind::Image),
            105 => (CHILD, "ts", Kind::Video),
            _ => ("/", "html", Kind::Document),
        };
        let name = format!("report-{i}.{ext}");
        tx.execute(
            "INSERT INTO files(path,name,parent,ext,kind,size,mtime,ctime,first_gen,seen_gen,changed_gen)
             VALUES(?1,?2,?3,?4,?5,?6,?7,1,1,1,1)",
            rusqlite::params![format!("{}/{name}",parent.trim_end_matches('/')), name, parent, ext,
                kind.as_i64(), i*1024, JAN+i],
        ).unwrap();
    }
    tx.commit().unwrap();
}

#[test]
fn totals_cover_all_pages_and_respect_syntax_and_facets() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("summary.db")).unwrap();
    populate(&index);
    let mut req = SearchRequest {
        query: "report type:pdf ext:pdf size:>=1KB date:2024".into(),
        limit: 1,
        offset: 80,
        names_only: true,
        ..Default::default()
    };
    let groups = index.search_folders(&req, ResultType::Documents).unwrap();
    assert_eq!(groups.len(), 3);
    assert_eq!(
        groups.iter().find(|g| g.parent == PARENT).unwrap(),
        &FolderSummary {
            parent: PARENT.into(),
            count: 100,
            bytes: 5050 * 1024,
            latest: JAN + 100,
        }
    );
    let page = index.search_results(&req, ResultType::Documents).unwrap();
    assert_eq!(page.hits.len(), 1);
    assert_eq!(page.total, 103);
    assert_eq!(groups.iter().map(|g| g.count).sum::<i64>(), page.total);
    assert!(index
        .search_folders(&req, ResultType::Images)
        .unwrap()
        .is_empty());
    req.query.clear();
    req.kinds = vec![Kind::Video];
    let code = index.search_folders(&req, ResultType::Code).unwrap();
    assert_eq!(
        code,
        [FolderSummary {
            parent: CHILD.into(),
            count: 1,
            bytes: 105 * 1024,
            latest: JAN + 105
        }]
    );
    req.kinds.clear();
    let code = index.search_folders(&req, ResultType::Code).unwrap();
    assert_eq!(code[0].parent, "/");
    assert_eq!(code.len(), 2);
}

#[test]
fn exact_parent_is_bound_before_ranking_paging_counts_and_cache_refinement() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("exact.db")).unwrap();
    populate(&index);
    for sort in [Sort::Relevance, Sort::Largest, Sort::Name] {
        for query in ["size:>=1KB", "report size:>=1KB"] {
            let mut req = SearchRequest {
                query: query.into(),
                names_only: true,
                sort,
                limit: 80,
                ..Default::default()
            };
            let search = |req: &SearchRequest, parent| {
                index
                    .search_results_in(req, ResultType::All, parent)
                    .unwrap()
            };
            assert_eq!(search(&req, None).total, 106);
            let first = search(&req, Some(PARENT));
            assert_eq!(first.total, 101);
            assert_eq!(first.result_counts, Some([100, 1, 0, 0, 0, 0]));
            assert_eq!(first.kind_counts["pdf"], 100);
            assert_eq!(first.hits.len(), 80);
            assert!(first.hits.iter().all(|h| h.parent == PARENT));
            req.offset = 80;
            let last = search(&req, Some(PARENT));
            assert_eq!(last.hits.len(), 21);
            assert!(last
                .hits
                .iter()
                .all(|h| h.parent == PARENT && !first.hits.iter().any(|f| f.id == h.id)));
            req.offset = 0;
            req.query = query.replace("1KB", "2KB");
            assert_eq!(search(&req, Some(CHILD)).total, 3);
            assert_eq!(search(&req, Some(OTHER)).total, 1);
            assert_eq!(search(&req, Some("/virtual/%")).total, 0);
            assert_eq!(search(&req, None).total, 105);
        }
    }
}

#[test]
fn saved_conditions_stay_intact_and_zero_byte_files_count() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("saved.db")).unwrap();
    populate(&index);
    let req = SearchRequest {
        query: "ext:pdf".into(),
        group: Some(ConditionGroup {
            mode: "and".into(),
            conditions: vec![CollectionCondition::Name {
                value: "report-0.".into(),
            }],
        }),
        ..Default::default()
    };
    let before = serde_json::to_string(&req).unwrap();
    let groups = index.search_folders(&req, ResultType::All).unwrap();
    assert_eq!(
        groups,
        [FolderSummary {
            parent: PARENT.into(),
            count: 1,
            bytes: 0,
            latest: JAN
        }]
    );
    assert_eq!(
        index
            .search_results_in(&req, ResultType::All, Some(CHILD))
            .unwrap()
            .total,
        0
    );
    assert_eq!(
        index.search_results(&req, ResultType::All).unwrap().total,
        1
    );
    assert_eq!(serde_json::to_string(&req).unwrap(), before);
}

#[test]
fn tagged_paths_apply_before_paging_ranking_folder_and_semantic_filters() {
    let dir = tempfile::tempdir().unwrap();
    let index = Index::open(dir.path().join("tags.db")).unwrap();
    populate(&index);
    let paths = [
        format!("{PARENT}/report-0.pdf"),
        format!("{CHILD}/report-102.pdf"),
    ];
    for query in ["", "report"] {
        let mut req = SearchRequest {
            query: query.into(),
            limit: 1,
            sort: Sort::Recent,
            ..Default::default()
        };
        let scoped = |req: &SearchRequest, parent, paths| {
            index
                .search_results_scoped(req, ResultType::All, parent, Some(paths))
                .unwrap()
        };
        assert_eq!(
            index.search_results(&req, ResultType::All).unwrap().total,
            107
        );
        let page = scoped(&req, None, &paths);
        assert_eq!(page.total, 2);
        assert_eq!(page.kind_counts["pdf"], 2);
        assert_eq!(page.hits[0].path, paths[1]);
        assert_eq!(scoped(&req, Some(PARENT), &paths).total, 1);
        assert_eq!(scoped(&req, None, &[]).total, 0);
        req.offset = 1;
        assert_eq!(scoped(&req, None, &paths).hits[0].path, paths[0]);
        let groups = index
            .search_folders_scoped(&req, ResultType::All, Some(&paths))
            .unwrap();
        assert_eq!(groups.len(), 2);
        assert!(groups.iter().all(|g| g.count == 1));
    }
    let mut filters = crate::search::parse("");
    filters.exact_paths = Some(serde_json::to_string(&paths).unwrap());
    let db = index.conn();
    let ids = crate::search::semantic_filter(&db, &filters, &[])
        .unwrap()
        .unwrap();
    assert_eq!(ids.len(), 2);
}
