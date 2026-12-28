#!/usr/bin/env bash
# Run from the repository root on a macOS runner.
set -euo pipefail
trap 'echo "::error::Helper build or test failed at helpers.sh:$LINENO"' ERR

bin=app/src-tauri/binaries
work=$(mktemp -d "$RUNNER_TEMP/lumen.XXXXXX")
mkdir -p "$bin"
for arch in arm64 x86_64; do
  swiftc -O -target "$arch-apple-macos11" app/ocr/main.swift -o "$work/ocr-$arch"
done
lipo -create "$work/ocr-arm64" "$work/ocr-x86_64" -output "$work/lumen-ocr"

# Consume all stdout before printing a preview, including with pipefail enabled.
"$work/lumen-ocr" docs/screenshots/quick.jpg > "$work/ocr.txt"
head -20 "$work/ocr.txt"
grep -q "合同" "$work/ocr.txt" || { echo '::error::Vision did not find 合同 in quick.jpg'; exit 1; }
"$work/lumen-ocr" embed-info | tee "$work/models.txt"
printf 'zh\t北海道的雪景视频\nzh\t札幌冬天下雪拍的录像\nzh\t公司第三季度财务报表\nen\tsnow videos from hokkaido\nen\twinter footage in sapporo snow\nen\tquarterly finance spreadsheet\n' \
  | "$work/lumen-ocr" embed > "$work/emb.txt"
python3 - "$work" <<'PY'
import math
import os
import subprocess
import sys
from pathlib import Path

work = Path(sys.argv[1])
# Exercise the packaged Vision protocol after a failed file, including the
# byte count of a multiline UTF-8 reply. No stale text may cross requests.
image = Path("docs/screenshots/quick.jpg").resolve()
queued = subprocess.run(
    [work / "lumen-ocr", "ocr-queue"],
    input=f"1\t{work}/missing.jpg\n2\t{image}\n".encode(),
    stdout=subprocess.PIPE, check=True, timeout=90,
).stdout
failure, header, body = queued.split(b"\n", 2)
assert failure == b"1\t-"
assert header == f"2\t{len(body)}".encode()
assert "合同" in body.decode()

models = dict(row.split("\t") for row in (work / "models.txt").read_text().splitlines())
rows = (work / "emb.txt").read_text().splitlines()
if len(rows) != 6:
    sys.exit(f"Expected 6 embedding rows, got {len(rows)}")

def cosine(a, b):
    return sum(x * y for x, y in zip(a, b)) / math.sqrt(sum(x*x for x in a) * sum(y*y for y in b))

for lang, start in [("zh", 0), ("en", 3)]:
    group = rows[start:start + 3]
    if models[lang] == "none" and not any(group):
        if lang == "en" and os.environ.get("RELEASE") == "true":
            sys.exit("English embedding model missing on the release runner")
        print(f"::warning::{lang} model unavailable on this runner, skipping similarity check")
        continue
    q, near, far = [[float(x) for x in row.split(",")] for row in group]
    if not len(q) == len(near) == len(far) or not cosine(q, near) > cosine(q, far):
        sys.exit(f"{lang} similarity check failed for {models[lang]}")
    print(f"{lang}: dims={len(q)} near={cosine(q, near):.3f} far={cosine(q, far):.3f}")
PY

for target in aarch64-apple-darwin x86_64-apple-darwin; do
  cargo build --locked --release -p lumen-cli --target "$target"
done
lipo -create target/aarch64-apple-darwin/release/lumen target/x86_64-apple-darwin/release/lumen -output "$work/lumen"
# --alfred also emits valid JSON on errors. Only a real search has skipknowledge.
"$work/lumen" --db "$work/cli.db" --alfred search lumen |
  jq -e '.skipknowledge == true and (.items | type == "array")' > /dev/null
for target in universal-apple-darwin aarch64-apple-darwin x86_64-apple-darwin; do
  for helper in lumen-ocr lumen; do
    cp "$work/$helper" "$bin/$helper-$target"
  done
done
