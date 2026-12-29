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

    def test_builds_once_when_tests_require_generated_files(self):
        scripts = {
            "test": "test -e dist/page || (echo 'run bun run build first' && exit 1)",
            "build": "mkdir dist && touch dist/page",
        }
        manifest = self.root / "package.json"
        manifest.write_text(json.dumps({"name": "docs", "scripts": scripts}))
        result = self.call(action="test")
        self.assertTrue(result["passed"], result["output"])
        self.assertEqual(result["output"].count("$ bun run build"), 1)
        scripts["test"] = "echo 'run bun run build first' && exit 1"
        scripts["build"] = "exit 0"
        manifest.write_text(json.dumps({"name": "docs", "scripts": scripts}))
        failed = self.call(action="test")
        self.assertFalse(failed["passed"])
        self.assertEqual(failed["output"].count("$ bun run build"), 1)

    def test_read_relevant_sections_in_large_translations(self):
        paths = ["ko.ts", "en.ts"]
        for path, title in zip(paths, ["글쓰기", "Writing"]):
            (self.root / path).write_text("x" * 20000 + title + " status")
        result = self.call(action="read", paths=paths, terms=["글쓰기", "Writing"])
        self.assertIn("글쓰기 status", result["ko.ts"])
        self.assertIn("Writing status", result["en.ts"])
        self.assertLess(len(result["en.ts"]), 3100)

    def test_keeps_exact_titles_after_repeated_mentions(self):
        text = ('name: "Writing group member", cohort info\n' + 'x' * 1500) * 8
        (self.root / "app.ts").write_text(text + 'title: "Writing group", tag: "Cohort 7"')
        result = self.call(action="read", paths=["app.ts"], terms=["Writing group", "cohort"])
        self.assertIn('tag: "Cohort 7"', result["app.ts"])

    def test_stays_in_repository(self):
        (self.root / "link").symlink_to("a.txt")
        for name in ["../a.txt", "/tmp/other", ".git/config", "link"]:
            with self.assertRaises(ValueError):
                self.call(
                    action="edit", edits=[{"path": name, "old": "one", "new": "two"}]
                )
