/** Has Cloudflare build the images that this machine can't, through the Workers Builds project on `build-images`. */
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";
import { repositoryIn } from "./ci-run.ts";

const BRANCH = "build-images";
/** What the images of a commit follow from, next to the Chrome version of the day. */
const INPUTS = [
  "container",
  "container-jobs",
  "container-speech",
  "package-lock.json",
  "scripts/build-images.ts",
  "scripts/images.mjs",
  "scripts/prepare-container.mjs",
  "scripts/prepare-skills.mjs",
];
const POLL_MS = Number(process.env["IMAGES_POLL_SECONDS"] ?? 20) * 1000;
// agent-default (not a user rule): 2027-01-01 — scripts/e2e-wait.mjs takes a log that says nothing for stalled.
const PROGRESS_MS = 120_000;
// agent-default (not a user rule): 2027-01-01 — Cloudflare builds one commit at a time, in about 6 minutes, and GitHub
// may show nothing of those in line.
const UNSEEN_MS = Number(process.env["IMAGES_UNSEEN_SECONDS"] ?? 1800) * 1000;
const PUBLISH = "npm run images -- --publish";
const run = promisify(execFile);

async function git(...args: ReadonlyArray<string>): Promise<string> {
  return (await run("git", args)).stdout.trim();
}

const succeeds = (...args: ReadonlyArray<string>): Promise<boolean> =>
  git(...args).then(
    () => true,
    () => false,
  );

export const say = (line: string): void => {
  process.stderr.write(`images: ${line}\n`);
};

async function tipOfBranch(): Promise<string | undefined> {
  const [tip] = (await git("ls-remote", "origin", `refs/heads/${BRANCH}`)).split(/\s/);
  return tip === "" ? undefined : tip;
}

type Build = { state: "unseen" | "running" | "passed" | "failed"; url: string };

/** How Cloudflare's latest build of a commit stands, by its check on GitHub. */
async function buildOf(repo: string, sha: string): Promise<Build> {
  const { stdout } = await run("gh", [
    "api",
    `repos/${repo}/commits/${sha}/check-runs?per_page=100`,
  ]);
  const { check_runs: checks } = parseJsonObject(stdout);
  const latest = (Array.isArray(checks) ? checks.filter(isJsonObject) : [])
    .filter(({ name }) => /^Workers Builds: .*images$/.test(String(name)))
    .toSorted((a, b) => Number(a["id"]) - Number(b["id"]))
    .at(-1);
  if (latest === undefined) {
    return { state: "unseen", url: "" };
  }
  const url = String(latest["details_url"]);
  if (latest["status"] !== "completed") {
    return { state: "running", url };
  }
  return { state: latest["conclusion"] === "success" ? "passed" : "failed", url };
}

/** Puts HEAD on the branch in place of `tip`; undefined when someone else moved it first. */
async function push(tip: string, head: string): Promise<string | undefined> {
  // Only a push of another commit starts a build.
  const commit =
    tip === head
      ? await git("commit-tree", `${head}^{tree}`, "-p", head, "-m", "Build the images again")
      : head;
  try {
    await git(
      "push",
      "--quiet",
      `--force-with-lease=refs/heads/${BRANCH}:${tip}`,
      "origin",
      `${commit}:refs/heads/${BRANCH}`,
    );
    return commit;
  } catch (error) {
    const now = await tipOfBranch();
    if (now === tip) {
      throw error;
    }
    return now === commit ? commit : undefined;
  }
}

/** The commit whose build will have the images: one that is at it already, or else HEAD, which this asks to build. */
async function requestBuild(repo: string, isAsked: boolean): Promise<string> {
  const changed = await git("status", "--porcelain", "--", ...INPUTS);
  if (changed !== "") {
    throw new Error(
      `Cloudflare builds only what is committed, and these files that go into the images aren't:\n${changed}`,
    );
  }
  const head = await git("rev-parse", "HEAD");
  for (;;) {
    const tip = await tipOfBranch();
    if (tip === undefined) {
      throw new Error(
        `this machine can't build it, and origin has no ${BRANCH} branch for Cloudflare to build it from. Deploy once from a machine with Docker, or see "Building an image before testing" in docs/reference.md.`,
      );
    }
    await git("fetch", "--quiet", "origin", "main", tip);
    const build = (await succeeds("diff", "--quiet", tip, head, "--", ...INPUTS))
      ? await buildOf(repo, tip)
      : undefined;
    if (build?.state === "running" || (build?.state === "unseen" && !isAsked)) {
      say(`Cloudflare is already at it for ${tip.slice(0, 8)} ${build.url}`.trim());
      return tip;
    }
    if (build?.state === "failed" && !isAsked) {
      throw new Error(
        `Cloudflare's build of the same files failed: ${build.url}\nEvery release waits for it to be fixed. If the cause has passed, \`${PUBLISH}\` builds it again.`,
      );
    }
    if (!isAsked && !(await succeeds("merge-base", "--is-ancestor", head, "origin/main"))) {
      throw new Error(
        `this machine can't build it, and ${head.slice(0, 8)} isn't on main. Cloudflare builds with your owner's registry login, so look through what goes into the image as for a release. Then \`${PUBLISH}\` has it built and waits for it.`,
      );
    }
    const pushed = await push(tip, head);
    if (pushed !== undefined) {
      say(`asked Cloudflare to build ${pushed.slice(0, 8)}, which takes about 6 minutes`);
      return pushed;
    }
  }
}

/** Returns once `missing` finds no image missing any more. `isAsked` also builds what isn't on main or failed before. */
export async function buildOnCloudflare(
  missing: () => Promise<Array<string>>,
  isAsked: boolean,
): Promise<void> {
  const repo = repositoryIn(await git("config", "remote.origin.url"));
  if (repo === undefined) {
    throw new Error(
      "this machine can't build it, and origin isn't on GitHub, where Cloudflare could.",
    );
  }
  const commit = await requestBuild(repo, isAsked);
  const started = Date.now();
  let told = started;
  let seen = "";
  for (;;) {
    let build: Build = { state: "unseen", url: seen };
    try {
      build = await buildOf(repo, commit);
    } catch (error) {
      say(`GitHub didn't say how the build is: ${String(error).split("\n")[0]}`);
    }
    if (build.url !== seen) {
      seen = build.url;
      say(`Cloudflare's build: ${seen}`);
    }
    // Asked after the build, so that one that has just ended has its images there.
    const left = await missing();
    if (left.length === 0) {
      say(`published, after ${Math.round((Date.now() - started) / 6000) / 10} min`);
      return;
    }
    if (build.state === "failed") {
      throw new Error(`Cloudflare's build failed: ${build.url}`);
    }
    if (build.state === "passed") {
      throw new Error(
        `Cloudflare's build passed without ${left.join(", ")}. Chrome may have had a new version meanwhile, which goes into the image: run this again.`,
      );
    }
    if (seen === "" && Date.now() - started > UNSEEN_MS) {
      throw new Error(
        `GitHub showed no build of ${commit.slice(0, 8)} by Cloudflare in ${UNSEEN_MS / 60_000} min. Look at the Workers Builds project that watches ${BRANCH}; \`${PUBLISH}\` asks it again.`,
      );
    }
    if (Date.now() - told >= PROGRESS_MS) {
      told = Date.now();
      say(`still waiting for ${left.join(", ")}, ${Math.round((told - started) / 60_000)} min`);
    }
    await sleep(POLL_MS);
  }
}
