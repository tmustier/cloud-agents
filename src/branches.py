"""Prints the branches under the directory given as argv[1] that end in a commit made there, as JSON (`parseBranchHeads` in src/landing.ts)."""

import json
import os
import re
import subprocess
import sys

ROOT = os.path.realpath(sys.argv[1])
SKIPPED = {".git", "node_modules", ".venv", "venv", "__pycache__", ".cache"}
# agent-default (not a user rule): 2026-12-26 — how deep to look for repositories, as container/changes.py does, and how many branches one answer may name.
MAX_DEPTH = 4
MAX_BRANCHES = 30
WORK = re.compile(r"(commit|cherry-pick|revert|am)\b")
STEP = re.compile(r"(?:rebase|pull)\b[^:(]*\((\w+)\)")
JOINED = re.compile(r"(merge|pull)\b")
GITHUB = re.compile(r"(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)([\w.-]+/[\w.-]+?)(?:\.git)?/?")


def git(repo, *args):
    run = subprocess.run(
        ["git", "-c", "safe.directory=*", "-c", "core.fsmonitor=false", "-C", repo, *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env={**os.environ, "GIT_OPTIONAL_LOCKS": "0", "LC_ALL": "C"},
    )
    return run.stdout.decode(errors="replace").strip() if run.returncode == 0 else ""


def is_ancestor(repo, old, new):
    return git(repo, "merge-base", old, new) == old


def makes_commit(message):
    """Whether a line in the log of where HEAD has been is about a commit created here, not one that came from elsewhere."""
    if "Fast-forward" in message:
        return False
    if WORK.match(message):
        return True
    step = STEP.match(message)
    if step is not None:
        return step.group(1) not in ("start", "finish", "abort")
    return JOINED.match(message) is not None


def made_here(repo):
    log = os.path.join(repo, git(repo, "rev-parse", "--git-path", "logs/HEAD"))
    made = set()
    if os.path.isfile(log):
        with open(log, errors="replace") as lines:
            for line in lines:
                oids, _, message = line.rstrip("\n").partition("\t")
                if makes_commit(message):
                    made.add(oids.split(" ", 2)[1])
    return made


def branches_of(repo):
    """Each commit once: by the branch GitHub has it as, and not for a branch that another continues."""
    origin = GITHUB.fullmatch(git(repo, "config", "--get", "remote.origin.url"))
    if origin is None:
        return []
    made = made_here(repo)
    refs = git(repo, "for-each-ref", "--format=%(objectname) %(refname)", "refs/heads")
    heads = [line.split(" ", 1) for line in refs.splitlines()]
    own = [(head, ref.removeprefix("refs/heads/")) for head, ref in heads if head in made]

    def is_on_github_as(pair):
        head, branch = pair
        return git(repo, "rev-parse", "--verify", "--quiet", f"refs/remotes/origin/{branch}") == head

    found = {}
    for head, branch in sorted(own, key=is_on_github_as, reverse=True)[:MAX_BRANCHES]:
        if head in found or any(other != head and is_ancestor(repo, head, other) for other, _ in own):
            continue
        on_github = git(repo, "for-each-ref", "--count=1", "--contains", head, "refs/remotes")
        found[head] = {"repo": origin.group(1), "branch": branch, "head": head, "pushed": on_github != ""}
    return list(found.values())


def repositories():
    found = []

    def visit(path, depth, inside):
        if os.path.lexists(os.path.join(path, ".git")):
            found.append(path)
            inside = True
        with os.scandir(path) as entries:
            for entry in sorted(entries, key=lambda e: e.name):
                if entry.is_dir(follow_symlinks=False) and entry.name not in SKIPPED and (depth < MAX_DEPTH or not inside):
                    visit(entry.path, depth + 1, inside)

    if os.path.isdir(ROOT):
        visit(ROOT, 0, False)
    return found


branches = [branch for repo in repositories() for branch in branches_of(repo)]
sys.stdout.write(json.dumps(branches[:MAX_BRANCHES]))
