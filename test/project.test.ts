import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vite-plus/test";
import { childRepo, openProject, parseRepo, projectText, startProject } from "../src/project.ts";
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

it("starts a child in its parent's project unless told otherwise", () => {
  const parent = { repo: "me/shop", branch: "fix/tea" };
  expect(childRepo("", parent, "sandbox")).toBe("me/shop@fix/tea");
  expect(childRepo("me/other", parent, "sandbox")).toBe("me/other");
  expect(childRepo("none", parent, "sandbox")).toBeUndefined();
  expect(childRepo("", parent, "runner")).toBeUndefined();
  expect(childRepo("", undefined, "sandbox")).toBeUndefined();
});

it("writes a script that shells accept", () => {
  const script = startProject("true");
  expect(() => execFileSync("sh", ["-n"], { input: script })).not.toThrow();
  const inner = script.slice(script.indexOf("\n") + 1, script.indexOf("\nPROJECT_START"));
  expect(() => execFileSync("bash", ["-n"], { input: inner })).not.toThrow();
});
