#!/usr/bin/env bash
set -euo pipefail
trap 'echo "::error::macOS build or verification failed at bundle.sh:$LINENO"' ERR
fail() { echo "::error::$1"; exit 1; }

cd app/src-tauri
if [[ "$RELEASE" == true ]]; then
  [[ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]] || fail 'Missing TAURI_SIGNING_PRIVATE_KEY'
else
  unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
  unset APPLE_CERTIFICATE
fi

# An empty certificate is different from an absent variable to Tauri.
if [[ -z "${APPLE_CERTIFICATE:-}" ]]; then
  unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
  export APPLE_SIGNING_IDENTITY=-
  signing=adhoc
  echo '::notice::Ad-hoc signing only. No Apple notarization.'
else
  [[ -n "${APPLE_SIGNING_IDENTITY:-}" && "$APPLE_SIGNING_IDENTITY" != - ]] ||
    fail 'Set APPLE_SIGNING_IDENTITY to the Developer ID Application identity'
  if [[ -z "${APPLE_ID:-}${APPLE_PASSWORD:-}${APPLE_TEAM_ID:-}" ]]; then
    unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
    signing=developer-id
    echo '::notice::Developer ID signing without Apple notarization.'
  else
    [[ -n "${APPLE_ID:-}" && -n "${APPLE_PASSWORD:-}" && -n "${APPLE_TEAM_ID:-}" ]] ||
      fail 'Notarization needs APPLE_ID, APPLE_PASSWORD and APPLE_TEAM_ID together'
    signing=notarized
  fi
fi

# Use positional arguments for compatibility with macOS Bash 3.2 and nounset.
set -- --ci --target universal-apple-darwin
if [[ "$RELEASE" != true ]]; then
  set -- "$@" --config '{"bundle":{"createUpdaterArtifacts":false}}'
fi
cargo tauri build "$@" -- --locked
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
git diff --exit-code -- Cargo.lock

bundle=target/universal-apple-darwin/release/bundle
app=$bundle/macos/Lumen.app
plist=$app/Contents/Info.plist
main=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$plist")
/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLSchemes:0' "$plist" | grep -qx lumen
for exe in "$main" lumen lumen-ocr; do
  path="$app/Contents/MacOS/$exe"
  [[ -x "$path" ]] || fail "Missing executable: $path"
  lipo "$path" -verify_arch arm64 x86_64
done
codesign --verify --deep --strict --verbose=2 "$app"
identity=$(codesign -dv --verbose=4 "$app" 2>&1)
if [[ "$signing" == adhoc ]]; then
  grep -q '^Signature=adhoc' <<< "$identity" || fail 'Expected an ad-hoc signature'
else
  grep -q '^Authority=Developer ID Application:' <<< "$identity" || fail 'Expected Developer ID Application'
  if [[ "$signing" == notarized ]]; then
    xcrun stapler validate "$app"
  fi
fi
set -- "$bundle"/dmg/*.dmg
[[ $# == 1 && -s "$1" ]] || fail 'Expected exactly one non-empty universal DMG'
hdiutil verify "$1"
echo "signing=$signing" >> "$GITHUB_OUTPUT"
