#!/usr/bin/env bash
# Run the short semantic-vector and OCR-queue probes sequentially.
set -euo pipefail
cd "$(dirname "$0")/.."
timer=timeout
if ! command -v "$timer" >/dev/null; then timer=gtimeout; fi
command -v "$timer" >/dev/null || {
  echo 'Requires timeout or gtimeout (GNU coreutils) / 需要 timeout 或 gtimeout / 需安裝 timeout 或 gtimeout' >&2
  exit 2
}

export TMPDIR="$PWD/target/semantic-ocr-bench-tmp"
mkdir -p "$TMPDIR"
for test_name in semantic_latency ocr_queue_throughput; do
  "$timer" -k 5s 540s cargo test --release --locked -j 1 -p lumen-core --test semantic_ocr_perf \
    -- --ignored --exact "$test_name" --nocapture --test-threads=1
done
