import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import {
  AWAIT_HELD,
  AWAIT_PROJECT,
  openProject,
  parseRepo,
  projectEnv,
  projectText,
  RELEASE,
  SETTLE_IN,
  startProject,
} from "../src/project.ts";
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

it("writes a script that shells accept", () => {
  const script = startProject("/run/ready");
  expect(() => execFileSync("sh", ["-n"], { input: script })).not.toThrow();
  const inner = script.slice(script.indexOf("\n") + 1, script.indexOf("\nPROJECT_START"));
  expect(() => execFileSync("bash", ["-n"], { input: inner })).not.toThrow();
});

/** A machine whose folders are under a temporary one, and `me/shop` on GitHub. */
function machine() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "project-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const run = (script: string, env: Record<string, string> = {}) =>
    execFileSync(
      "bash",
      [
        "-c",
        script.replaceAll(/\/(?=workspace|run\/|var\/(?:lib|tmp)|opt\/|cloud\/)/g, `${root}/`),
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          PATH: process.env["PATH"] ?? "",
          HOME: root,
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: `url.file://${root}/hub/.insteadOf`,
          GIT_CONFIG_VALUE_0: "https://github.com/",
          ...env,
        },
      },
    );
  run("mkdir -p workspace run var/lib var/tmp opt/kb hub/me && touch run/ready opt/kb/.ready");
  run("git init -q -b main hub/me/shop.git && mkdir hub/me/shop.git/.agents");
  const commit = (setup: string) =>
    run(
      `cd hub/me/shop.git && printf '%s\n' "$SETUP" > .agents/setup && git add . && git -c user.name=a -c user.email=a@b commit -qm x && git rev-parse HEAD`,
      { SETUP: setup },
    ).trim();
  const start = (more: Record<string, string>) => {
    const author = { name: "me", login: "me", email: "me@example.com" };
    const project = { repo: "me/shop", branch: "main", author, skills: [] };
    run(startProject("/run/ready"), {
      ...projectEnv(project),
      PROJECT_SNAPSHOT: "",
      PROJECT_HOLD: "",
      ...more,
    });
  };
  const has = (path: string) => existsSync(join(root, path));
  return { root, run, commit, start, has };
}

const isLinux = process.platform === "linux";

describe.runIf(isLinux)("setting up a machine", () => {
  it("waits for its snapshot after a setup, without the mark that it is ready", () => {
    const { run, commit, start, has } = machine();
    const first = commit("echo one >> installed");
    start({ PROJECT_HOLD: "60" });
    expect(run(AWAIT_HELD).trim()).toBe(first);
    expect([has("run/ready"), has("run/project/result")]).toEqual([false, false]);
    expect(run(RELEASE)).toBe("held\n");
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(has("run/ready")).toBe(true);
    expect(run(RELEASE)).toBe("");
  });

  it("goes on by itself when nobody takes one, and never waits after a failed setup", () => {
    const { run, commit, start } = machine();
    commit("exit 3");
    start({ PROJECT_HOLD: "60" });
    expect(run(AWAIT_PROJECT)).toBe(".agents/setup failed with code 3");
    expect(run(AWAIT_HELD)).toBe("");
    commit("true");
    start({ PROJECT_SNAPSHOT: "a snapshot", PROJECT_HOLD: "1" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(run(RELEASE)).toBe("");
  });

  it("brings a snapshot up to date, setting it up again only for a new commit", () => {
    const { root, run, commit, start } = machine();
    const installed = () => readFileSync(join(root, "workspace/installed"), "utf8");
    commit("echo one >> installed");
    start({});
    run(AWAIT_PROJECT);
    start({ PROJECT_SNAPSHOT: "a snapshot" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(installed()).toBe("one\n");
    expect(run(AWAIT_HELD)).toBe("");

    writeFileSync(join(root, "workspace/.agents/setup"), "changed by the setup itself");
    const second = commit("echo two >> installed");
    start({ PROJECT_SNAPSHOT: "a snapshot", PROJECT_HOLD: "60" });
    expect(run(AWAIT_HELD).trim()).toBe(second);
    run(RELEASE);
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(installed()).toBe("one\ntwo\n");
    expect(run("git -C workspace status --porcelain --branch")).toBe(
      "## main...origin/main\n?? installed\n",
    );
  });

  it("starts over when a snapshot can't be brought up to date", () => {
    const { root, run, commit, start } = machine();
    commit("echo one >> installed");
    start({});
    run(AWAIT_PROJECT);
    run("rm -rf workspace/.git/objects");
    start({ PROJECT_SNAPSHOT: "a snapshot" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(readFileSync(join(root, "workspace/installed"), "utf8")).toBe("one\n");
  });

  it("keeps a snapshot's code when GitHub can't be reached, and says so", () => {
    const { run, commit, start, has } = machine();
    commit("echo one >> installed");
    start({});
    run(AWAIT_PROJECT);
    run("mv hub away");
    start({ PROJECT_SNAPSHOT: "a snapshot", PROJECT_HOLD: "60" });
    expect(run(AWAIT_PROJECT)).toContain("could not be updated");
    expect([has("workspace/.agents/setup"), has("workspace/installed")]).toEqual([true, true]);
    expect(run(AWAIT_HELD)).toBe("");
  });

  it("leaves an agent's own restored machine as it is", () => {
    const { run, commit, start, has } = machine();
    commit("echo one >> installed");
    start({});
    run(AWAIT_PROJECT);
    commit("touch again");
    run("rm workspace/installed");
    start({});
    run(AWAIT_PROJECT);
    expect([has("workspace/installed"), has("workspace/again")]).toEqual([false, false]);
  });
});

describe.runIf(isLinux)("moving a snapshot's workspace to an agent's folder", () => {
  it("leads there from wherever it was", () => {
    const { root, run, has } = machine();
    const at = (folder: string) => {
      run(SETTLE_IN, { FOLDER: join(root, folder) });
      for (const path of ["workspace/note", `${folder}/note`]) {
        expect(realpathSync(join(root, path))).toBe(join(root, folder, "note"));
      }
    };
    mkdirSync(join(root, "cloud"));
    writeFileSync(join(root, "workspace/note"), "");
    at("workspace");
    expect(has("opt/kb/.ready")).toBe(false);
    at("cloud/agents/one");
    at("cloud/agents/two");
    expect(realpathSync(join(root, "cloud/agents/one/note"))).toBe(
      join(root, "cloud/agents/two/note"),
    );
    at("workspace");
  });
});
