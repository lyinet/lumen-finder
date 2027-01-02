use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

#[derive(Clone, Copy)]
pub(crate) enum Format {
    Csv,
    Json,
    Workspace,
    Integrity,
    Health,
    Markdown,
    Text,
    TextDiff,
    Tsv,
}

// The webview supplies the content. Keep the destination and
// extension under native control and reserve each name in the same operation.
pub(crate) fn save(downloads: &Path, content: &str, format: Format) -> io::Result<String> {
    if content.is_empty() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let extension = match format {
        Format::Csv => "csv",
        Format::Json | Format::Workspace | Format::Integrity | Format::Health => "json",
        Format::Markdown => "md",
        Format::Text | Format::TextDiff => "txt",
        Format::Tsv => "tsv",
    };
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let stem = match format {
        Format::Workspace => "lumen-workspace",
        Format::Integrity => "lumen-sha256",
        Format::Health => "lumen-index-health",
        Format::TextDiff => "lumen-text-diff",
        _ => "lumen-recent-files",
    };
    let mut n = 0;
    loop {
        let name = if n == 0 {
            format!("{stem}.{extension}")
        } else {
            format!("{stem}-{n}.{extension}")
        };
        let path = downloads.join(&name);
        match options.open(&path) {
            Ok(mut file) => {
                if let Err(error) = file
                    .write_all(content.as_bytes())
                    .and_then(|_| file.sync_all())
                {
                    drop(file);
                    if !matches!(format, Format::Health) {
                        let _ = fs::remove_file(path);
                    }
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
    fn health_summary_preserves_existing_downloads() -> io::Result<()> {
        let dir = (0..)
            .find_map(|n| {
                let path =
                    std::env::temp_dir().join(format!("health-export-{}-{n}", std::process::id()));
                match fs::create_dir(&path) {
                    Ok(()) => Some(Ok(path)),
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => None,
                    Err(e) => Some(Err(e)),
                }
            })
            .unwrap()?;
        let original = save(&dir, r#"{"missing":1}"#, Format::Health)?;
        let next = save(&dir, r#"{"missing":0}"#, Format::Health)?;
        assert_eq!(original, "lumen-index-health.json");
        assert_eq!(next, "lumen-index-health-1.json");
        assert_eq!(fs::read_to_string(dir.join(original))?, r#"{"missing":1}"#);
        assert_eq!(fs::read_to_string(dir.join(next))?, r#"{"missing":0}"#);
        Ok(())
    }

    #[test]
    fn csv_preserves_bytes_and_existing_downloads() -> io::Result<()> {
        let csv = concat!(
            "\"name\",\"path\",\"openCount\",\"lastOpenedUtc\"\r\n",
            "\"'=報告,\"\"A\"\"\n.csv\",\"/virtual/=報告,\"\"A\"\"\n.csv\",\"2\",\"2027-01-01T00:00:00.000Z\"\r\n"
        );
        check_download(Format::Csv, "csv", csv)
    }

    #[test]
    fn json_preserves_bytes_and_existing_downloads() -> io::Result<()> {
        let json = r#"[
  {
    "name": "報告\n.md",
    "path": "/virtual/報告\n.md",
    "extension": ".md",
    "lastUsed": "2027-01-01T00:00:00.000Z"
  }
]
"#;
        check_download(Format::Json, "json", json)
    }

    #[test]
    fn markdown_preserves_bytes_and_existing_downloads() -> io::Result<()> {
        let markdown = concat!(
            "- 報告\\.md — /virtual/報告\\.md · 開啟 2 次 · `2027-01-01T00:00:00.000Z`\n",
            "- B&amp;C — /virtual/B&amp;C · 開啟 1 次 · `2027-01-01T00:00:01.000Z`"
        );
        check_download(Format::Markdown, "md", markdown)
    }

    #[test]
    fn text_preserves_bytes_and_existing_downloads() -> io::Result<()> {
        let text = concat!(
            "報告\\n.txt — /virtual/報告\\n.txt · 開啟 2 次 · 2027-01-01T00:00:00.000Z\n",
            "B.txt — /virtual/B.txt · 開啟 1 次 · 2027-01-01T00:00:01.000Z"
        );
        check_download(Format::Text, "txt", text)
    }

    #[test]
    fn text_diff_preserves_bytes_and_existing_downloads() -> io::Result<()> {
        check_download(Format::TextDiff, "txt", "~- 1 | 報告\n~+ 1 | Report\n")
    }

    #[test]
    fn tsv_preserves_bytes_and_existing_downloads() -> io::Result<()> {
        let tsv = concat!(
            "name\tpath\topenCount\tlastOpenedUtc\n",
            "'=報告\\n.tsv\t/virtual/=報告\\n.tsv\t2\t2027-01-01T00:00:00.000Z\n"
        );
        check_download(Format::Tsv, "tsv", tsv)
    }

    #[test]
    fn workspace_package_uses_a_separate_filename() -> io::Result<()> {
        check_download(
            Format::Workspace,
            "json",
            r#"{"format":"lumen-finder.workspace"}"#,
        )
    }

    fn check_download(format: Format, ext: &str, content: &str) -> io::Result<()> {
        let stem = match format {
            Format::Workspace => "lumen-workspace",
            Format::TextDiff => "lumen-text-diff",
            _ => "lumen-recent-files",
        };
        let dir = std::env::temp_dir().join(format!("{stem}-{ext}-test-{}", std::process::id()));
        fs::create_dir(&dir)?;
        assert_eq!(
            save(&dir, "", format).unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
        assert_eq!(fs::read_dir(&dir)?.count(), 0);
        let first = save(&dir, content, format)?;
        assert_eq!(first, format!("{stem}.{ext}"));
        let original = dir.join(first);
        let next = content.replace("報告", "新報告");
        for suffix in [1, 2] {
            let name = save(&dir, &next, format)?;
            assert_eq!(name, format!("{stem}-{suffix}.{ext}"));
            assert_eq!(fs::read(dir.join(name))?, next.as_bytes());
        }
        assert_eq!(fs::read(&original)?, content.as_bytes());
        assert_eq!(fs::read_dir(&dir)?.count(), 3);
        assert!(save(&original, content, format).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            assert_eq!(fs::metadata(&original)?.permissions().mode() & 0o077, 0);
            let link = dir.join(format!("{stem}-3.{ext}"));
            symlink(&original, &link)?;
            assert_eq!(save(&dir, &next, format)?, format!("{stem}-4.{ext}"));
            assert!(link.is_symlink());
            assert_eq!(fs::read(&original)?, content.as_bytes());
        }
        fs::remove_dir_all(dir)
    }
}
