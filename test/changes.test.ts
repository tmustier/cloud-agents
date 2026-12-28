import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { parseWorkspaceChanges } from "../src/changes";
import type { ChangedFile } from "../src/changes";
import { parseBranchHeads } from "../src/landing";

const SCRIPT = join(import.meta.dirname, "..", "container", "changes.py");
const BRANCHES = join(import.meta.dirname, "..", "src", "branches.py");

const git = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
const head = (cwd: string) => git(cwd, "rev-parse", "HEAD").trim();
const commit = (cwd: string, name: string, text: string) => {
  writeFileSync(join(cwd, name), text);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", name);
};

describe("workspace changes", () => {
  let dir = "";
  let workspace = "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "changes-"));
    workspace = join(dir, "workspace");
    mkdirSync(workspace);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const read = () =>
    parseWorkspaceChanges(
      execFileSync("python3", ["-I", SCRIPT, workspace], { encoding: "utf8" }),
      7,
    );
  const branches = () =>
    parseBranchHeads(execFileSync("python3", ["-I", BRANCHES, workspace], { encoding: "utf8" }));
  const files = (): Array<ChangedFile> => read().repos.flatMap((repo) => repo.files);
  const summary = () =>
    files().map((file) => `${file.status} ${file.path} +${file.additions} -${file.deletions}`);

  /** An upstream repository with one commit, cloned into the workspace. */
  const clone = () => {
    const upstream = join(dir, "upstream.git");
    git(dir, "init", "--bare", "-b", "main", upstream);
    const seed = join(dir, "seed");
    git(dir, "clone", upstream, seed);
    commit(seed, "a.txt", "one\ntwo\n");
    git(seed, "push", "origin", "HEAD:main");
    git(workspace, "clone", upstream, "app");
    return { app: join(workspace, "app"), seed };
  };

  it("reports nothing for an empty workspace or an untouched clone", () => {
    expect(read()).toEqual({ repos: [], more: 0, capturedAt: 7 });
    clone();
    expect(read().repos).toEqual([]);
  });

  it("joins committed, uncommitted and untracked work, and leaves the repository as it was", () => {
    const { app } = clone();
    git(app, "checkout", "-b", "fix");
    commit(app, "a.txt", "one\n2\n");
    writeFileSync(join(app, "a.txt"), "one\n2\nthree\n");
    writeFileSync(join(app, "new file.txt"), "hi");
    const before = git(app, "status", "--porcelain");
    const [repo] = read().repos;
    expect(repo?.path).toBe("app");
    expect(repo?.branch).toBe("fix");
    expect(summary()).toEqual(["modified a.txt +2 -1", "added new file.txt +1 -0"]);
    expect(repo?.files[0]?.patch).toBe("@@ -1,2 +1,3 @@\n one\n-two\n+2\n+three");
    expect(repo?.files[1]?.patch).toBe("@@ -0,0 +1,1 @@\n+hi\n\\ No newline at end of file");
    expect(git(app, "status", "--porcelain")).toBe(before);
  });

  it("shows work until the default branch has it", () => {
    const { app } = clone();
    git(app, "checkout", "-b", "fix");
    commit(app, "b.txt", "b\n");
    git(app, "push", "origin", "fix");
    expect(summary()).toEqual(["added b.txt +1 -0"]);
    git(app, "push", "origin", "HEAD:main");
    expect(summary()).toEqual([]);
    commit(app, "c.txt", "c\n");
    expect(summary()).toEqual(["added c.txt +1 -0"]);
  });

  it("leaves out other people's commits that were pulled or rebased onto", () => {
    const { app, seed } = clone();
    commit(seed, "theirs.txt", "t\n");
    git(seed, "push", "origin", "HEAD:main");
    git(app, "pull");
    expect(summary()).toEqual([]);
    commit(app, "mine.txt", "m\n");
    commit(seed, "later.txt", "l\n");
    git(seed, "push", "origin", "HEAD:main");
    git(app, "pull", "--rebase");
    expect(summary()).toEqual(["added mine.txt +1 -0"]);
  });

  it("handles renames, deletions, binary files and names with special characters", () => {
    const { app } = clone();
    renameSync(join(app, "a.txt"), join(app, 'ä "b".txt'));
    writeFileSync(join(app, "x.bin"), new Uint8Array([0, 1, 255]));
    git(app, "add", "-A");
    expect(files()).toEqual([
      { path: "x.bin", status: "added", additions: 0, deletions: 0, binary: true },
      { path: 'ä "b".txt', from: "a.txt", status: "renamed", additions: 0, deletions: 0 },
    ]);
    git(app, "reset", "--hard");
    rmSync(join(app, "a.txt"));
    expect(summary()).toEqual(["deleted a.txt +0 -2"]);
  });

  it("covers new repositories with and without commits, and files outside any", () => {
    const fresh = join(workspace, "fresh");
    git(workspace, "init", "-b", "main", fresh);
    writeFileSync(join(fresh, "draft.md"), "d\n");
    expect(summary()).toEqual(["added draft.md +1 -0"]);
    commit(fresh, "draft.md", "d\n");
    mkdirSync(join(workspace, "out", "node_modules"), { recursive: true });
    writeFileSync(join(workspace, "out", "report.md"), "r\n");
    writeFileSync(join(workspace, "out", "node_modules", "x.js"), "x\n");
    expect(read().repos.map((repo) => [repo.path, repo.files.map((file) => file.path)])).toEqual([
      ["fresh", ["draft.md"]],
      ["", ["out/report.md"]],
    ]);
  });

  it("bounds what it reports", () => {
    writeFileSync(join(workspace, "a-big.txt"), "x".repeat(70_000));
    for (let index = 0; index < 310; index++) {
      writeFileSync(join(workspace, `n${index}.txt`), "n\n".repeat(3000));
    }
    const text = execFileSync("python3", ["-I", SCRIPT, workspace], { encoding: "utf8" });
    expect(text.length).toBeLessThan(800_000);
    const changes = parseWorkspaceChanges(text, 1);
    expect(changes.more).toBe(11);
    expect(changes.repos[0]?.files[0]).toEqual({
      path: "a-big.txt",
      status: "added",
      additions: 0,
      deletions: 0,
      omitted: true,
    });
  });

  describe("the branches that end in a commit made here", () => {
    const GITHUB = "https://github.com/ada/app.git";
    /** A clone that takes its upstream for a repository on GitHub. */
    const cloneOfGitHub = () => {
      const made = clone();
      git(made.app, "config", "remote.origin.url", GITHUB);
      git(made.app, "config", `url.${join(dir, "upstream.git")}.insteadOf`, GITHUB);
      return made;
    };

    it("names none in an untouched clone, after a pull, or outside GitHub", () => {
      const { app, seed } = cloneOfGitHub();
      expect(branches()).toEqual([]);
      commit(seed, "theirs.txt", "t\n");
      git(seed, "push", "origin", "HEAD:main");
      git(app, "pull");
      git(app, "pull", "--rebase");
      expect(branches()).toEqual([]);
      git(app, "config", "remote.origin.url", join(dir, "upstream.git"));
      commit(app, "mine.txt", "m\n");
      expect(branches()).toEqual([]);
    });

    it("says whether GitHub has the commit", () => {
      const { app } = cloneOfGitHub();
      git(app, "checkout", "-b", "fix");
      commit(app, "b.txt", "b\n");
      const fix = { repo: "ada/app", branch: "fix", head: head(app) };
      expect(branches()).toEqual([{ ...fix, pushed: false }]);
      git(app, "push", "origin", "fix");
      expect(branches()).toEqual([{ ...fix, pushed: true }]);
      commit(app, "c.txt", "c\n");
      expect(branches()).toEqual([{ ...fix, head: head(app), pushed: false }]);
    });

    it("names a commit once: by the branch GitHub has it as, and not for a branch that another continues", () => {
      const { app } = cloneOfGitHub();
      commit(app, "b.txt", "b\n");
      git(app, "checkout", "-b", "fix");
      git(app, "push", "origin", "fix");
      expect(branches()).toEqual([
        { repo: "ada/app", branch: "fix", head: head(app), pushed: true },
      ]);
      commit(app, "c.txt", "c\n");
      expect(branches().map((one) => one.branch)).toEqual(["fix"]);
    });

    it("drops a branch that went back to what GitHub has, and keeps one that was rebased or merged into", () => {
      const { app, seed } = cloneOfGitHub();
      commit(app, "b.txt", "b\n");
      git(app, "branch", "kept");
      git(app, "reset", "--hard", "origin/main");
      expect(branches().map((one) => one.branch)).toEqual(["kept"]);
      commit(seed, "theirs.txt", "t\n");
      git(seed, "push", "origin", "HEAD:main");
      git(app, "checkout", "kept");
      git(app, "pull", "--rebase", "origin", "main");
      expect(branches()).toEqual([
        { repo: "ada/app", branch: "kept", head: head(app), pushed: false },
      ]);
      git(app, "checkout", "-b", "joined", "HEAD~1");
      commit(app, "d.txt", "d\n");
      git(app, "merge", "--no-edit", "kept");
      expect(branches().map((one) => one.branch)).toEqual(["joined"]);
    });
  });

  it("refuses output in another form", () => {
    expect(() => parseWorkspaceChanges('{"repos":[{"path":1}]}', 1)).toThrow("unknown repository");
  });
});
