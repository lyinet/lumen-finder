//! Run Vision once for direct reads or reuse it within one indexing worker.

use anyhow::Result;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

const CANCEL_CHECK: Duration = Duration::from_millis(5);

const TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Default)]
pub(super) struct Queue {
    session: Option<Session>,
}

pub(super) fn recognize(
    path: &Path,
    cancel: &AtomicBool,
    queue: Option<&mut Queue>,
) -> Result<String> {
    let Some(helper) = super::ocr_helper() else {
        return Ok(String::new());
    };
    // Direct reads, custom helpers and paths that cannot fit one line keep
    // the original argv interface, including its successful-exit check.
    if helper.queue {
        if let (Some(queue), Some(file)) = (queue, path.to_str()) {
            if !file.contains(['\r', '\n']) {
                return queue.read(helper.path, file, cancel, TIMEOUT);
            }
        }
    }
    let mut cmd = Command::new(helper.path);
    crate::pace::background_command(&mut cmd);
    run(cmd.arg(path), cancel, TIMEOUT)
}

impl Queue {
    fn read(
        &mut self,
        bin: PathBuf,
        file: &str,
        cancel: &AtomicBool,
        timeout: Duration,
    ) -> Result<String> {
        let deadline = Instant::now() + timeout;
        next_check(cancel, deadline)?;
        // Put the session back only after a complete reply. A cancelled,
        // timed-out or damaged stream must never supply the next file's text.
        let mut session = match self.session.take() {
            Some(mut s) if s.bin == bin => {
                if s.child.try_wait()?.is_some() {
                    Session::start(bin)?
                } else {
                    s
                }
            }
            _ => Session::start(bin)?,
        };
        session.id += 1;
        let id = session.id;
        session.send.send((id, format!("{id}\t{file}\n")))?;
        let answer = receive(&session.recv, cancel, deadline)??;
        self.session = Some(session);
        match answer {
            Some(text) => Ok(text),
            None => anyhow::bail!("ocr failed"),
        }
    }
}

struct Session {
    bin: PathBuf,
    child: Child,
    id: u64,
    send: mpsc::SyncSender<(u64, String)>,
    recv: mpsc::Receiver<io::Result<Option<String>>>,
}

impl Session {
    fn start(bin: PathBuf) -> Result<Self> {
        let mut cmd = Command::new(&bin);
        crate::pace::background_command(&mut cmd);
        let mut child = cmd
            .arg("ocr-queue")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let mut stdin = child.stdin.take().expect("piped");
        let mut stdout = BufReader::new(child.stdout.take().expect("piped"));
        let (send, requests) = mpsc::sync_channel(1);
        let (answers, recv) = mpsc::sync_channel(1);
        let session = Self {
            bin,
            child,
            id: 0,
            send,
            recv,
        };
        // Both pipe operations can block. Reuse one I/O thread, with exactly
        // one outstanding request, so the worker can always cancel either one.
        std::thread::Builder::new().spawn(move || {
            for (id, request) in requests {
                let result = stdin
                    .write_all(request.as_bytes())
                    .and_then(|_| read_reply(&mut stdout, id));
                let failed = result.is_err();
                if answers.send(result).is_err() || failed {
                    break;
                }
            }
        })?;
        Ok(session)
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// Reply: request ID, tab, byte count (or "-" on failure), LF, then raw UTF-8.
// Bound both reads before allocating from a length supplied by the helper.
fn read_reply(reader: &mut impl BufRead, id: u64) -> io::Result<Option<String>> {
    const MAX_REPLY: usize = 8 * 1024 * 1024;
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "invalid OCR reply");
    let mut header = String::new();
    reader.by_ref().take(48).read_line(&mut header)?;
    let (reply_id, size) = header
        .strip_suffix('\n')
        .and_then(|s| s.split_once('\t'))
        .ok_or_else(invalid)?;
    if reply_id.parse::<u64>().ok() != Some(id) {
        return Err(invalid());
    }
    if size == "-" {
        return Ok(None);
    }
    let len = size
        .parse::<usize>()
        .ok()
        .filter(|&n| n <= MAX_REPLY)
        .ok_or_else(invalid)?;
    let mut bytes = vec![0; len];
    reader.read_exact(&mut bytes)?;
    String::from_utf8(bytes).map(Some).map_err(|_| invalid())
}

fn next_check(cancel: &AtomicBool, deadline: Instant) -> Result<Duration> {
    anyhow::ensure!(!cancel.load(Ordering::Relaxed), "ocr cancelled");
    let remaining = deadline.saturating_duration_since(Instant::now());
    anyhow::ensure!(!remaining.is_zero(), "ocr timed out");
    Ok(remaining.min(CANCEL_CHECK))
}

fn receive<T>(rx: &mpsc::Receiver<T>, cancel: &AtomicBool, deadline: Instant) -> Result<T> {
    loop {
        match rx.recv_timeout(next_check(cancel, deadline)?) {
            Ok(result) => return Ok(result),
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => anyhow::bail!("ocr failed"),
        }
    }
}

fn run(cmd: &mut Command, cancel: &AtomicBool, timeout: Duration) -> Result<String> {
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let result = collect(&mut child, cancel, Instant::now() + timeout);
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

fn collect(child: &mut Child, cancel: &AtomicBool, deadline: Instant) -> Result<String> {
    // Drain concurrently so a full pipe cannot block the helper. EOF wakes the
    // worker immediately, even if it just checked for cancellation.
    let mut stdout = child.stdout.take().expect("piped");
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::Builder::new().spawn(move || {
        let mut buf = Vec::new();
        let result = stdout.read_to_end(&mut buf).map(|_| buf);
        let _ = tx.send(result);
    })?;

    let bytes = receive(&rx, cancel, deadline)??;

    // Closing stdout can precede process exit. Give the helper one short
    // grace interval, then use the normal cancellation cadence if still alive.
    let mut delay = Duration::from_micros(100);
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        std::thread::sleep(delay.min(next_check(cancel, deadline)?));
        delay = CANCEL_CHECK;
    };
    anyhow::ensure!(status.success(), "ocr failed");
    Ok(String::from_utf8(bytes)
        .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn shell(script: &str, timeout: Duration) -> Result<String> {
        run(
            Command::new("sh").args(["-c", script]),
            &AtomicBool::new(false),
            timeout,
        )
    }

    #[test]
    fn queue_validates_complete_bounded_replies() {
        let body = "Receipt\n简体 繁體\t🍎".repeat(8192);
        let data = format!("1\t{}\n{body}2\t0\n3\t-\n", body.len());
        let mut input = data.as_bytes();
        assert_eq!(read_reply(&mut input, 1).unwrap(), Some(body));
        assert_eq!(read_reply(&mut input, 2).unwrap().as_deref(), Some(""));
        assert_eq!(read_reply(&mut input, 3).unwrap(), None);
        assert!(input.is_empty());
        for mut bad in [
            &b"2\t3\nabc"[..],
            b"1\t4\nabc",
            b"1\t1\n\xff",
            b"1\t3",
            b"1\t8388609\n",
            b"1\t00000000000000000000000000000000000000000000000000\n",
        ] {
            assert!(read_reply(&mut bad, 1).is_err());
        }
    }

    #[test]
    fn queue_reuses_one_helper_and_discards_broken_sessions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("helper");
        std::fs::write(
            &bin,
            r#"#!/bin/sh
[ "$1" = ocr-queue ] || exit 3
while IFS="	" read -r id file; do
    case "$file" in
        "a b.jpg") printf '%s\t3\none' "$id" ;;
        bad.jpg) printf '%s\t-\n' "$id" ;;
        stale.jpg) printf '1\t3\nold' ;;
        short.jpg) printf '%s\t9\npart' "$id"; exec 1>&-; exec sleep 5 ;;
        hang.jpg) printf '%s\t9\npart' "$id"; exec sleep 5 ;;
        *) exit 4 ;;
    esac
done
"#,
        )
        .unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut queue = Queue::default();
        let cancel = AtomicBool::new(false);
        let read = |queue: &mut Queue, file| {
            queue.read(bin.clone(), file, &cancel, Duration::from_secs(3))
        };
        assert_eq!(read(&mut queue, "a b.jpg").unwrap(), "one");
        assert!(read(&mut queue, "bad.jpg").is_err());
        assert_eq!(read(&mut queue, "a b.jpg").unwrap(), "one");
        assert_eq!(queue.session.as_ref().unwrap().id, 3);
        assert!(read(&mut queue, "stale.jpg").is_err());
        assert!(queue.session.is_none());
        assert_eq!(read(&mut queue, "a b.jpg").unwrap(), "one");
        assert_eq!(queue.session.as_ref().unwrap().id, 1);
        // A closed pipe with an incomplete body is already a failed reply,
        // even if the helper hasn't exited. The next request gets a fresh pipe.
        let err = read(&mut queue, "short.jpg").unwrap_err();
        assert_eq!(
            err.downcast_ref::<io::Error>().unwrap().kind(),
            io::ErrorKind::UnexpectedEof
        );
        assert!(queue.session.is_none());
        let err = queue
            .read(bin.clone(), "hang.jpg", &cancel, Duration::from_millis(50))
            .unwrap_err();
        assert_eq!(err.to_string(), "ocr timed out");
        assert!(queue.session.is_none());
        assert_eq!(read(&mut queue, "a b.jpg").unwrap(), "one");
    }

    #[test]
    fn drains_large_output_and_preserves_lossy_utf8() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("output");
        let text = "Receipt 简体 繁體\n".repeat(16_384);
        let mut bytes = text.as_bytes().to_vec();
        bytes.push(0xff);
        std::fs::write(&path, bytes).unwrap();
        let actual = run(
            Command::new("cat").arg(path),
            &AtomicBool::new(false),
            Duration::from_secs(5),
        )
        .unwrap();
        assert_eq!(actual, text + "\u{fffd}");
    }

    #[test]
    fn eof_requires_successful_exit() {
        let timeout = Duration::from_secs(5);
        assert_eq!(shell("exit 0", timeout).unwrap(), "");
        let err = shell("printf partial; exec 1>&-; exit 7", timeout).unwrap_err();
        assert_eq!(err.to_string(), "ocr failed");
    }

    #[test]
    fn deadline_applies_before_and_after_eof() {
        for script in ["exec sleep 5", "exec 1>&-; exec sleep 5"] {
            let err = shell(script, Duration::from_millis(50)).unwrap_err();
            assert_eq!(err.to_string(), "ocr timed out");
        }
    }
}
