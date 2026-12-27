"""Validate a Lumen tag, stage release files, or publish the verified artifact."""

import base64
import datetime
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

REPO = "lyinet/lumen-finder"
RELEASES = f"https://github.com/{REPO}/releases"
CONFIG = Path("app/src-tauri/tauri.conf.json")
BUNDLE = CONFIG.parent / "target/universal-apple-darwin/release/bundle"
ASSETS = Path("target/release-assets")
CASK = "Casks/lumen-finder.rb"
ARCHIVE = "Lumen_universal.app.tar.gz"
ALFRED = "Lumen.alfredworkflow"
SIGNING_NOTES = {
    "adhoc": "Ad-hoc signed, no Apple notarization. / 临时签名，未经 Apple 公证。 / 臨時簽署，未經 Apple 公證。",
    "developer-id": "Developer ID signed, no Apple notarization. / Developer ID 签名，未经 Apple 公证。 / Developer ID 簽署，未經 Apple 公證。",
    "notarized": "Apple notarization verified for Lumen.app. / 已验证 Lumen.app 的 Apple 公证。 / 已驗證 Lumen.app 的 Apple 公證。",
}


def version_tuple(version):
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", version):
        raise ValueError(f"Expected a stable X.Y.Z version, got {version!r}")
    return tuple(map(int, version.split(".")))


def check(config):
    import tomllib  # Only the Ubuntu jobs need Python 3.11+.

    version = config["version"]
    version_tuple(version)
    for path, table in [("Cargo.toml", "workspace"), ("app/src-tauri/Cargo.toml", None)]:
        data = tomllib.loads(Path(path).read_text())
        package = (data[table] if table else data)["package"]
        if package["version"] != version:
            raise ValueError(f"{path} version does not match tauri.conf.json {version}")
        lock = Path(path).with_suffix(".lock")
        packages = tomllib.loads(lock.read_text())["package"]
        expected = {"lumen-core", "lumen-cli" if table else "lumen-app"}
        locked = {p["name"] for p in packages if p["version"] == version and "source" not in p}
        if not expected <= locked:
            raise ValueError(f"{lock} is missing local packages at {version}: {sorted(expected - locked)}")
    ref = os.environ.get("GITHUB_REF", "")
    if ref.startswith("refs/tags/") and ref != f"refs/tags/v{version}":
        raise ValueError(f"Tag does not match tauri.conf.json (expected v{version})")
    updater = config["plugins"]["updater"]
    if not config["bundle"]["createUpdaterArtifacts"] or not updater["pubkey"].strip():
        raise ValueError("Expected signed updater artifacts and a public key")
    if updater["endpoints"] != [f"{RELEASES}/latest/download/latest.json"]:
        raise ValueError("Updater endpoint does not match the release repository")
    print(f"Checked Lumen {version} and updater endpoint")


def dmg_name(version):
    return f"Lumen_{version}_universal.dmg"


def asset_names(version, release):
    names = [dmg_name(version), ALFRED]
    if release:
        names.extend([ARCHIVE, ARCHIVE + ".sig", "latest.json"])
    return names


def sha256(path):
    # The system Python on macOS can predate hashlib.file_digest.
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def asset_digest(names):
    # Bind names and verified bytes across jobs, independently of ZIP metadata.
    checksums = {name: sha256(ASSETS / name) for name in names}
    return hashlib.sha256(json.dumps(checksums, sort_keys=True).encode()).hexdigest()


def require_files(folder, names):
    if {p.name for p in folder.iterdir()} != set(names):
        raise ValueError(f"Expected only {', '.join(names)} in {folder}")
    for name in names:
        path = folder / name
        if path.is_symlink() or not path.is_file() or not path.stat().st_size:
            raise ValueError(f"Missing or empty asset: {path}")


def verify_signature(archive, signature, pubkey):
    # Tauri stores both minisign files as base64. Check the actual update bytes
    # against the public key embedded in clients, even if the CLI only warned.
    with tempfile.TemporaryDirectory() as tmp:
        key = Path(tmp) / "updater.pub"
        sig = Path(tmp) / "updater.minisig"
        key.write_bytes(base64.b64decode(pubkey.strip(), validate=True))
        sig.write_bytes(base64.b64decode(signature, validate=True))
        subprocess.run(["minisign", "-Vm", archive, "-p", key, "-x", sig], check=True)


def stage(config, release):
    version = config["version"]
    images = list((BUNDLE / "dmg").glob("*.dmg"))
    if len(images) != 1 or images[0].name != dmg_name(version):
        raise ValueError(f"Expected one {dmg_name(version)}, found {images}")
    ASSETS.mkdir(parents=True)  # A fresh directory prevents stale uploads.
    shutil.copyfile(images[0], ASSETS / dmg_name(version))
    info = Path("integrations/alfred/info.plist").read_bytes()
    plistlib.loads(info)
    with zipfile.ZipFile(ASSETS / ALFRED, "w", zipfile.ZIP_DEFLATED) as workflow:
        workflow.writestr("info.plist", info)
    if release:
        for suffix in ("", ".sig"):
            shutil.copyfile(BUNDLE / "macos" / ("Lumen.app.tar.gz" + suffix), ASSETS / (ARCHIVE + suffix))
        signature = (ASSETS / (ARCHIVE + ".sig")).read_text().strip()
        verify_signature(ASSETS / ARCHIVE, signature, config["plugins"]["updater"]["pubkey"])
        platform = {"signature": signature, "url": f"{RELEASES}/download/v{version}/{ARCHIVE}"}
        manifest = {
            "version": version,
            "notes": f"Lumen {version}",
            "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "platforms": {f"darwin-{cpu}": platform for cpu in ("aarch64", "x86_64", "universal")},
        }
        (ASSETS / "latest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    names = asset_names(version, release)
    require_files(ASSETS, names)
    print("Staged", ", ".join(names))
    if release:
        return asset_digest(names)


def render_cask(source, version, digest):
    url = f'{RELEASES}/download/v#{{version}}/Lumen_#{{version}}_universal.dmg'
    if source.count(f'  url "{url}"') != 1:
        raise ValueError("Cask URL does not match the universal DMG")
    versions = re.findall(r'^  version "([^"]+)"$', source, re.M)
    if len(versions) != 1 or version_tuple(versions[0]) > version_tuple(version):
        raise ValueError("Missing, ambiguous or newer cask version. Refusing to overwrite main")
    updated = source.replace(f'  version "{versions[0]}"', f'  version "{version}"', 1)
    updated, count = re.subn(r'^  sha256 "[0-9a-f]{64}"$', f'  sha256 "{digest}"', updated, flags=re.M)
    if count != 1:
        raise ValueError("Expected exactly one cask SHA-256")
    return updated


def gh(*args, payload=None):
    return subprocess.check_output(
        ["gh", *args], input=json.dumps(payload) if payload is not None else None, text=True
    )


def check_remote_tag(tag):
    # A rerun may be building an older event after the tag was moved.
    obj = json.loads(gh("api", f"repos/{REPO}/git/ref/tags/{tag}"))["object"]
    expected = os.environ["GITHUB_SHA"]
    if obj["type"] == "tag" and obj["sha"] != expected:
        obj = json.loads(gh("api", f"repos/{REPO}/git/tags/{obj['sha']}"))["object"]
    if obj["type"] not in ("commit", "tag") or obj["sha"] != expected:
        raise ValueError(f"{tag} no longer matches the triggering revision. Refusing to publish")


def publish(config):
    check(config)
    version = config["version"]
    tag = f"v{version}"
    if (os.environ["GITHUB_EVENT_NAME"], os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_REF"]) != (
        "push", REPO, f"refs/tags/{tag}"
    ):
        raise ValueError("Only a canonical version tag push may publish")
    notes = SIGNING_NOTES[os.environ["SIGNING"]]
    names = asset_names(version, True)
    require_files(ASSETS, names)
    if asset_digest(names) != os.environ["ASSET_DIGEST"]:
        raise ValueError("Downloaded assets differ from the verified macOS build. Refusing to publish")

    # Read main before publishing. The blob SHA makes the later edit conditional
    # on this exact cask, without checking out main or committing unrelated files.
    endpoint = f"repos/{REPO}/contents/{CASK}"
    blob = json.loads(gh("api", endpoint + "?ref=main"))
    current = base64.b64decode(blob["content"]).decode()
    digest = sha256(ASSETS / dmg_name(version))
    updated = render_cask(current, version, digest)
    # A failed cask edit can be retried with the same artifact. Never clobber a
    # published release, even if a full rebuild produced different binaries.
    published = gh("api", "--paginate", f"repos/{REPO}/releases", "--jq", ".[].tag_name")
    check_remote_tag(tag)
    if tag not in published.splitlines():
        print(gh("release", "create", tag, "--verify-tag", "--generate-notes", "--notes", notes,
                 *(ASSETS / name for name in names)))
    else:
        print(f"Found an existing release for {tag}. Checking its assets before retrying the cask edit")
    latest = json.loads(gh("api", f"repos/{REPO}/releases/latest"))
    if latest["tag_name"] != tag:
        raise ValueError(f"{tag} is not the latest published release. Cask unchanged")
    with tempfile.TemporaryDirectory() as tmp:
        patterns = [flag for name in names for flag in ("-p", name)]
        gh("release", "download", tag, "--dir", tmp, *patterns)
        require_files(Path(tmp), names)
        for name in names:
            if sha256(Path(tmp) / name) != sha256(ASSETS / name):
                raise ValueError(f"Published asset differs: {name}. Cask unchanged")
    print(f"Verified published assets. {names[0]} SHA-256 {digest}")
    if updated == current:
        print("Homebrew cask already current")
        return
    gh("api", "--method", "PUT", endpoint, "--input", "-", payload={
        "message": f"cask: lumen-finder {version} [skip ci]",
        "branch": "main",
        "sha": blob["sha"],
        "content": base64.b64encode(updated.encode()).decode(),
    })
    print(f"Updated {CASK} on main")


if __name__ == "__main__":
    try:
        config = json.loads(CONFIG.read_text())
        if sys.argv[1:] == ["stage"]:
            digest = stage(config, os.environ["RELEASE"] == "true")
            if digest:
                with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                    print(f"digest={digest}", file=output)
        elif sys.argv[1:] == ["publish"]:
            publish(config)
        elif sys.argv[1:] == ["check"]:
            check(config)
        else:
            sys.exit("Usage: release.py check|stage|publish")
    except (KeyError, ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f"::error::{error}")
