import json
import subprocess
import tempfile
import unittest
from pathlib import Path

script = Path(__file__).resolve().parent.parent / "scripts/workspace.py"


class Workspace(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for name, value in {
            "AGENTS.md": "Use Python",
            "a.txt": "one\n",
            "test_a.py": "import unittest\nclass Test(unittest.TestCase):\n def test_file(self):\n  self.assertEqual(open('a.txt').read().strip(), 'two')\n",
        }.items():
            (self.root / name).write_text(value)
        for args in [
            ["init"],
            ["add", "."],
            [
                "-c",
                "user.name=test",
                "-c",
                "user.email=test@example.test",
                "commit",
                "-m",
                "initial",
            ],
        ]:
            subprocess.run(
                ["git", *args], cwd=self.root, capture_output=True, check=True
            )

    def call(self, **request):
        result = subprocess.run(
            ["python3", "-I", script],
            cwd=self.root,
            input=json.dumps(request),
            text=True,
            check=False,
            capture_output=True,
        )
        if result.returncode:
            raise ValueError(result.stderr)
        return json.loads(result.stdout)

    def test_rules_edit_and_test(self):
        self.assertIn("Use Python", self.call(action="list")["rules"])
        self.assertFalse(self.call(action="test")["passed"])
        self.call(action="edit", edits=[{"path": "a.txt", "old": "one", "new": "two"}])
        self.assertTrue(self.call(action="test")["passed"])

    def test_resume_and_incremental_patch(self):
        self.call(
            action="edit",
            edits=[
                {"path": "a.txt", "old": "one", "new": "two"},
                {"path": "b.txt", "old": "", "new": "new\n"},
            ],
        )
        saved = self.call(action="snapshot")
        self.assertEqual(saved["lines"], 3)
        self.assertEqual(
            saved["files"],
            [
                {"path": "a.txt", "content": "two\n"},
                {"path": "b.txt", "content": "new\n"},
            ],
        )
        for command in [["git", "reset", "--hard"], ["git", "clean", "-fd"]]:
            subprocess.run(command, cwd=self.root, check=True, capture_output=True)
        self.call(action="restore", files=saved["files"])
        self.assertEqual(saved, self.call(action="snapshot"))
        self.call(action="restore", files=saved["files"], baseline=True)
        self.call(
            action="edit", edits=[{"path": "b.txt", "old": "new", "new": "latest"}]
        )
        self.assertEqual(
            self.call(action="snapshot")["files"],
            [{"path": "b.txt", "content": "latest\n"}],
        )

    def test_stays_in_repository(self):
        (self.root / "link").symlink_to("a.txt")
        for name in ["../a.txt", "/tmp/other", ".git/config", "link"]:
            with self.assertRaises(ValueError):
                self.call(
                    action="edit", edits=[{"path": name, "old": "one", "new": "two"}]
                )
