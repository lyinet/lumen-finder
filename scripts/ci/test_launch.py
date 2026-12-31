"""Keep the macOS launch check aligned with the app's startup log line."""

from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]


class Launch(unittest.TestCase):
    def test_launch_script_looks_for_the_current_index_ready_log(self):
        launch = (ROOT / "scripts/ci/launch.sh").read_text()
        main = (ROOT / "app/src-tauri/src/main.rs").read_text()
        self.assertIn('log::info!("index ready in {} ms (recovered: {})"', main)
        self.assertEqual(launch.count("grep -q 'index ready'"), 2)
        self.assertNotIn("index open", launch)
