#!/usr/bin/env bash
# Build and run only the bounded latency test, sequentially. Linux timeout
# or the gtimeout command from GNU coreutils on macOS bounds each invocation.
set -euo pipefail
cd "$(dirname "$0")/.."
timer=timeout
if ! command -v "$timer" >/dev/null; then timer=gtimeout; fi
command -v "$timer" >/dev/null || { echo 'Requires timeout or gtimeout (GNU coreutils) / 需要 timeout 或 gtimeout / 需安裝 timeout 或 gtimeout' >&2; exit 2; }
export TMPDIR="$PWD/target/search-bench-tmp"
mkdir -p "$TMPDIR"
if [[ $# == 0 ]]; then set -- 10000 50000; fi
for size in "$@"; do
  case "$size" in 10000|50000|300000) ;; *) echo 'Usage / 用法 / 使用方式: scripts/bench-search.sh [10000|50000|300000] ...' >&2; exit 2 ;; esac
done
for size in "$@"; do
  LUMEN_SEARCH_FILES="$size" "$timer" -k 5s 540s cargo test --release --locked -j 1 -p lumen-core --test scale \
    -- --test-threads=1 --ignored --exact search_latency --nocapture
done
