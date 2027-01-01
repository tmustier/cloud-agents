import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
const BRANCH = "refs/heads/build-images";

let dir = "";
let repo = "";

function git(...args: Array<string>): string {
  const result = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, ...IDENTITY },
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
  return result.stdout.trim();
}

const branch = () => git("ls-remote", "origin", BRANCH).split(/\s/)[0] ?? "";

function commit(file: string, text: string): string {
  writeFileSync(join(repo, file), text);
  git("add", "--all");
  git("commit", "--quiet", "-m", `change ${file}`);
  return git("rev-parse", "HEAD");
}

/** What GitHub says of the builds of any commit, from now on. */
function builds(...states: Array<{ status: string; conclusion: string | null }>): void {
  const checks = states.map((state, id) => ({
    ...state,
    id,
    name: "Workers Builds: cloud-agents-images",
    details_url: `https://builds/${id}`,
  }));
  writeFileSync(join(dir, "checks.json"), JSON.stringify({ check_runs: checks }));
}

const RUNNING = { status: "in_progress", conclusion: null };
const PASSED = { status: "completed", conclusion: "success" };
const FAILED = { status: "completed", conclusion: "failure" };

const publish = () => writeFileSync(join(dir, "published"), "");

type Ran = { status: number | null; stdout: string; stderr: string };

/** Runs scripts/images.mjs as a Sailbox sandbox does: `docker version` answers there, and a build fails. */
function images(args: Array<string> = [], during: (said: string) => void = () => {}): Promise<Ran> {
  const child = spawn(process.execPath, ["scripts/images.mjs", ...args], {
    cwd: repo,
    env: {
      ...process.env,
      ...IDENTITY,
      WORKERS_CI: "",
      GH_TOKEN: "added-by-egress",
      CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      IMAGES_POLL_SECONDS: "0.05",
      IMAGES_UNSEEN_SECONDS: "1",
      NODE_OPTIONS: `--import=${join(dir, "registry.mjs")}`,
      PATH: `${join(dir, "bin")}:${process.env["PATH"]}`,
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
    during(stderr);
  });
  return new Promise((done) => {
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "build-images-"));
  repo = join(dir, "repo");
  for (const folder of ["bin", "repo/scripts", "repo/src", "repo/node_modules/.bin"]) {
    mkdirSync(join(dir, folder), { recursive: true });
  }
  const executable = (path: string, body: string) =>
    writeFileSync(join(dir, path), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  executable("bin/docker", `[ "$1" = version ]`);
  executable("bin/gh", `cat '${join(dir, "checks.json")}'`);
  executable(
    "repo/node_modules/.bin/wrangler",
    `[ "$2" = registries ] && echo '{"username":"u","password":"p"}'`,
  );
  writeFileSync(
    join(dir, "registry.mjs"),
    `import { existsSync } from "node:fs";
    globalThis.fetch = async (url) =>
      url.includes("-sandbox/") && !existsSync(${JSON.stringify(join(dir, "published"))})
        ? new Response(null, { status: 404 })
        : new Response(null, { headers: { "docker-content-digest": "sha256:feed" } });`,
  );
  for (const file of ["images.mjs", "build-images.ts", "ci-run.ts", "ci-plan.ts"]) {
    cpSync(`scripts/${file}`, join(repo, "scripts", file));
  }
  cpSync("src/parse.ts", join(repo, "src/parse.ts"));
  symlinkSync(resolve("node_modules/@earendil-works"), join(repo, "node_modules/@earendil-works"));
  git("init", "--quiet", "--initial-branch=main");
  writeFileSync(join(repo, ".gitignore"), "node_modules\n");
  for (const context of ["container", "container-jobs", "container-speech"]) {
    mkdirSync(join(repo, context));
    writeFileSync(join(repo, context, "Dockerfile"), "FROM scratch\n");
  }
  git("add", "--all");
  git("commit", "--quiet", "-m", "first");
  git("init", "--quiet", "--bare", join(dir, "origin.git"));
  git("config", `url.${join(dir, "origin.git")}.insteadOf`, "https://github.com/some/repo.git");
  git("remote", "add", "origin", "https://github.com/some/repo.git");
  git("push", "--quiet", "origin", "main", `main:${BRANCH}`);
  builds(PASSED);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

it("has Cloudflare build an image that main changed, and waits for it", async () => {
  const head = commit("container/Dockerfile", "FROM scratch\n# new\n");
  git("push", "--quiet", "origin", "main");
  builds();
  const ran = await images([], (said) => {
    if (said.includes("https://builds/0")) {
      publish();
    } else if (said.includes("asked Cloudflare")) {
      builds(RUNNING);
    }
  });
  expect(ran.status, ran.stderr).toBe(0);
  expect(branch()).toBe(head);
  expect(ran.stdout.match(/^export \w+_IMAGE='registry\S+@sha256:feed'$/gm)).toHaveLength(3);
  expect(ran.stderr).not.toContain("Building ");
});

it("waits for the build of the same files that someone else asked for", async () => {
  commit("container/Dockerfile", "FROM scratch\n# new\n");
  git("push", "--quiet", "origin", "main", `main:${BRANCH}`);
  const building = branch();
  commit("page.css", "body {}\n");
  git("push", "--quiet", "origin", "main");
  builds(RUNNING);
  const ran = await images([], (said) => {
    if (said.includes("already at it")) {
      publish();
    }
  });
  expect(ran.status, ran.stderr).toBe(0);
  expect(branch()).toBe(building);
});

it("says at once that the build of the same files failed, and builds them again when asked to", async () => {
  builds(PASSED, FAILED);
  const failed = branch();
  const ran = await images();
  expect(ran.status).toBe(1);
  expect(ran.stderr).toMatch(
    /^images: not published: cloud-agents-sandbox:\w{16}: Cloudflare's build of the same files failed: https:\/\/builds\/1$/m,
  );
  expect(branch()).toBe(failed);
  const again = await images(["--publish"], (said) => {
    if (said.includes("asked Cloudflare")) {
      publish();
    }
  });
  expect(again.status, again.stderr).toBe(0);
  git("fetch", "--quiet", "origin", BRANCH);
  expect(branch()).not.toBe(failed);
  expect(git("diff", failed, "FETCH_HEAD")).toBe("");
});

it("builds the same commit anew when its build is over and Chrome moved on since", async () => {
  const before = branch();
  const ran = await images([], (said) => {
    if (said.includes("asked Cloudflare")) {
      publish();
    }
  });
  expect(ran.status, ran.stderr).toBe(0);
  expect(branch()).not.toBe(before);
});

it("leaves a commit that isn't on main to its author, and refuses what isn't committed", async () => {
  const before = branch();
  const head = commit("container/Dockerfile", "FROM scratch\n# mine\n");
  const ran = await images();
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain("isn't on main");
  expect(ran.stderr).toContain("npm run images -- --publish");
  expect(branch()).toBe(before);
  const asked = await images(["--publish"], (said) => {
    if (said.includes("asked Cloudflare")) {
      publish();
    }
  });
  expect(asked.status, asked.stderr).toBe(0);
  expect(branch()).toBe(head);
  rmSync(join(dir, "published"));
  writeFileSync(join(repo, "container/extra"), "");
  const dirty = await images(["--publish"]);
  expect(dirty.status).toBe(1);
  expect(dirty.stderr).toContain("container/extra");
});

it("ends with the build's address when the build fails, and after a while without any", async () => {
  commit("container/Dockerfile", "FROM scratch\n# new\n");
  git("push", "--quiet", "origin", "main");
  builds();
  const unseen = await images();
  expect(unseen.status).toBe(1);
  expect(unseen.stderr).toContain("GitHub showed no build of");
  commit("container/Dockerfile", "FROM scratch\n# newer\n");
  git("push", "--quiet", "origin", "main");
  builds(RUNNING);
  const ran = await images([], (said) => {
    if (said.includes("asked Cloudflare")) {
      builds(FAILED);
    }
  });
  expect(ran.status).toBe(1);
  expect(ran.stderr).toMatch(/^images: not published: .*build failed: https:\/\/builds\/0$/m);
});
