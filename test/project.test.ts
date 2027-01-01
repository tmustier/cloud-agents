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
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  AWAIT_HELD,
  AWAIT_PROJECT,
  openProject,
  parseRepo,
  projectEnv,
  projectText,
  repoRefusal,
  resolveRepository,
  RELEASE,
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
  it("resolves a secret's repository without loading the user, instructions or skills", async () => {
    const github = vi.fn<AskGitHub>(async (path) =>
      path === "/repos/Me/shop"
        ? Response.json({ full_name: "me/shop", default_branch: "main" })
        : ask(path),
    );
    expect(await resolveRepository({ repo: "Me/shop" }, github)).toEqual({
      repo: "me/shop",
      branch: "main",
    });
    expect(github.mock.calls).toEqual([["/repos/Me/shop"]]);
    github.mockClear();
    await expect(resolveRepository({ repo: "Me/shop", branch: "fix/one" }, github)).rejects.toThrow(
      "has no branch",
    );
    expect(github.mock.calls).toEqual([["/repos/Me/shop"], ["/repos/Me/shop/branches/fix%2Fone"]]);
  });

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
    expect(projectText(project, "cloning me/shop failed")).not.toContain("was cloned");
    expect(projectText(project, ".agents/setup failed with code 1")).toContain(
      "failed with code 1. Read the log",
    );
  });

  it("tells a used-up limit or a fault of GitHub's from an answer about the repository", async () => {
    await expect(openProject({ repo: "me/shop" }, limited)).rejects.toMatchObject({
      name: "GitHubBusy",
    });
    await expect(openProject({ repo: "me/shop" }, failing)).rejects.toMatchObject({
      name: "GitHubBusy",
    });
    await expect(openProject({ repo: "me/shop" }, forbidden)).rejects.toThrow(
      "GitHub answered 403",
    );
  });

  it("says when there is no such repository or branch", async () => {
    await expect(openProject({ repo: "me/none" }, ask)).rejects.toThrow("can't see a repository");
    await expect(openProject({ repo: "me/shop", branch: "old" }, ask)).rejects.toThrow(
      "no branch old",
    );
  });
});

async function limited() {
  return new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
}
async function failing() {
  return new Response("", { status: 502 });
}
async function forbidden() {
  return new Response("{}", { status: 403 });
}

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
    const script = startProject(folder)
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
  const script = startProject("/run/ready");
  expect(() => execFileSync("sh", ["-n"], { input: script })).not.toThrow();
  const begin = "<<'PROJECT_START'\n";
  const inner = script.slice(
    script.indexOf(begin) + begin.length,
    script.indexOf("\nPROJECT_START"),
  );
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
        script
          .replaceAll(/\/(?=workspace|run\/|var\/(?:lib|tmp)|opt\/|cloud\/)/g, `${root}/`)
          .replace("find / -xdev", `find ${root} -xdev`)
          .replaceAll(/-path \/(?=(?:run|tmp) )/g, `-path ${root}/`),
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
  run("mkdir -p workspace run var/lib var/tmp hub/me && touch run/ready");
  run("git init -q -b main hub/me/shop.git && mkdir hub/me/shop.git/.agents");
  const commit = (setup: string) =>
    run(
      `cd hub/me/shop.git && printf '%s\n' "$SETUP" > .agents/setup && git add . && git -c user.name=a -c user.email=a@b commit -qm x && git rev-parse HEAD`,
      { SETUP: setup },
    ).trim();
  const start = (more: Record<string, string>, worth = 0) => {
    const author = { name: "me", login: "me", email: "me@example.com" };
    const project = { repo: "me/shop", branch: "main", author, skills: [] };
    run(
      `rm -rf run/project && printf %s "$FROM" > from; mv from run/project-from; [ -n "$FROM" ] || rm run/project-from; rm -f run/project-returned; [ -z "$RETURNED" ] || touch run/project-returned`,
      { FROM: more["FROM"] ?? "", RETURNED: more["RETURNED"] ?? "" },
    );
    run(startProject("/run/ready", worth), {
      ...projectEnv(project),
      PATH: `${root}/bin:${process.env["PATH"]}`,
      PROJECT_HOLD: more["PROJECT_HOLD"] ?? "0",
    });
  };
  const has = (path: string) => existsSync(join(root, path));
  return { root, run, commit, start, has };
}

const isLinux = process.platform === "linux";

describe.runIf(isLinux)("setting up a machine", () => {
  it("waits for its image once prepared from scratch, and says what setup left elsewhere", () => {
    const { root, run, commit, start, has } = machine();
    const first = commit("echo one >> installed; touch ~/tool");
    start({ PROJECT_HOLD: "60" });
    expect(run(AWAIT_HELD)).toBe(`${first}\n${root}/tool\n`);
    expect(has("run/project/result")).toBe(false);
    expect(run(startProject("/run/ready"))).toBe("");
    expect(run(RELEASE)).toBe("held\n");
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(run(RELEASE)).toBe("");
  });

  it("waits for an image of a repository without a setup, but not when that took no time", () => {
    const { run, commit, start, has } = machine();
    commit("true");
    run(
      "cd hub/me/shop.git && git rm -q .agents/setup && git -c user.name=a -c user.email=a@b commit -qm x",
    );
    const head = run("git -C hub/me/shop.git rev-parse HEAD");
    start({ PROJECT_HOLD: "60" }, 30);
    expect(run(AWAIT_HELD)).toBe("");
    expect(run(AWAIT_PROJECT)).toBe("");
    run("rm -rf workspace && mkdir workspace");
    start({ PROJECT_HOLD: "60" });
    expect(run(AWAIT_HELD)).toBe(head);
    run(RELEASE);
    expect(run(AWAIT_PROJECT)).toBe("");
    start({ FROM: "an image", PROJECT_HOLD: "60" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(has("run/project/expired")).toBe(false);
  });

  it("sets up a workspace that came back only when the image's packages are not the ones it needs", () => {
    const { run, commit, start } = machine();
    run(
      `cd hub/me/shop.git && printf '%s\\n' lock node_modules > .agents/setup-inputs && touch lock`,
    );
    commit("echo install >> installs; mkdir -p node_modules");
    start({});
    run(AWAIT_PROJECT);
    const installs = () => {
      start({ RETURNED: "1" });
      expect(run(AWAIT_PROJECT)).toBe("");
      return run("cat workspace/installs").split("\n").length - 1;
    };
    run("echo work > workspace/work; mkdir -p var/lib/workspace/image/node_modules");
    expect(installs()).toBe(1);
    run("echo changed > workspace/lock");
    expect(installs()).toBe(2);
    run("git -C workspace checkout -q lock");
    expect(installs()).toBe(2);
    run("rm -r workspace/node_modules");
    expect(installs()).toBe(3);
    run("rm var/lib/project-set-up");
    expect(installs()).toBe(4);
  });

  it("goes on by itself when nobody takes one, and never waits after a failed setup", () => {
    const { run, commit, start } = machine();
    commit("exit 3");
    start({ PROJECT_HOLD: "60" });
    expect(run(AWAIT_PROJECT)).toBe(".agents/setup failed with code 3");
    expect(run(AWAIT_HELD)).toBe("");
    expect(run(startProject("/run/ready"))).toBe("reused\n");
    expect(run(AWAIT_PROJECT)).toBe(".agents/setup failed with code 3");
    commit("true");
    start({ FROM: "a snapshot", PROJECT_HOLD: "1" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(run(RELEASE)).toBe("");
  });

  it("brings a snapshot up to date, setting it up again only for a new commit", () => {
    const { root, run, commit, start } = machine();
    const installed = () => readFileSync(join(root, "workspace/installed"), "utf8");
    commit("echo one >> installed");
    start({});
    run(AWAIT_PROJECT);
    start({ FROM: "a snapshot" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(installed()).toBe("one\n");
    expect(run(AWAIT_HELD)).toBe("");

    writeFileSync(join(root, "workspace/.agents/setup"), "changed by the setup itself");
    const second = commit("echo two >> installed");
    start({ FROM: "a snapshot", PROJECT_HOLD: "60" });
    expect(run(AWAIT_HELD).trim()).toBe(second);
    run(RELEASE);
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(installed()).toBe("one\ntwo\n");
    expect(run("git -C workspace status --porcelain --branch")).toBe(
      "## main...origin/main\n?? installed\n",
    );
  });

  it("reuses only the declared inputs of a clean shared setup, without holding it again", () => {
    const { run, commit, start } = machine();
    const setup = "echo install >> installs";
    run(`cd hub/me/shop.git
      printf '%s\\n' 'client lock' 'deps' '.npmrc' > .agents/setup-inputs
      echo 'echo resume >> resumes' > .agents/resume
      touch 'client lock'`);
    commit(setup);
    start({});
    expect(run(AWAIT_PROJECT)).toBe("");
    run("touch hub/me/shop.git/source");
    commit(setup);
    start({ FROM: "a snapshot", PROJECT_HOLD: "1" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(run("cat workspace/installs workspace/resumes")).toBe("install\nresume\nresume\n");
    expect(run("test -e workspace/source && test ! -e run/project/expired")).toBe("");
    for (const change of [
      "echo lock >> 'client lock'",
      "mkdir deps && touch deps/lock",
      "touch .npmrc",
      "echo source >> .agents/setup-inputs",
    ]) {
      run(`cd hub/me/shop.git && ${change}`);
      commit(setup);
      start({ FROM: "a snapshot" });
      expect(run(AWAIT_PROJECT)).toBe("");
    }
    commit("echo changed >> installs");
    start({ FROM: "a snapshot" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(run("cat workspace/installs")).toBe("install\n".repeat(5) + "changed\n");
  });

  it("runs arbitrary setup on source changes without a declared input list", () => {
    const { run, commit, start } = machine();
    const setup = "echo install >> installed";
    commit(setup);
    start({});
    expect(run(AWAIT_PROJECT)).toBe("");
    run("touch hub/me/shop.git/source");
    commit(setup);
    start({ FROM: "a snapshot" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(run("cat workspace/installed")).toBe("install\ninstall\n");
  });

  it("leaves what a setup changed in the code, until there is a new commit", () => {
    const { root, run, commit, start } = machine();
    const setup = () => readFileSync(join(root, "workspace/.agents/setup"), "utf8");
    commit("echo '# configured' >> .agents/setup");
    start({});
    run(AWAIT_PROJECT);
    expect(setup()).toContain("# configured");
    start({ FROM: "a snapshot" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(setup()).toContain("\n# configured\n");
    commit("true");
    start({ FROM: "a snapshot" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(setup()).toBe("true\n");
  });

  it("starts over when a snapshot can't be brought up to date", () => {
    const { root, run, commit, start } = machine();
    commit("echo one >> installed");
    start({});
    run(AWAIT_PROJECT);
    run("rm -rf workspace/.git/objects");
    start({ FROM: "a snapshot" });
    expect(run(AWAIT_PROJECT)).toBe("");
    expect(readFileSync(join(root, "workspace/installed"), "utf8")).toBe("one\n");
  });

  it("explains GitHub throttling and avoids a second request for a throttled snapshot", () => {
    const { root, run, commit, start } = machine();
    commit("true");
    run("mkdir bin");
    const throttle = () =>
      writeFileSync(
        join(root, "bin/git"),
        `#!/bin/bash
case "$1" in
  clone|fetch) echo "$1" >> "$HOME/requests"; echo 'fatal: The requested URL returned error: 429' >&2; exit 128;;
  *) exec ${run("command -v git").trim()} "$@";;
esac`,
        { mode: 0o755 },
      );
    throttle();
    start({});
    expect(run(AWAIT_PROJECT)).toContain("cloning me/shop failed");
    expect(run("cat run/project/cloned")).toContain("HTTP 429");
    run("rm bin/git");
    start({});
    expect(run(AWAIT_PROJECT)).toBe("");
    throttle();
    start({ FROM: "a snapshot" });
    expect(run(AWAIT_PROJECT)).toContain("out of date. GitHub rate-limited Git");
    expect(run("cat run/project/cloned")).toBe("");
    expect(run("cat requests")).toBe("clone\nfetch\n");
  });

  it("keeps a snapshot's code when GitHub can't be reached, and says so", () => {
    const { run, commit, start, has } = machine();
    commit("echo one >> installed");
    start({});
    run(AWAIT_PROJECT);
    run("mv hub away");
    start({ FROM: "a snapshot", PROJECT_HOLD: "60" });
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
