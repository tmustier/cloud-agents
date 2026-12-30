import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { packWorkspace, workspaceChanges } from "../src/workspace-pack";

it.runIf(process.platform === "linux")(
  "keeps work in the portable backup and lets project setup rebuild ignored installs",
  () => {
    const cwd = mkdtempSync(join(tmpdir(), "backup-"));
    const run = (script: string) =>
      execFileSync("bash", ["-ec", script], { cwd, encoding: "utf8" });
    try {
      run(`
mkdir repo
cd repo
git init -q
printf '%s\\n' node_modules .env .pytest_cache .cache > .gitignore
mkdir -p .agents .pytest_cache .cache
touch .env .pytest_cache/state .cache/important
printf 'mkdir node_modules && echo built > node_modules/proof\\n' > .agents/setup
for d in . 'package [1]' 'package 1' tracked unlocked; do
  mkdir -p "$d/node_modules"
  touch "$d/package.json" "$d/node_modules/.package-lock.json" "$d/node_modules/foo"
done
touch package-lock.json 'package [1]/package-lock.json' tracked/package-lock.json
git add -f tracked/node_modules/foo
mkdir -p pnpm/node_modules
touch pnpm/{package.json,pnpm-lock.yaml,node_modules/.modules.yaml}
`);
      const pack = (project: boolean) => {
        run(`( ${packWorkspace("repo", "../stamp", project, "1")} ) > backup 2> diagnostics`);
        expect(run("cat diagnostics").trim()).toBe(
          `archive-bytes:${run("stat -c %s backup").trim()}`,
        );
        return run("tar -tf backup").split("\n");
      };
      const files = pack(true);
      expect(files).not.toContain("./node_modules/foo");
      expect(files).not.toContain("./package [1]/node_modules/foo");
      expect(files).not.toContain("./pnpm/node_modules/.modules.yaml");
      expect(files).not.toContain("./.pytest_cache/state");
      for (const file of [
        ".env",
        ".cache/important",
        ".git/index",
        "package 1/node_modules/foo",
        "tracked/node_modules/foo",
        "unlocked/node_modules/foo",
      ]) {
        expect(files).toContain(`./${file}`);
      }
      expect(
        run(
          "mkdir restored; tar -xf backup -C restored; cd restored; bash .agents/setup; cat node_modules/proof",
        ),
      ).toBe("built\n");
      expect(pack(false)).toContain("./node_modules/foo");
      run("rm repo/.agents/setup");
      expect(pack(true)).toContain("./node_modules/foo");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === "linux")(
  "skips excluded trees and their writes, not changes to what belongs in the backup",
  () => {
    const cwd = mkdtempSync(join(tmpdir(), "backup-"));
    const run = (script: string) =>
      execFileSync("bash", ["-ec", script], { cwd, encoding: "utf8" });
    try {
      run(`mkdir repo; cd repo
git init -q
echo node_modules > .gitignore
mkdir -p .agents node_modules 'a [1]/node_modules' 'a 1/node_modules'
touch .agents/setup package.json package-lock.json node_modules/.package-lock.json work
touch 'a [1]/package.json' 'a [1]/package-lock.json' 'a [1]/node_modules/.package-lock.json' 'a 1/node_modules/work'
touch node_modules/pkg-{1..100}`);
      run(`( ${packWorkspace("repo", "../stamp", true, "1")} ) > backup 2> diagnostics`);
      run("mv stamp.new stamp");
      const check = workspaceChanges("repo", "../stamp", true, "1", false);
      const wholeCheck = workspaceChanges("repo", "../stamp", true, "1", true);
      const visited = (whole: boolean) =>
        run((whole ? wholeCheck : check).replace("-cnewer", String.raw`-printf '%p\n' -cnewer`))
          .split("\n")
          .filter((path) => path.startsWith("./node_modules/pkg-"));
      expect(visited(true)).toHaveLength(100);
      expect(visited(false)).toHaveLength(0);
      run("echo updated > repo/node_modules/pkg-1");
      expect(run(check)).toBe("");
      expect(run(wholeCheck)).toContain("node_modules/pkg-1");
      expect(() => run(workspaceChanges("repo", "../stamp", true, "2", false))).toThrow();
      run("echo work > 'repo/a 1/node_modules/work'");
      expect(run(check)).toContain("a 1/node_modules/work");
      run("rm repo/node_modules/.package-lock.json");
      expect(() => run(check)).toThrow();
      run("echo 1 > stamp; touch -r stamp.start stamp; rm repo/work");
      expect(run(check)).toBe(".\n");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
