//! Collect a single Vision helper result without delaying the next queued file.

use anyhow::Result;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

const CANCEL_CHECK: Duration = Duration::from_millis(5);

pub(super) fn recognize(path: &Path, cancel: &AtomicBool) -> Result<String> {
    let Some(bin) = super::ocr_helper() else {
        return Ok(String::new());
    };
    let mut cmd = Command::new(bin);
    crate::pace::background_command(&mut cmd);
    run(cmd.arg(path), cancel, Duration::from_secs(60))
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

    let next_check = || -> Result<Duration> {
        anyhow::ensure!(!cancel.load(Ordering::Relaxed), "ocr cancelled");
        let remaining = deadline.saturating_duration_since(Instant::now());
        anyhow::ensure!(!remaining.is_zero(), "ocr timed out");
        Ok(remaining.min(CANCEL_CHECK))
    };
    let bytes = loop {
        match rx.recv_timeout(next_check()?) {
            Ok(result) => break result?,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => anyhow::bail!("ocr failed"),
        }
    };

    // Closing stdout can precede process exit. Give the helper one short
    // grace interval, then use the normal cancellation cadence if still alive.
    let mut delay = Duration::from_micros(100);
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        std::thread::sleep(delay.min(next_check()?));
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
