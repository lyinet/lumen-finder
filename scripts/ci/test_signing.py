"""Exercise the real Bash preflight and stop at the Cargo invocation."""

import subprocess
import unittest


class Signing(unittest.TestCase):
    def preflight(self, release, **settings):
        # Only pass fixture values. No host credentials or real binaries.
        script = """
            cargo() {
                echo "cargo $*"
                echo "identity=${APPLE_SIGNING_IDENTITY-unset} cert=${APPLE_CERTIFICATE-unset}"
                echo "notary=${APPLE_ID-unset} updater=${TAURI_SIGNING_PRIVATE_KEY-unset}"
                exit 0
            }
            source scripts/ci/bundle.sh
        """
        env = {"RELEASE": str(release).lower(), "PATH": "/usr/bin:/bin", **settings}
        result = subprocess.run(["bash", "-c", script], env=env, capture_output=True, text=True)
        if not result.returncode:
            self.assertIn("cargo tauri build --ci --target universal-apple-darwin", result.stdout)
            self.assertIn("-- --locked", result.stdout)
            self.assertEqual("createUpdaterArtifacts" in result.stdout, not release)
        return result

    def test_preview_strips_signing_environment(self):
        result = self.preflight(False, APPLE_CERTIFICATE="unused", APPLE_ID="unused",
                                TAURI_SIGNING_PRIVATE_KEY="unused")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("identity=- cert=unset", result.stdout)
        self.assertIn("notary=unset updater=unset", result.stdout)

    def test_ad_hoc_is_independent_of_updater(self):
        result = self.preflight(True, TAURI_SIGNING_PRIVATE_KEY="fixture", APPLE_CERTIFICATE="")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("identity=- cert=unset", result.stdout)
        self.assertIn("notary=unset updater=fixture", result.stdout)

    def test_missing_updater_key_fails_closed(self):
        result = self.preflight(True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Missing TAURI_SIGNING_PRIVATE_KEY", result.stdout)

    def test_developer_id_and_notary_are_separate(self):
        developer = dict(TAURI_SIGNING_PRIVATE_KEY="fixture", APPLE_CERTIFICATE="fixture",
                         APPLE_SIGNING_IDENTITY="fixture")
        signed = self.preflight(True, **developer)
        self.assertEqual(signed.returncode, 0, signed.stderr)
        self.assertIn("notary=unset", signed.stdout)
        partial = self.preflight(True, **developer, APPLE_ID="fixture")
        self.assertNotEqual(partial.returncode, 0)
        self.assertIn("Notarization needs", partial.stdout)
        complete = self.preflight(True, **developer, APPLE_ID="fixture", APPLE_PASSWORD="fixture",
                                  APPLE_TEAM_ID="fixture")
        self.assertEqual(complete.returncode, 0, complete.stderr)
        self.assertIn("notary=fixture", complete.stdout)
