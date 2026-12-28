import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { packWorkspace } from "../src/workspace-pack";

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
        run(packWorkspace("repo", "../stamp", "../backup", project, 1));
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
