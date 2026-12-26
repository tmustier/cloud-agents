import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { openProject, parseRepo, projectText, repoRefusal, startProject } from "../src/project.ts";
import type { AskGitHub } from "../src/project.ts";

const answers = new Map<string, unknown>([
  ["/repos/me/shop", { full_name: "me/shop", default_branch: "main" }],
  ["/user", { id: 7, login: "me", name: null }],
  ["/repos/me/shop/contents/.agents/skills?ref=main", [{ type: "dir", name: "pricing" }]],
]);
const ask: AskGitHub = async (path) => {
  if (path === "/repos/me/shop/contents/AGENTS.md?ref=main") {
    return new Response("Use pnpm.");
  }
  const answer = answers.get(path);
  return answer === undefined ? new Response("", { status: 404 }) : Response.json(answer);
};

it("reads the ways to name a repository", () => {
  expect(parseRepo("me/shop")).toEqual({ repo: "me/shop" });
  expect(parseRepo("me/shop@fix/tea")).toEqual({ repo: "me/shop", branch: "fix/tea" });
  expect(parseRepo("https://github.com/me/shop.git")).toEqual({ repo: "me/shop" });
  expect(parseRepo("git@github.com:me/shop.git")).toEqual({ repo: "me/shop" });
  for (const bad of ["shop", "../shop", "https://example.com/me/shop", "me/shop; rm -rf /"]) {
    expect(parseRepo(bad)).toBeUndefined();
  }
});

describe("opening a project", () => {
  it("takes its branch, AGENTS.md, skills and whose commits they are", async () => {
    const project = await openProject({ repo: "me/shop" }, ask);
    expect(project).toEqual({
      repo: "me/shop",
      branch: "main",
      author: { login: "me", name: "me", email: "7+me@users.noreply.github.com" },
      agentsMd: "Use pnpm.",
      skills: ["pricing"],
    });
    expect(projectText(project, undefined)).toContain("Use pnpm.");
    expect(projectText(project, ".agents/setup failed with code 1")).toContain(
      "failed with code 1. Read the log",
    );
  });

  it("says when there is no such repository or branch", async () => {
    await expect(openProject({ repo: "me/none" }, ask)).rejects.toThrow("can't see a repository");
    await expect(openProject({ repo: "me/shop", branch: "old" }, ask)).rejects.toThrow(
      "no branch old",
    );
  });
});

it("refuses a repository for an agent on a runner, however that is written", () => {
  for (const target of ["runner:mac", " Runner:mac "]) {
    expect(repoRefusal(target)).toContain("only an agent in a sandbox");
  }
  expect([repoRefusal(undefined), repoRefusal("sandbox")]).toEqual([undefined, undefined]);
});

// The script runs in the Linux sandbox and uses setsid and timeout, which macOS lacks.
it.skipIf(process.platform !== "linux")(
  "clones what it was told to, with secrets only for the repository's scripts",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "project-"));
    const workspace = join(folder, "workspace");
    mkdirSync(workspace);
    const git = `#!/bin/bash
echo "$* PROJECT_REPO=$PROJECT_REPO GIT_DIR=\${GIT_DIR:-}" >> ${folder}/git
if [ "$1" = clone ]; then
  [ ! -e ${folder}/no-clone ] || exit 1
  mkdir -p .git .agents; echo 'echo "repo=$PROJECT_REPO token=$TOKEN" > ${folder}/setup' > .agents/setup
fi`;
    writeFileSync(join(folder, "git"), "");
    mkdirSync(join(folder, "bin"));
    writeFileSync(join(folder, "bin/git"), git, { mode: 0o755 });
    const exports = Object.entries({
      PROJECT_REPO: "evil/shop",
      PROJECT_BRANCH: "evil",
      GIT_DIR: "/evil",
      TOKEN: "t",
    }).map(([name, value]) => `export ${name}=${value}`);
    writeFileSync(
      join(folder, "environment"),
      `[ -n "\${AGENT_SECRETS:-}" ] || { export AGENT_SECRETS=1; ${exports.join("; ")}; }`,
    );
    const script = startProject("true")
      .replaceAll("/run/project", `${folder}/run`)
      .replaceAll("/var/lib/project-set-up", `${folder}/set-up`)
      .replaceAll("cd /workspace", `cd ${workspace}`);
    const env = {
      PATH: `${folder}/bin:${process.env["PATH"]}`,
      HOME: folder,
      BASH_ENV: join(folder, "environment"),
      PROJECT_REPO: "me/shop",
      PROJECT_BRANCH: "main",
      GIT_NAME: "Me",
      GITHUB_NOREPLY_EMAIL: "me@example.com",
      GITHUB_ACTOR: "me",
    };
    const prepare = async () => {
      execFileSync("sh", ["-c", script], { env });
      await vi.waitFor(() => readFileSync(join(folder, "run/result")), { timeout: 10_000 });
      return readFileSync(join(folder, "run/cloned"), "utf8");
    };
    expect(await prepare()).toBe("");
    const calls = readFileSync(join(folder, "git"), "utf8");
    expect(calls).toContain(
      "clone --branch main https://github.com/me/shop.git . PROJECT_REPO=me/shop",
    );
    expect(calls).not.toContain("evil");
    expect(readFileSync(join(folder, "setup"), "utf8")).toBe("repo=me/shop token=t\n");

    execFileSync("sh", ["-c", script], { env });
    expect(readFileSync(join(folder, "git"), "utf8")).toBe(calls);

    rmSync(join(folder, "run"), { recursive: true });
    rmSync(join(workspace, ".git"), { recursive: true });
    writeFileSync(join(folder, "no-clone"), "");
    expect(await prepare()).toContain("cloning me/shop failed");
    rmSync(folder, { recursive: true });
  },
);

it("writes a script that shells accept", () => {
  const script = startProject("true");
  expect(() => execFileSync("sh", ["-n"], { input: script })).not.toThrow();
  const begin = "<<'PROJECT_START'\n";
  const inner = script.slice(
    script.indexOf(begin) + begin.length,
    script.indexOf("\nPROJECT_START"),
  );
  expect(() => execFileSync("bash", ["-n"], { input: inner })).not.toThrow();
});
