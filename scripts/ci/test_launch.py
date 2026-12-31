"""Run the CI log predicate on synthetic logs without starting the app."""

from pathlib import Path
import re
import subprocess
import tempfile
import unittest


class LaunchLogTests(unittest.TestCase):
    def test_index_ready(self):
        script = Path(__file__).with_name("launch.sh").read_text()
        predicate = re.search(r"^index_ready\(\) \{.*?^\}", script, re.M | re.S)
        self.assertIsNotNone(predicate)
        command = predicate.group() + '\nindex_ready "$1"'
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            log = Path(tmp) / "synthetic.log"
            for line, expected in [
                ("[lumen][INFO] index ready in 42 ms (recovered: false)", 0),
                ("index ready in 0 ms (recovered: true)", 0),
                ("startup setup ready for first frame in 42 ms", 1),
                ("reindex ready in 42 ms", 1),
                ("index ready in ? ms", 1),
                ("index ready in 42 msec", 1),
                ("index open failed", 1),
            ]:
                with self.subTest(line=line):
                    log.write_text("Lumen starting\n" + line + "\n")
                    result = subprocess.run(["bash", "-c", command, "check", str(log)])
                    self.assertEqual(result.returncode, expected)
