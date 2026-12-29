"""One JSON operation per process. Only repository checks execute project code."""

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def git(*args):
    return subprocess.check_output(["git", *args], timeout=45).decode()


def safe(name):
    path = Path(name)
    if (
        not name
        or path.is_absolute()
        or str(path) != name
        or any(p.lower() in ("..", ".git") for p in name.split("/"))
        or re.search(r"[\x00-\x1f\\]", name)
        or path.resolve() != Path.cwd() / path
        or path.is_symlink()
    ):
        raise ValueError("unsafe path")
    return path


def source(name):
    path = safe(name)
    if not path.is_file() or path.stat().st_size > 350000:
        raise ValueError("not a small text file")
    text = path.read_bytes().decode()
    if "\0" in text:
        raise ValueError("binary file")
    return text


def excerpt(text, terms):
    if not terms or len(text) <= 3000:
        return text[:14000]
    matches = []
    for term in terms:
        found = re.finditer(re.escape(term), text, re.IGNORECASE)
        for i, match in enumerate(found):
            if i == 32:
                break
            start, end = match.span()
            quoted = start and text[start - 1] in "'\"" and text[end:end + 1] == text[start - 1]
            matches.append((start, term, bool(quoted)))

    def relevance(match):
        pos, term, quoted = match
        nearby = {word for p, word, _ in matches if abs(pos - p) < 450}
        return quoted, len(nearby), len(term)

    centers = sorted(matches, key=relevance, reverse=True)
    sections = []
    for pos, _, _ in centers:
        if all(abs(pos - prev) > 1000 for prev in sections):
            sections.append(pos)
            if len(sections) == 3:
                break
    return "\n…\n".join(
        text[max(0, pos - 400) : pos + 600] for pos in sorted(sections)
    ) or text[:3000]


def edit(edits):
    updates = {}
    for item in edits:
        name = item["path"]
        path = safe(name)
        text = (
            updates[name]
            if name in updates
            else source(name)
            if path.exists()
            else None
        )
        old, new = item["old"], item["new"]
        if text is None and old == "" and new:
            updates[name] = new
        elif old and text and text.count(old) == 1:
            updates[name] = text.replace(old, new, 1)
        else:
            return {
                "error": f"{name}: old must match exactly once. Read the file again."
            }
    for name, text in updates.items():
        path = safe(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode())
    return {"updated": list(updates)}


def test():
    commands = [["git", "diff", "--cached", "--check"]]
    build = None
    if Path("package.json").is_file() and not Path("package.json").is_symlink():
        scripts = json.loads(source("package.json")).get("scripts", {})
        if "test" in scripts:
            if Path("package-lock.json").exists():
                commands += [["npm", "ci", "--ignore-scripts"], ["npm", "test"]]
            else:
                install = ["bun", "install", "--ignore-scripts"]
                if Path("bun.lock").exists() or Path("bun.lockb").exists():
                    install.append("--frozen-lockfile")
                commands += [install, ["bun", "run", "test"]]
            if "build" in scripts:
                build = [commands[-1][0], "run", "build"]
    elif (
        any(Path().glob("test*.py"))
        or Path("tests").is_dir()
        and any(Path("tests").glob("test*.py"))
    ):
        commands.append(
            [
                "python3",
                "-m",
                "unittest",
                "discover",
                "-s",
                "tests" if Path("tests").is_dir() else ".",
            ]
        )
    log = []
    while commands:
        command = commands.pop(0)
        with tempfile.TemporaryFile() as out:
            label = " ".join(command)
            try:
                result = subprocess.run(
                    command,
                    check=False,
                    stdout=out,
                    stderr=subprocess.STDOUT,
                    env={**os.environ, "CI": "true"},
                    timeout=45,
                )
            except subprocess.TimeoutExpired:
                return {"passed": False, "output": label + " · timeout"}
            out.seek(max(0, out.tell() - 3000))
            log.append(
                f"$ {label} ({result.returncode})\n{out.read().decode(errors='replace')}"
            )
            if result.returncode:
                if build and command[-1] == "test" and " ".join(build) in log[-1]:
                    commands.extend([build, command])
                    build = None
                    continue
                return {"passed": False, "output": "\n".join(log)[-4500:]}
    if len(log) == 1:
        log.append("자동 실행할 테스트를 찾지 못해 공백 오류만 검사했습니다.")
    return {"passed": True, "output": "\n".join(log)[-4500:]}


def run(req):
    action = req["action"]
    if action == "clone":
        repo = req["repo"]
        if not re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", repo) or repo in (".", ".."):
            raise ValueError("invalid repository")
        url = f"https://github.com/DaleStudy/{repo}.git"
        options = ("-c", "http.followRedirects=false", "-c", "credential.helper=")
        git("init", "-q")
        sha, branch = req.get("sha"), None
        if sha is None:
            refs = git(*options, "ls-remote", "--symref", url, "HEAD")
            match = re.fullmatch(
                r"ref: refs/heads/(.+)\tHEAD\n([0-9a-f]{40})\tHEAD\n?", refs
            )
            if not match:
                raise ValueError("no default branch")
            branch, sha = match.groups()
        if not re.fullmatch(r"[0-9a-f]{40}", sha):
            raise ValueError("invalid revision")
        git(*options, "fetch", "--quiet", "--depth=1", url, sha)
        git("checkout", "--quiet", "--detach", sha)
        return {"sha": git("rev-parse", "HEAD").strip(), "branch": branch}
    if action == "restore":
        for item in req["files"]:
            path = safe(item["path"])
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(item["content"].encode())
        if req.get("baseline"):
            git("add", "-A")
            git(
                "-c",
                "user.name=Preview",
                "-c",
                "user.email=preview@example.invalid",
                "commit",
                "--quiet",
                "--allow-empty",
                "-m",
                "simulated baseline",
            )
        return {"restored": True}
    if action == "snapshot":
        git("add", "-A")
        names = git("diff", "--cached", "--name-only", "-z").split("\0")[:-1]
        files = []
        for name in names:
            content = source(name)
            if git("show", ":" + name) != content:
                raise ValueError("Git filters changed file content")
            files.append({"path": name, "content": content})
        diff = git(
            "-c",
            "core.quotePath=false",
            "diff",
            "--cached",
            "--no-ext-diff",
            "--no-textconv",
            "--text",
        )
        lines = sum(
            int(n)
            for line in git("diff", "--cached", "--numstat", "--text").splitlines()
            for n in line.split("\t")[:2]
        )
        if (
            len(diff.encode()) > 200000
            or sum(len(f["content"].encode()) for f in files) > 1000000
        ):
            raise ValueError("patch too large")
        return {"files": files, "diff": diff, "lines": lines}
    if action == "list":
        names = git("ls-files", "-z").split("\0")
        rules = "\n".join(
            source(n)[:4000]
            for n in ["AGENTS.md", "CONTRIBUTING.md", ".github/CONTRIBUTING.md"]
            if n in names and not Path(n).is_symlink()
        )
        return {"paths": "\n".join(names)[:26000], "rules": rules}
    if action == "read":
        files = {}
        for name in req["paths"]:
            try:
                files[name] = excerpt(source(name), req.get("terms"))
            except (ValueError, OSError):
                files[name] = None
        return files
    if action == "edit":
        return edit(req["edits"])
    if action == "test":
        return test()
    raise ValueError("unknown operation")


if __name__ == "__main__":
    print(json.dumps(run(json.load(sys.stdin)), ensure_ascii=False))
