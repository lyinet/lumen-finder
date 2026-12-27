"""Offline regression tests. Never invoke GitHub, a signer or a real key."""

import base64
import contextlib
import io
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import release as ci


class Release(unittest.TestCase):
    def setUp(self):
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        self.config = json.loads(ci.CONFIG.read_text())
        self.version = self.config["version"]
        self.dmg = ci.dmg_name(self.version)
        self.tag = "v" + self.version
        self.cask = Path(ci.CASK).read_text()
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        root = Path(work.name)
        self.enterContext(patch.multiple(ci, BUNDLE=root / "bundle", ASSETS=root / "assets"))
        self.enterContext(patch.dict(os.environ, GITHUB_REF="refs/tags/" + self.tag,
                                     GITHUB_REPOSITORY=ci.REPO, GITHUB_EVENT_NAME="push", SIGNING="adhoc"))
        self.gh = self.enterContext(patch.object(ci, "gh"))
        self.run = self.enterContext(patch.object(subprocess, "run"))
        (ci.BUNDLE / "dmg").mkdir(parents=True)
        (ci.BUNDLE / "dmg" / self.dmg).write_bytes(b"sample DMG")
        (ci.BUNDLE / "macos").mkdir()
        (ci.BUNDLE / "macos/Lumen.app.tar.gz").write_bytes(b"archive")
        self.sig = ci.BUNDLE / "macos/Lumen.app.tar.gz.sig"
        self.sig.write_bytes(base64.b64encode(b"signature") + b"\n")

    def test_preview_needs_no_signature_and_has_no_manifest(self):
        self.sig.unlink()
        ci.stage(self.config, False)
        self.run.assert_not_called()
        self.assertEqual({p.name for p in ci.ASSETS.iterdir()}, {self.dmg, ci.ALFRED})
        with zipfile.ZipFile(ci.ASSETS / ci.ALFRED) as workflow:
            self.assertTrue(plistlib.loads(workflow.read("info.plist"))["bundleid"])

    def test_signed_universal_manifest(self):
        ci.stage(self.config, True)
        self.assertEqual(self.run.call_args.args[0][:3], ["minisign", "-Vm", ci.ASSETS / ci.ARCHIVE])
        data = json.loads((ci.ASSETS / "latest.json").read_text())
        self.assertEqual(data["version"], self.version)
        self.assertEqual(set(data["platforms"]), {"darwin-aarch64", "darwin-x86_64", "darwin-universal"})
        for platform in data["platforms"].values():
            self.assertEqual(platform["signature"], self.sig.read_text().strip())
            self.assertEqual(platform["url"], f"{ci.RELEASES}/download/{self.tag}/{ci.ARCHIVE}")

    def test_signature_failure_aborts_before_manifest(self):
        self.run.side_effect = subprocess.CalledProcessError(1, "minisign")
        with self.assertRaises(subprocess.CalledProcessError):
            ci.stage(self.config, True)
        self.assertFalse((ci.ASSETS / "latest.json").exists())

    def test_missing_signature(self):
        self.sig.unlink()
        with self.assertRaises(FileNotFoundError):
            ci.stage(self.config, True)

    def test_extra_dmg_rejected(self):
        (ci.BUNDLE / "dmg/old.dmg").touch()
        with self.assertRaisesRegex(ValueError, "Expected one"):
            ci.stage(self.config, False)

    def test_tag_and_event_guard(self):
        with patch.dict(os.environ, GITHUB_REF="refs/tags/v0.0.0-rc"):
            with self.assertRaisesRegex(ValueError, "Tag"):
                ci.check(self.config)
        for key, value in [("GITHUB_EVENT_NAME", "workflow_dispatch"), ("GITHUB_REPOSITORY", "fork/lumen")]:
            with patch.dict(os.environ, {key: value}), self.assertRaisesRegex(ValueError, "canonical"):
                ci.publish(self.config)
        self.gh.assert_not_called()
        self.run.assert_not_called()

    def test_cask_rejects_downgrade_or_ambiguous_fields(self):
        for source in (self.cask.replace("Lumen_#", "Wrong_#"),
                       re.sub(r'^  version ".*"$', '  version "999.0.0"', self.cask, flags=re.M),
                       self.cask.replace("  sha256", "  unknown"), self.cask * 2):
            with self.assertRaises(ValueError):
                ci.render_cask(source, self.version, "0" * 64)

    def publish_fixture(self, existing, corrupt=False, moved=False):
        os.environ["ASSET_DIGEST"] = ci.stage(self.config, True)
        os.environ["GITHUB_SHA"] = "build"

        def github(*args, payload=None):
            if args[0] == "api" and args[1].endswith("?ref=main"):
                return json.dumps({"sha": "base", "content": base64.b64encode(self.cask.encode()).decode()})
            if args[:2] == ("api", "--paginate"):
                return self.tag + "\n" if existing else ""
            if args == ("api", f"repos/{ci.REPO}/git/ref/tags/{self.tag}"):
                return json.dumps({"object": {"type": "commit", "sha": "other" if moved else "build"}})
            if args[:2] == ("release", "create"):
                self.assertFalse(existing)
                self.assertIn("--verify-tag", args)
                self.assertIn(ci.SIGNING_NOTES["adhoc"], args)
                return "fixture release"
            if args == ("api", f"repos/{ci.REPO}/releases/latest"):
                return json.dumps({"tag_name": self.tag})
            if args[:2] == ("release", "download"):
                destination = Path(args[4])
                shutil.copytree(ci.ASSETS, destination, dirs_exist_ok=True)
                if corrupt:
                    (destination / self.dmg).write_bytes(b"different DMG")
                return ""
            if args[:3] == ("api", "--method", "PUT"):
                self.assertEqual(args[3], f"repos/{ci.REPO}/contents/{ci.CASK}")
                self.assertEqual(payload["sha"], "base")
                self.assertEqual(payload["branch"], "main")
                self.cask = base64.b64decode(payload["content"]).decode()
                return ""
            self.fail(args)

        self.gh.side_effect = github
        ci.publish(self.config)

    def test_corrupt_download_aborts_before_github_access(self):
        os.environ["ASSET_DIGEST"] = ci.stage(self.config, True)
        (ci.ASSETS / "latest.json").write_text("{}")
        with self.assertRaisesRegex(ValueError, "Downloaded assets differ"):
            ci.publish(self.config)
        self.gh.assert_not_called()

    def test_moved_tag_blocks_release_and_cask(self):
        with self.assertRaisesRegex(ValueError, "no longer matches"):
            self.publish_fixture(existing=False, moved=True)
        self.assertFalse(any("create" in c.args or "PUT" in c.args for c in self.gh.call_args_list))

    def test_annotated_tag_resolves_to_triggering_commit(self):
        os.environ["GITHUB_SHA"] = "build"
        self.gh.side_effect = [
            json.dumps({"object": {"type": "tag", "sha": "annotation"}}),
            json.dumps({"object": {"type": "commit", "sha": "build"}}),
        ]
        ci.check_remote_tag(self.tag)
        self.gh.assert_called_with("api", f"repos/{ci.REPO}/git/tags/annotation")

    def test_release_and_cask_use_published_dmg(self):
        self.publish_fixture(existing=False)
        self.assertTrue(any(call.args[:2] == ("release", "create") for call in self.gh.call_args_list))
        self.assertIn(f'  sha256 "{ci.sha256(ci.ASSETS / self.dmg)}"', self.cask)
        self.assertIn(f'  version "{self.version}"', self.cask)

    def test_retry_never_overwrites_mismatched_release(self):
        with self.assertRaisesRegex(ValueError, "Published asset differs"):
            self.publish_fixture(existing=True, corrupt=True)
        self.assertFalse(any("PUT" in call.args for call in self.gh.call_args_list))

    def test_retry_skips_an_already_current_cask(self):
        digest = ci.sha256(ci.BUNDLE / "dmg" / self.dmg)
        self.cask = ci.render_cask(self.cask, self.version, digest)
        self.publish_fixture(existing=True)
        self.assertFalse(any("PUT" in call.args for call in self.gh.call_args_list))


if __name__ == "__main__":
    unittest.main()
