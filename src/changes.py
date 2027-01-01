"""Prints what an agent changed under the directory given as argv[1], as JSON (`parseWorkspaceChanges` in src/changes.ts)."""

import json
import os
import re
import subprocess
import sys

ROOT = os.path.realpath(sys.argv[1])
SKIPPED = {".git", "node_modules", ".venv", "venv", "__pycache__", ".cache"}
# agent-default (not a user rule): 2026-12-21 — how deep to look for repositories, and what one answer may hold.
MAX_DEPTH = 4
MAX_FILES = 300
MAX_PATCH = 60_000
MAX_TOTAL = 700_000
WORK = re.compile(r"(commit|cherry-pick|revert|am)\b")


def git(repo, *args, check=True):
    run = subprocess.run(
        ["git", "-c", "safe.directory=*", "-c", "core.fsmonitor=false", "-C", repo, *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env={**os.environ, "GIT_OPTIONAL_LOCKS": "0", "LC_ALL": "C"},
    )
    if check and run.returncode != 0:
        raise RuntimeError(f"git {args[0]} in {repo}: {run.stderr.decode(errors='replace').strip()}")
    return run.stdout.decode(errors="replace") if run.returncode == 0 else ""


def is_ancestor(repo, old, new):
    return git(repo, "merge-base", old, new, check=False).strip() == old


def work_started_at(repo, head):
    """The commit the agent's first own commit stands on, from the log of where HEAD has been."""
    log = os.path.join(repo, git(repo, "rev-parse", "--git-path", "logs/HEAD").strip())
    if not os.path.exists(log):
        return head
    with open(log, errors="replace") as lines:
        for line in lines:
            oids, _, message = line.rstrip("\n").partition("\t")
            old = oids.split(" ", 1)[0]
            if not WORK.match(message):
                continue
            if set(old) == {"0"}:
                return git(repo, "hash-object", "-t", "tree", "/dev/null").strip()
            if is_ancestor(repo, old, head):
                return old
    return head


def base_of(repo):
    head = git(repo, "rev-parse", "--verify", "--quiet", "HEAD", check=False).strip()
    if head == "":
        return git(repo, "hash-object", "-t", "tree", "/dev/null").strip()
    start = work_started_at(repo, head)
    fork = git(repo, "merge-base", "HEAD", "origin/HEAD", check=False).strip()
    # What the default branch has is done; so work that landed, or was rebased onto newer commits, starts after them.
    if fork != "" and is_ancestor(repo, start, fork):
        return fork
    return start


def added(root, path):
    file = {"path": path, "status": "added", "additions": 0, "deletions": 0}
    full = os.path.join(root, path)
    if os.path.islink(full):
        text = os.readlink(full)
    else:
        if os.path.getsize(full) > MAX_PATCH:
            return {**file, "omitted": True}
        with open(full, "rb") as handle:
            data = handle.read()
        try:
            text = data.decode()
        except UnicodeDecodeError:
            return {**file, "binary": True}
        if "\0" in text:
            return {**file, "binary": True}
    lines = text.split("\n")
    ends = lines[-1] == ""
    if ends:
        lines.pop()
    if lines:
        file["additions"] = len(lines)
        file["patch"] = "\n".join(
            [f"@@ -0,0 +1,{len(lines)} @@", *("+" + line for line in lines)]
            + ([] if ends else ["\\ No newline at end of file"])
        )
    return file


STATUS = {"A": "added", "D": "deleted", "R": "renamed", "C": "added"}


def tracked(repo, base):
    options = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "--diff-filter=u"]
    out = git(repo, *options, "--raw", "--numstat", "--patch", "-z", base)
    if out == "":
        return []
    pos = 0
    raw = []
    while pos < len(out) and out[pos] == ":":
        end = out.index("\0", pos)
        letter = out[pos:end].rsplit(" ", 1)[1][0]
        pos = end + 1
        old = None
        if letter in "RC":
            end = out.index("\0", pos)
            old = out[pos:end]
            pos = end + 1
        end = out.index("\0", pos)
        path = out[pos:end]
        pos = end + 1
        raw.append((letter, old, path))
    files = []
    for letter, old, path in raw:
        end = out.index("\0", pos)
        additions, deletions, inline = out[pos:end].split("\t", 2)
        pos = end + 1
        if inline == "":
            pos = out.index("\0", pos) + 1
            pos = out.index("\0", pos) + 1
        file = {
            "path": path,
            "status": STATUS.get(letter, "modified"),
            "additions": 0 if additions == "-" else int(additions),
            "deletions": 0 if deletions == "-" else int(deletions),
        }
        if letter == "R":
            file["from"] = old
        if additions == "-":
            file["binary"] = True
        files.append(file)
    if pos < len(out) and out[pos] == "\0":
        pos += 1
    patches = iter(re.split(r"^diff --git .*\n", out[pos:], flags=re.M)[1:])
    for (letter, _, _), file in zip(raw, files, strict=True):
        blocks = [next(patches), next(patches)] if letter == "T" else [next(patches)]
        hunks = []
        for patch in blocks:
            start = 0 if patch.startswith("@@ ") else patch.find("\n@@ ") + 1
            if start > 0 or patch.startswith("@@ "):
                hunks.append(patch[start:].removesuffix("\n"))
        if hunks:
            file["patch"] = "\n".join(hunks)
    return files


def repositories():
    found, loose = [], []

    def visit(path, depth, inside):
        if os.path.lexists(os.path.join(path, ".git")):
            found.append(path)
            inside = True
        with os.scandir(path) as entries:
            for entry in sorted(entries, key=lambda e: e.name):
                if entry.is_dir(follow_symlinks=False):
                    if entry.name not in SKIPPED and (depth < MAX_DEPTH or not inside):
                        visit(entry.path, depth + 1, inside)
                elif not inside:
                    loose.append(os.path.relpath(entry.path, ROOT))

    if os.path.isdir(ROOT):
        visit(ROOT, 0, False)
    return found, loose


def main():
    found, loose = repositories()
    repos = []
    budget = {"files": MAX_FILES, "size": MAX_TOTAL}
    more = 0

    def keep(files):
        nonlocal more
        kept = []
        for file in files:
            if budget["files"] == 0:
                more += 1
                continue
            size = len(json.dumps(file, ensure_ascii=False).encode())
            if "patch" in file and (len(file["patch"]) > MAX_PATCH or size > budget["size"]):
                del file["patch"]
                file["omitted"] = True
                size = len(json.dumps(file, ensure_ascii=False).encode())
            budget["files"] -= 1
            budget["size"] -= size
            kept.append(file)
        return kept

    def untracked(root, names):
        nonlocal more
        more += max(0, len(names) - budget["files"])
        return [added(root, name) for name in names[: budget["files"]] if os.path.isfile(os.path.join(root, name))]

    for path in found:
        files = tracked(path, base_of(path))
        names = git(path, "ls-files", "--others", "--exclude-standard", "-z").split("\0")
        files += untracked(path, [name for name in names if name != "" and not name.endswith("/")])
        files = keep(sorted(files, key=lambda file: file["path"]))
        if files:
            repo = {"path": os.path.relpath(path, ROOT), "files": files}
            branch = git(path, "symbolic-ref", "--short", "--quiet", "HEAD", check=False).strip()
            if branch:
                repo["branch"] = branch
            repos.append(repo)
    files = keep(untracked(ROOT, loose))
    if files:
        repos.append({"path": "", "files": files})
    text = json.dumps({"repos": repos, "more": more}, ensure_ascii=False)
    sys.stdout.buffer.write(text.encode(errors="replace"))


main()
