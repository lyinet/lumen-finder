#!/usr/bin/env bash
set -euo pipefail
app=app/src-tauri/target/universal-apple-darwin/release/bundle/macos/Lumen.app
exe="$app/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")"
log="$HOME/Library/Logs/app.lumen.desktop/Lumen.log"

cleanup() {
  status=$?
  for pid in "${first:-}" "${second:-}"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi
  done
  if [[ $status != 0 ]]; then
    echo '::error::Launch check failed. Last 60 log lines follow.'
    tail -n 60 "$log" 2>/dev/null || true
  fi
}
trap cleanup EXIT

launch() {
  echo "Testing $1"
  "$exe" > "$RUNNER_TEMP/lumen-stdout.log" 2>&1 &
  first=$!
  sleep 15
  kill -0 "$first" || { tail -n 30 "$RUNNER_TEMP/lumen-stdout.log"; exit 1; }
  grep -q 'index ready' "$RUNNER_TEMP/lumen-stdout.log" || {
    echo '::error::Launch stdout is missing the index-ready marker.'
    tail -n 30 "$RUNNER_TEMP/lumen-stdout.log"
    exit 1
  }
}

launch 'first launch'
kill "$first"
wait "$first" 2>/dev/null || true
first=
sleep 2
launch 'relaunch with existing index'
"$exe" &
second=$!
sleep 8
if kill -0 "$second" 2>/dev/null; then echo '::error::Two Lumen processes still running'; exit 1; fi
wait "$second"
second=
kill -0 "$first"
grep -q 'index ready' "$log" || {
  echo '::error::Launch log is missing the index-ready marker.'
  tail -n 30 "$log"
  exit 1
}
