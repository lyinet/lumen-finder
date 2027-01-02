use super::*;
use std::path::PathBuf;

struct Fixture(PathBuf, Connection);
impl Fixture {
    fn new(name: &str) -> Self {
        let file = std::env::temp_dir().join(format!("lf-sub-{name}-{}.db", std::process::id()));
        let db = Connection::open(&file).unwrap();
        db.execute_batch("CREATE TABLE files(path TEXT PRIMARY KEY,kind INTEGER DEFAULT 3,size INTEGER DEFAULT 7,
            mtime INTEGER DEFAULT 10, ctime INTEGER DEFAULT 5, stamp BLOB, cloud INTEGER DEFAULT 0);
            INSERT INTO files(path) VALUES('/a%/x'),('/a%/nest/y'),('/a%/unchanged'),('/a%2/z'),('/ab/other');").unwrap();
        Self(file, db)
    }
    fn add(&self, root: &str) -> Reply {
        run(&self.0, Request::Add { root: root.into() }).unwrap()
    }
    fn view(&self, id: i64) -> Reply {
        run(&self.0, Request::View { id: Some(id) }).unwrap()
    }
    fn seen(&self, view: &Reply) -> Result<Reply, Error> {
        run(
            &self.0,
            Request::Seen {
                id: view.id.unwrap(),
                revision: view.revision.clone(),
            },
        )
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[test]
fn net_changes_are_exact_across_reopens_and_independent_scopes() {
    let f = Fixture::new("net");
    let first = f.add("/a%");
    assert!(first.changes.is_empty());
    let second = f.add("/a%/nest");
    assert!(matches!(
        run(&f.0, Request::Add { root: "/a%".into() }),
        Err(Error::Duplicate)
    ));
    f.1.execute_batch(
        "DELETE FROM files WHERE path='/a%/nest/y';
        INSERT INTO files(path,kind,size) VALUES('/a%/nest/new',7,13),('/a%/temp',0,1);
        UPDATE files SET size=15 WHERE path IN ('/a%/x','/ab/other','/a%2/z');
        DELETE FROM files WHERE path='/a%/temp';",
    )
    .unwrap();
    let view = f.view(first.id.unwrap());
    assert_eq!(
        serde_json::to_value(&view.changes).unwrap(),
        serde_json::json!([
            {"path":"/a%/nest/new","kind":"image","event":"added","before":null,"after":13},
            {"path":"/a%/nest/y","kind":"pdf","event":"deleted","before":7,"after":null},
            {"path":"/a%/x","kind":"pdf","event":"modified","before":7,"after":15}
        ])
    );
    assert_eq!(f.view(first.id.unwrap()).revision, view.revision);
    assert!(f.seen(&view).unwrap().changes.is_empty());
    assert!(f.view(first.id.unwrap()).changes.is_empty());
    assert_eq!(f.view(second.id.unwrap()).changes.len(), 2);
    assert!(matches!(f.seen(&view), Err(Error::Stale)));
    f.1.execute_batch("UPDATE files SET mtime=11 WHERE path='/a%/x'")
        .unwrap();
    assert_eq!(f.view(first.id.unwrap()).changes[0].before, Some(15));
    let left = run(
        &f.0,
        Request::Remove {
            id: first.id.unwrap(),
        },
    )
    .unwrap();
    assert_eq!(left.id, second.id);
    assert_eq!(
        f.1.query_row(
            "SELECT count(*) FROM subscription_files WHERE scope=1",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn concurrent_same_size_edit_and_write_failure_do_not_consume_changes() {
    let f = Fixture::new("race");
    let id = f.add("/").id.unwrap();
    f.1.execute_batch("UPDATE files SET stamp=x'01' WHERE path='/a%/x'")
        .unwrap();
    let old = f.view(id);
    assert_eq!(old.changes.len(), 1);
    f.1.execute_batch("UPDATE files SET stamp=x'02' WHERE path='/a%/x'")
        .unwrap();
    assert!(matches!(f.seen(&old), Err(Error::Stale)));
    let current = f.view(id);
    f.1.execute_batch("CREATE TRIGGER fail BEFORE INSERT ON subscription_files BEGIN SELECT RAISE(ABORT,'synthetic'); END").unwrap();
    assert!(matches!(f.seen(&current), Err(Error::Storage)));
    assert_eq!(f.view(id).revision, current.revision);
    f.1.execute_batch("DROP TRIGGER fail").unwrap();
    assert!(f.seen(&current).unwrap().changes.is_empty());
    f.1.execute_batch("DELETE FROM files;").unwrap();
    assert_eq!(f.view(id).changes.len(), 5);
}
