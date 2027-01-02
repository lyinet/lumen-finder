use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

// The webview supplies only the visible CSV text. Keep the destination and
// extension under native control and reserve each name in the same operation.
pub(crate) fn save(downloads: &Path, csv: &str) -> io::Result<String> {
    if csv.is_empty() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut n = 0;
    loop {
        let name = if n == 0 {
            "lumen-recent-files.csv".to_owned()
        } else {
            format!("lumen-recent-files-{n}.csv")
        };
        let path = downloads.join(&name);
        match options.open(&path) {
            Ok(mut file) => {
                if let Err(error) = file.write_all(csv.as_bytes()).and_then(|_| file.sync_all()) {
                    drop(file);
                    let _ = fs::remove_file(path);
                    return Err(error);
                }
                return Ok(name);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists && n < 1000 => n += 1,
            Err(error) => return Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_exact_bytes_without_replacing_existing_downloads() -> io::Result<()> {
        let dir = std::env::temp_dir().join(format!("lumen-csv-test-{}", std::process::id()));
        fs::create_dir(&dir)?;
        let csv = concat!(
            "\"name\",\"path\",\"openCount\",\"lastOpenedUtc\"\r\n",
            "\"'=報告,\"\"A\"\"\n.csv\",\"/virtual/=報告,\"\"A\"\"\n.csv\",\"2\",\"2027-01-01T00:00:00.000Z\"\r\n"
        );
        let first = save(&dir, csv)?;
        assert_eq!(first, "lumen-recent-files.csv");
        let original = dir.join(first);
        let next = csv.replace("報告", "新報告");
        for suffix in [1, 2] {
            let name = save(&dir, &next)?;
            assert_eq!(name, format!("lumen-recent-files-{suffix}.csv"));
            assert_eq!(fs::read(dir.join(name))?, next.as_bytes());
        }
        assert_eq!(fs::read(&original)?, csv.as_bytes());
        assert_eq!(
            save(&dir, "").unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
        assert_eq!(fs::read_dir(&dir)?.count(), 3);
        assert!(save(&original, csv).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            assert_eq!(fs::metadata(&original)?.permissions().mode() & 0o077, 0);
            let link = dir.join("lumen-recent-files-3.csv");
            symlink(&original, &link)?;
            assert_eq!(save(&dir, &next)?, "lumen-recent-files-4.csv");
            assert!(link.is_symlink());
            assert_eq!(fs::read(&original)?, csv.as_bytes());
        }
        fs::remove_dir_all(dir)
    }
}
