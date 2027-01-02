// Releases the work in this checkout: npm run release [-- --full | --status]
// It lands HEAD on main, takes the release turn, tests main's tip as AGENTS.md asks for the changes since the last
// release, and moves `release` to that exact commit if nobody moved it meanwhile. Each suite that passes is kept as a
// receipt, a git note on the commit, so whoever releases that commit next needn't run it again.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";
import { scriptOf, suiteOf } from "./ci-plan.ts";
import type { Suite } from "./ci-plan.ts";
import {
  fetchEvidence,
  isPublic,
  readIfThere,
  repositoryIn,
  runsOf,
  startRun,
  stateOf,
  verdictOn,
} from "./ci-run.ts";
import type { RunState } from "./ci-run.ts";
import { casesIn, ownedIssues } from "./failing.ts";
import { savedFailures, shown } from "./failures.ts";
import { covers, isLive, retryArgs, suitesFor } from "./release-plan.ts";

const REMOTE = process.env["RELEASE_REMOTE"] ?? "origin";
const TURN = "refs/heads/release-turn";
/** Where those waiting for the turn line up, one branch each, in the order they came. */
const QUEUE = "refs/heads/release-queue/";
const NOTES = "refs/notes/releases";
// agent-default (not a user rule): 2026-12-31 — a turn not renewed for 10 minutes is taken to have lost its holder;
// it is renewed every minute, and a git push can take a few seconds when many agents push at once.
const TURN_MS = Number(process.env["RELEASE_TURN_SECONDS"] ?? 600) * 1000;
const RENEW_MS = Number(process.env["RELEASE_RENEW_SECONDS"] ?? 60) * 1000;
const POLL_MS = Number(process.env["RELEASE_POLL_SECONDS"] ?? 15) * 1000;
// agent-default (not a user rule): 2026-12-31 — a quiet line every two minutes keeps scripts/e2e-wait.mjs from
// taking a long suite for a stalled one.
const PROGRESS_MS = 120_000;
// agent-default (not a user rule): 2027-01-01 — Workers Builds shows its check on GitHub within seconds of a push.
const BUILD_MS = Number(process.env["RELEASE_BUILD_SECONDS"] ?? 180) * 1000;
const RUN = process.env["RELEASE_RUN"] ?? "npm run";
const SETUP = process.env["RELEASE_SETUP"] ?? ".agents/setup";
const root = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
const worktree = resolve(root, process.env["RELEASE_WORKTREE"] ?? ".wrangler/release");
const AGENT = /^[\da-f]{8}-[\da-f-]{27}$/;
// Every E2B machine has the same hostname, and every agent there works in /workspace.
const holder =
  process.env["RELEASE_HOLDER"] ??
  [process.env["CLOUD_AGENTS_AGENT_ID"], basename(root)].find((id) => AGENT.test(id ?? "")) ??
  `${hostname()}:${basename(root)}`;
const runId = `${hostname()}/${process.pid}`;
/** This checkout's own name in the turn and the queue: two sandboxes can have the same host name and folder. */
const key = checkoutKey();

type Turn = {
  sha: string;
  holder: string;
  key: string;
  process: string;
  since: number;
  renewed: number;
};

function checkoutKey(): string {
  const dir = spawnSync("git", ["rev-parse", "--git-common-dir"], { cwd: root, encoding: "utf8" });
  const file = resolve(root, dir.stdout.trim(), "release-key");
  if (!existsSync(file)) {
    writeFileSync(file, randomUUID().slice(0, 8));
  }
  return readFileSync(file, "utf8").trim();
}

type Ran = { status: number; stdout: string; stderr: string };

function run(command: string, args: Array<string>, cwd = root): Ran {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** Like `run` for what takes minutes: the turn goes on being renewed meanwhile. */
function runAside(command: string, args: Array<string>, cwd: string): Promise<Ran> {
  return new Promise((done) => {
    const proc = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    proc.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    proc.on("error", (error) => done({ status: 1, stdout, stderr: stderr + error.message }));
    proc.on("close", (code) => done({ status: code ?? 1, stdout, stderr }));
  });
}

function git(...args: Array<string>): string {
  const result = run("git", args);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

function tryGit(...args: Array<string>): boolean {
  return run("git", args).status === 0;
}

// `npm run release -- --status | head` closes the pipe while there is more to say.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") {
    throw error;
  }
});

function say(line: string): void {
  process.stdout.write(`release: ${line}\n`);
}

function isAncestor(older: string, newer: string): boolean {
  return tryGit("merge-base", "--is-ancestor", older, newer);
}

function remoteSha(ref: string): string | undefined {
  return /^([\da-f]{40})\s/.exec(git("ls-remote", REMOTE, ref))?.[1];
}

/**
 * Does `what` again while it throws, as GitHub or the way to it can be away for a moment. After as long as a turn or
 * a place in line lasts without being renewed, both are lost, and the error ends the run.
 */
async function reach<Result>(what: () => Result | Promise<Result>, during: string) {
  let failing: number | undefined;
  for (;;) {
    try {
      return await what();
    } catch (error) {
      if (failing === undefined) {
        failing = Date.now();
        const reason = error instanceof Error ? error.message : String(error);
        say(`${during}: trying again after ${reason.replaceAll(/\s*\n\s*/g, " ")}`);
      }
      if (Date.now() - failing >= TURN_MS) {
        throw error;
      }
    }
    await sleep(POLL_MS);
  }
}

type Tips = { main: string; release: string };

function fetch(): Tips {
  git("fetch", "--quiet", REMOTE, "main", "release");
  return {
    main: git("rev-parse", `${REMOTE}/main`).trim(),
    release: git("rev-parse", `${REMOTE}/release`).trim(),
  };
}

function short(sha: string): string {
  return sha.slice(0, 8);
}

function when(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
}

function parseTurn(sha: string): Turn {
  const text = git("log", "-1", "--format=%B", sha);
  const field = (name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(text)?.[1] ?? "";
  return {
    sha,
    holder: field("holder"),
    key: field("key"),
    process: field("process"),
    since: Date.parse(field("since")) || 0,
    renewed: Date.parse(field("renewed")) || 0,
  };
}

function hasCommit(sha: string): boolean {
  return tryGit("cat-file", "-e", `${sha}^{commit}`);
}

/**
 * What `list` names on the remote, once `fetchThem` has brought every commit of it here. The turn and the places in
 * line are new commits at each renewal, so one can be replaced or deleted between listing and fetching: then it
 * lists again, and it gives up only when the fetch failed for what is still there.
 */
function listed<Entry extends { sha: string }>(
  list: () => Array<Entry>,
  fetchThem: Array<string>,
): Array<Entry> {
  let before = "";
  for (;;) {
    const entries = list();
    if (entries.every(({ sha }) => hasCommit(sha))) {
      return entries;
    }
    const fetched = run("git", ["fetch", "--quiet", REMOTE, ...fetchThem]);
    if (entries.every(({ sha }) => hasCommit(sha))) {
      return entries;
    }
    const now = entries.map(({ sha }) => sha).join(" ");
    if (now === before) {
      throw new Error(`git fetch ${fetchThem.join(" ")}: ${fetched.stderr.trim()}`);
    }
    before = now;
  }
}

function readTurn(): Turn | undefined {
  const [turn] = listed(() => {
    const sha = remoteSha(TURN);
    return sha === undefined ? [] : [{ sha }];
  }, [`+${TURN}:refs/release/turn`]);
  return turn && parseTurn(turn.sha);
}

/** Whether this very run wrote the turn `sha`, as when its push arrived and the answer didn't. */
function isOurs(sha: string): boolean {
  const turn = hasCommit(sha) ? parseTurn(sha) : undefined;
  return turn?.key === key && turn.process === runId;
}

/** Those in line for the turn, first come first. */
function readQueue(): Array<Turn & { ref: string }> {
  return listed(
    () =>
      git("ls-remote", REMOTE, `${QUEUE}*`)
        .trim()
        .split("\n")
        .flatMap((line) => {
          const [sha, ref] = line.split("\t");
          return sha && ref ? [{ sha, ref }] : [];
        }),
    [`+${QUEUE}*:refs/release/queue/*`],
  )
    .map(({ sha, ref }) => ({ ...parseTurn(sha), ref }))
    .toSorted((a, b) => a.since - b.since || a.key.localeCompare(b.key));
}

function isLapsed(turn: Turn): boolean {
  return Date.now() - turn.renewed > TURN_MS;
}

function emptyTree(): string {
  return run("git", ["mktree"]).stdout.trim();
}

/** Sets `ref` to a note of ours if it is still `expected` (undefined: if it doesn't exist). */
function writeTurn(expected: string | undefined, since: number, ref = TURN): string | undefined {
  const message = [
    `release ${ref === TURN ? "turn held" : "turn awaited"} by ${holder}`,
    "",
    `holder: ${holder}`,
    `key: ${key}`,
    `process: ${runId}`,
    `since: ${new Date(since).toISOString()}`,
    `renewed: ${new Date().toISOString()}`,
  ].join("\n");
  const commit = git("commit-tree", emptyTree(), "-m", message).trim();
  const pushed = run("git", [
    "push",
    "--quiet",
    `--force-with-lease=${ref}:${expected ?? ""}`,
    REMOTE,
    `${commit}:${ref}`,
  ]);
  // A push can arrive although its answer doesn't.
  return pushed.status === 0 || remoteSha(ref) === commit ? commit : undefined;
}

function deleteRef(ref: string, expected: string): boolean {
  return tryGit("push", "--quiet", `--force-with-lease=${ref}:${expected}`, REMOTE, `:${ref}`);
}

function freeTurn(mine: string): void {
  if (!tryGit("push", "--quiet", `--force-with-lease=${TURN}:${mine}`, REMOTE, `:${TURN}`)) {
    say("could not give the turn back; it ends by itself once it isn't renewed");
  }
}

function fetchNotes(): string | undefined {
  const sha = remoteSha(NOTES);
  if (sha !== undefined) {
    git("fetch", "--quiet", REMOTE, `+${NOTES}:${NOTES}`);
  } else if (tryGit("rev-parse", "--verify", "--quiet", NOTES)) {
    git("update-ref", "-d", NOTES);
  }
  return sha;
}

/** The suites that passed on this commit, from its receipts. */
type Receipts = { passed: Set<string>; lines: Array<string> };

function receipts(commit: string): Receipts {
  fetchNotes();
  const note = run("git", ["notes", "--ref=releases", "show", commit]);
  const lines = note.status === 0 ? note.stdout.trim().split("\n").filter(Boolean) : [];
  const passed = new Set(
    lines.flatMap((line) => /^\S+ (\S+) passed on [\da-f]{40}/.exec(line)?.[1] ?? []),
  );
  return { passed, lines };
}

function addReceipt(commit: string, line: string): void {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = fetchNotes();
    git("notes", "--ref=releases", "append", "-m", line, commit);
    if (
      tryGit(
        "push",
        "--quiet",
        `--force-with-lease=${NOTES}:${before ?? ""}`,
        REMOTE,
        `${NOTES}:${NOTES}`,
      )
    ) {
      return;
    }
  }
  say(`could not keep the receipt "${line}"`);
}

function keepReceipt(commit: string, line: string): Promise<void> {
  return reach(() => addReceipt(commit, line), "keeping a receipt");
}

/** Moves release from `before` to `commit`; false when someone else moved it. */
function moveRelease(before: string, commit: string): boolean {
  const pushed = run("git", [
    "push",
    "--quiet",
    `--force-with-lease=refs/heads/release:${before}`,
    REMOTE,
    `${commit}:refs/heads/release`,
  ]);
  if (pushed.status === 0) {
    return true;
  }
  const now = remoteSha("refs/heads/release");
  if (now === before) {
    throw new Error(`git push to release: ${pushed.stderr.trim()}`);
  }
  return now === commit;
}

function repositoryHere(): string | undefined {
  return repositoryIn(run("git", ["config", `remote.${REMOTE}.url`]).stdout);
}

/** How many checks of Workers Builds `commit` has; undefined where GitHub can't say, as for another kind of remote. */
function buildChecks(commit: string): number | undefined {
  const repository = repositoryHere();
  if (repository === undefined) {
    return undefined;
  }
  const asked = run("gh", [
    "api",
    `repos/${repository}/commits/${commit}/check-runs?per_page=100`,
    "--jq",
    '[.check_runs[] | select(.name | startswith("Workers Builds"))] | length',
  ]);
  return asked.status === 0 ? Number(asked.stdout) : undefined;
}

/** Whether Cloudflare starts to build `commit`, now that release is there; also true where that can't be seen. */
async function startsBuild(commit: string, before: number | undefined): Promise<boolean> {
  if (before === undefined) {
    return true;
  }
  const until = Date.now() + BUILD_MS;
  for (;;) {
    const checks = buildChecks(commit);
    if (checks !== undefined && checks > before) {
      return true;
    }
    if (Date.now() >= until) {
      return checks === undefined;
    }
    await sleep(Math.min(POLL_MS, BUILD_MS));
  }
}

/** Puts HEAD on main, returning the commit that has to be released. */
async function land(): Promise<string> {
  if (run("git", ["status", "--porcelain", "--untracked-files=no"]).stdout.trim() !== "") {
    throw new Error("This checkout has changes that aren't committed. Commit them, or stash them.");
  }
  // agent-default (not a user rule): 2026-12-31 — main takes a push within a few tries even with a dozen agents.
  for (let attempt = 0; attempt < 8; attempt++) {
    const { main } = fetch();
    if (isAncestor("HEAD", main)) {
      return git("rev-parse", "HEAD").trim();
    }
    if (!isAncestor(main, "HEAD") && !tryGit("rebase", "--quiet", main)) {
      tryGit("rebase", "--abort");
      throw new Error(
        `HEAD doesn't rebase onto ${REMOTE}/main without conflicts. Merge ${REMOTE}/main, test, and run this again.`,
      );
    }
    if (tryGit("push", "--quiet", REMOTE, "HEAD:refs/heads/main")) {
      const head = git("rev-parse", "HEAD").trim();
      say(`put ${short(head)} on main`);
      return head;
    }
    await sleep(1000 + Math.random() * 2000);
  }
  throw new Error(`Could not push to ${REMOTE}/main.`);
}

/** Our place in line while we wait, so that a stop takes it out. */
let place: string | undefined;
const mine = `${QUEUE}${key}`;

function leaveQueue(): void {
  if (place !== undefined && deleteRef(mine, place)) {
    place = undefined;
  }
}

function keptSince(sha: string): number | undefined {
  const entry = readQueue().find((one) => one.sha === sha);
  return entry !== undefined && !isLapsed(entry) ? entry.since : undefined;
}

function leave(): void {
  leaveQueue();
  process.exit(130);
}

/** Waits for the turn, in line with the others; undefined when our work was released meanwhile. */
async function takeTurn(work: string): Promise<{ sha: string; since: number } | undefined> {
  let told = "";
  // A run of ours that ended without leaving the line keeps its place for this one.
  const since = await reach(() => {
    const kept = remoteSha(mine);
    return (kept !== undefined && keptSince(kept)) || Date.now();
  }, "waiting");
  let renewed = 0;
  const look = (): { sha: string; since: number } | "released" | "waiting" | "raced" => {
    if (isAncestor(work, fetch().release)) {
      return "released";
    }
    if (Date.now() - renewed >= RENEW_MS || place === undefined) {
      const queued = writeTurn(remoteSha(mine), since, mine);
      if (queued !== undefined) {
        place = queued;
        renewed = Date.now();
      }
    }
    const queue = readQueue();
    for (const other of queue.filter((one) => one.key !== key && isLapsed(one))) {
      deleteRef(other.ref, other.sha);
    }
    const first = queue.find((one) => !isLapsed(one) || one.key === key);
    const turn = readTurn();
    const isFree = turn === undefined || isLapsed(turn) || turn.key === key;
    if (isFree && (first === undefined || first.key === key)) {
      const sha = writeTurn(turn?.sha, since);
      if (sha !== undefined) {
        if (turn !== undefined) {
          say(
            `took over the turn from ${turn.holder}, ${isLapsed(turn) ? `not renewed since ${when(turn.renewed)}` : "an earlier run of ours"}`,
          );
        }
        return { sha, since: Date.now() };
      }
      return "raced";
    }
    const ahead = queue.filter((one) => one.key !== key && !isLapsed(one) && one.since <= since);
    const news =
      turn === undefined || isLapsed(turn)
        ? `waiting: ${ahead[0]?.holder ?? "someone"} is first in line`
        : `waiting: the turn is held by ${turn.holder} since ${when(turn.since)}; ${ahead.length} ahead of us in line`;
    if (news !== told) {
      say(news);
      told = news;
    }
    return "waiting";
  };
  for (;;) {
    const seen = await reach(look, "waiting");
    if (seen === "waiting") {
      await sleep(POLL_MS);
    } else if (seen !== "raced") {
      leaveQueue();
      return seen === "released" ? undefined : seen;
    }
  }
}

type Kept = {
  /** Renews the turn now, and says whether it is still ours. */
  renew: () => boolean;
  giveBack: () => Promise<void>;
};

/** Renews the turn until stopped; calls `lost` if someone else took it. */
function keepTurn(first: string, since: number, lost: () => void): Kept {
  let current = first;
  let stopped = false;
  let renewed = Date.now();
  const lose = () => {
    if (!stopped) {
      stopped = true;
      lost();
    }
  };
  const renew = (): boolean => {
    if (stopped) {
      return false;
    }
    try {
      const next = writeTurn(current, since);
      if (next !== undefined) {
        current = next;
        renewed = Date.now();
        return true;
      }
      const there = remoteSha(TURN);
      if (there !== undefined && there !== current && isOurs(there)) {
        current = there;
      } else if (there !== current) {
        lose();
      }
    } catch (error) {
      say(`could not renew the turn: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (Date.now() - renewed > TURN_MS) {
      lose();
    }
    return false;
  };
  const done = (async () => {
    while (!stopped) {
      await sleep(Math.min(RENEW_MS, 1000));
      if (!stopped && Date.now() - renewed >= RENEW_MS) {
        renew();
      }
    }
  })();
  let given: Promise<void> | undefined;
  return {
    renew,
    giveBack: () => {
      given ??= (async () => {
        const held = !stopped;
        stopped = true;
        await done;
        if (held) {
          freeTurn(current);
        }
      })();
      return given;
    },
  };
}

const DEPENDENCY_PROJECTS = [".", "clients/pi-roam"];

type LockPackage = { version?: string; integrity?: string; optional: boolean };

function lockPackages(file: string): Map<string, LockPackage> | undefined {
  const parsed = parseJsonObject(readFileSync(file, "utf8"));
  const packages = parsed["packages"];
  if (!isJsonObject(packages)) {
    return undefined;
  }
  const result = new Map<string, LockPackage>();
  for (const [name, entry] of Object.entries(packages)) {
    if (!isJsonObject(entry)) {
      continue;
    }
    result.set(name, {
      version: typeof entry["version"] === "string" ? entry["version"] : undefined,
      integrity: typeof entry["integrity"] === "string" ? entry["integrity"] : undefined,
      optional: entry["optional"] === true,
    });
  }
  return result;
}

function installedMatchesLock(lockFile: string, installedFile: string): boolean {
  try {
    const locked = lockPackages(lockFile);
    const installed = lockPackages(installedFile);
    if (locked === undefined || installed === undefined) {
      return false;
    }
    for (const [name, entry] of locked) {
      if (name === "" || entry.optional) {
        continue;
      }
      const found = installed.get(name);
      if (
        found === undefined ||
        found.version !== entry.version ||
        found.integrity !== entry.integrity
      ) {
        return false;
      }
    }
    for (const [name, found] of installed) {
      const entry = locked.get(name);
      if (
        entry === undefined ||
        found.version !== entry.version ||
        found.integrity !== entry.integrity
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

async function copyTree(from: string, to: string): Promise<boolean> {
  rmSync(to, { recursive: true, force: true });
  const args =
    process.platform === "darwin" ? ["-cR", from, to] : ["-a", "--reflink=auto", from, to];
  const copied = await runAside("cp", args, worktree);
  if (copied.status === 0) {
    return true;
  }
  if (process.platform === "darwin") {
    rmSync(to, { recursive: true, force: true });
    const fallback = await runAside("cp", ["-a", from, to], worktree);
    if (fallback.status === 0) {
      return true;
    }
  }
  rmSync(to, { recursive: true, force: true });
  return false;
}

async function reuseDependencies(): Promise<boolean> {
  if (process.env["RELEASE_SETUP"] !== undefined) {
    return false;
  }
  const projects = DEPENDENCY_PROJECTS.filter((project) =>
    existsSync(join(worktree, project, "package-lock.json")),
  );
  if (projects.length === 0) {
    return false;
  }
  for (const project of projects) {
    const worktreeLock = join(worktree, project, "package-lock.json");
    const rootLock = join(root, project, "package-lock.json");
    const rootInstalled = join(root, project, "node_modules", ".package-lock.json");
    if (
      !existsSync(rootLock) ||
      !existsSync(rootInstalled) ||
      !readFileSync(worktreeLock).equals(readFileSync(rootLock)) ||
      !installedMatchesLock(worktreeLock, rootInstalled)
    ) {
      return false;
    }
  }
  say("reusing matching node_modules in the release checkout");
  for (const project of projects) {
    const ok = await copyTree(
      join(root, project, "node_modules"),
      join(worktree, project, "node_modules"),
    );
    if (!ok) {
      return false;
    }
  }
  return true;
}

async function prepareWorktree(commit: string): Promise<void> {
  if (!existsSync(join(worktree, ".git"))) {
    tryGit("worktree", "prune");
    git("worktree", "add", "--quiet", "--detach", worktree, commit);
  } else {
    run("git", ["checkout", "--quiet", "--force", "--detach", commit], worktree);
    run("git", ["clean", "--quiet", "-fd"], worktree);
  }
  const locks = ["package-lock.json", "clients/pi-roam/package-lock.json"].flatMap((file) => {
    const path = join(worktree, file);
    return existsSync(path) ? [readFileSync(path)] : [];
  });
  const stamp = createHash("sha256").update(Buffer.concat(locks)).digest("hex");
  const stampFile = join(worktree, ".wrangler", "release-deps");
  if (!existsSync(stampFile) || readFileSync(stampFile, "utf8") !== stamp) {
    if (!(await reuseDependencies())) {
      say("installing dependencies in the release checkout");
      const setup = await runAside("sh", ["-c", SETUP], worktree);
      if (setup.status !== 0) {
        throw new Error(`${SETUP} failed in ${worktree}: ${setup.stderr.trim().slice(-2000)}`);
      }
    }
    mkdirSync(join(worktree, ".wrangler"), { recursive: true });
    writeFileSync(stampFile, stamp);
  }
}

/** Whether the release checkout is still exactly the commit, with nothing changed. */
function changesTo(commit: string): string {
  const head = run("git", ["rev-parse", "HEAD"], worktree).stdout.trim();
  const changed = run("git", ["status", "--porcelain"], worktree).stdout.trim();
  return [head === commit ? "" : `it is at ${short(head)}`, changed].filter(Boolean).join("\n");
}

/** The suites running now, each in a process group of its own. */
const children = new Set<ReturnType<typeof spawn>>();

function stopChildren(): void {
  for (const one of children) {
    if (one.pid === undefined) {
      continue;
    }
    try {
      process.kill(-one.pid, "SIGTERM");
    } catch (error) {
      // Node reaps a suite before its pipes close, so its group can be gone before "close" takes it out of the set.
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) {
        throw error;
      }
    }
  }
}

type Outcome = {
  ok: boolean;
  cases: Array<string>;
  minutes: number;
  /** Why the suite never began, when that is so: an image it needs isn't there. */
  blocked?: string;
};

async function runSuite(suite: string, commit: string, args: Array<string> = []): Promise<Outcome> {
  const name = args.length === 0 ? suite : `${suite}-again`;
  const log = join(worktree, ".wrangler", `${name.replaceAll(":", "-")}.log`);
  mkdirSync(join(worktree, ".wrangler"), { recursive: true });
  say(
    `running ${suite}${args.length === 0 ? "" : ` ${args.join(" ")}`} on ${short(commit)}; its log: ${log}`,
  );
  const out = createWriteStream(log);
  const started = Date.now();
  const command = args.length === 0 ? `${RUN} "$1"` : `${RUN} "$@"`;
  const proc = spawn(
    "sh",
    ["-c", command, "sh", suite, ...(args.length === 0 ? [] : ["--", ...args])],
    {
      cwd: worktree,
      detached: true,
      // The live suite mostly waits on its test copy, so it needn't wait for the lock that keeps local suites apart.
      env: { ...process.env, CHECK_REVISION: commit, ...(isLive(suite) && { CHECK_LOCKED: "1" }) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.add(proc);
  let blocked: string | undefined;
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.pipe(out, { end: false });
    createInterface({ input: stream }).on("line", (line) => {
      blocked ??= /^images: (not published: .+)$/.exec(line)?.[1];
      if (/Waiting for a model sign-in|\] signed in|^images: /.test(line)) {
        process.stdout.write(`${line}\n`);
      }
    });
  }
  const progress = setInterval(() => {
    say(`still running ${suite}, ${Math.round((Date.now() - started) / 60_000)} min`);
  }, PROGRESS_MS);
  const status = await new Promise<number>((done) => {
    proc.on("close", (code, signal) => done(code ?? (signal ? 128 : 1)));
  });
  clearInterval(progress);
  children.delete(proc);
  await new Promise<void>((done, fail) => {
    out.once("error", fail);
    out.end(done);
  });
  const minutes = Math.round((Date.now() - started) / 6000) / 10;
  if (status !== 0) {
    const text = readFileSync(log, "utf8");
    const receipt = join(worktree, ".wrangler", "checks", `${suite.replaceAll(":", "-")}.log`);
    const last = existsSync(receipt)
      ? (readFileSync(receipt, "utf8").trimEnd().split("\n").at(-1) ?? "")
      : "";
    say(
      `${suite} failed (${status}) on ${short(commit)} after ${minutes} min. The end of ${log}:\n${text.slice(-3000)}`,
    );
    return {
      ok: false,
      cases: last.includes(commit) ? casesIn(last) : [],
      minutes,
      ...(blocked !== undefined && { blocked }),
    };
  }
  say(`${suite} passed on ${short(commit)} in ${minutes} min`);
  return { ok: true, cases: [], minutes };
}

/**
 * Runs the cases that failed again, alone, when each has an open issue that someone is on; what it says for the
 * receipt if they pass, undefined if they don't or can't be.
 */
async function retryKnown(
  suite: string,
  commit: string,
  cases: Array<string>,
): Promise<string | undefined> {
  const args = retryArgs(suite, cases);
  if (args === undefined) {
    return undefined;
  }
  let owned;
  try {
    owned = await ownedIssues(cases);
  } catch (error) {
    say(
      `could not ask GitHub about the failed cases: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
  const issues = cases.map((one) => owned.get(one));
  if (issues.some((issue) => issue === undefined)) {
    const unowned = cases.filter((one) => owned.get(one) === undefined);
    say(
      `no retry: nobody is on an open issue for ${unowned.map((one) => JSON.stringify(one)).join(", ")}`,
    );
    return undefined;
  }
  say(
    `the failed cases are known (${issues.map((issue) => `#${issue?.number}`).join(", ")}); running them again alone`,
  );
  const again = await runSuite(suite, commit, args);
  return again.ok
    ? cases
        .map(
          (one, at) =>
            `${JSON.stringify(one)} failed once, known as #${issues[at]?.number}, and passed alone`,
        )
        .join("; ")
    : undefined;
}

/** The repository whose suites run on GitHub's machines, which cost nothing there; undefined where they run here. */
async function repositoryOnActions(): Promise<string | undefined> {
  const repo = process.env["RELEASE_SUITES"] === "here" ? undefined : repositoryHere();
  try {
    return repo !== undefined && (await isPublic(repo)) ? repo : undefined;
  } catch (error) {
    say(`GitHub can't say whether ${repo} is public: ${String(error)}`);
    return undefined;
  }
}

/** The run on GitHub for each suite: one that `commit` has already, if it passed or is at it, else a new one. */
async function runsFor(
  repo: string,
  commit: string,
  suites: ReadonlyArray<Suite>,
): Promise<Map<Suite, number>> {
  const runs = new Map<Suite, number>();
  for (const { id, url } of await runsOf(repo, commit)) {
    const state = await stateOf(repo, id);
    for (const suite of suites) {
      const isIn = state.jobs.some(({ job }) => job?.suite === suite);
      if (!runs.has(suite) && isIn && verdictOn(suite, state) !== false) {
        say(`${scriptOf(suite)} on ${short(commit)} is in a run from before: ${url}`);
        runs.set(suite, id);
      }
    }
  }
  const rest = suites.filter((suite) => !runs.has(suite));
  if (rest.length > 0) {
    const { id, url } = await startRun({ repo, remote: REMOTE, sha: commit, suites: rest });
    say(`running ${rest.map(scriptOf).join(", ")} on ${short(commit)} on GitHub: ${url}`);
    for (const suite of rest) {
      runs.set(suite, id);
    }
  }
  return runs;
}

/** What a suite's run on GitHub says of it, once it is known. */
async function outcomeOf(
  suite: Suite,
  repo: string,
  id: number,
  state: RunState,
): Promise<Outcome | undefined> {
  const script = scriptOf(suite);
  const ok = verdictOn(suite, state);
  const mine = state.jobs.filter(({ job }) => job?.suite === suite);
  const minutes = Math.round(Math.max(0, ...mine.map(({ seconds }) => seconds)) / 6) / 10;
  if (ok === undefined) {
    return undefined;
  }
  if (ok) {
    say(`${script} passed on ${short(state.sha)} in ${minutes} min`);
    return { ok, cases: [], minutes };
  }
  const into = join(root, ".wrangler/ci", `${id}-${suite}`);
  let folders: Array<string> = [];
  try {
    folders = (await fetchEvidence(repo, id, into)).filter((folder) =>
      basename(folder).startsWith(`evidence-${suite}`),
    );
  } catch (error) {
    say(`could not fetch what ${script} left: ${String(error)}`);
  }
  say(
    `${script} failed on ${short(state.sha)} after ${minutes} min: ${state.url}\n${shown(folders.flatMap(savedFailures))}`,
  );
  const receipts = folders.map((folder) =>
    readIfThere(join(folder, `${script.replaceAll(":", "-")}.log`)),
  );
  return { ok, cases: [...new Set(receipts.flatMap(casesIn))], minutes };
}

function status(): void {
  const turn = readTurn();
  const { main, release } = fetch();
  say(
    turn === undefined
      ? "nobody has the turn"
      : `the turn is held by ${turn.holder} (${turn.process}) since ${when(turn.since)}, renewed ${when(turn.renewed)}`,
  );
  for (const one of readQueue()) {
    say(
      `in line: ${one.holder} since ${when(one.since)}${isLapsed(one) ? ", no longer renewed" : ""}`,
    );
  }
  say(`release is at ${short(release)}, main at ${short(main)}`);
  for (const line of receipts(release).lines) {
    say(`receipt for ${short(release)}: ${line}`);
  }
}

async function release(full: boolean): Promise<number> {
  const work = await land();
  const waiting = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of waiting) {
    process.once(signal, leave);
  }
  const turn = await takeTurn(work);
  for (const signal of waiting) {
    process.off(signal, leave);
  }
  if (turn === undefined) {
    say(`released: ${short(work)} is already in release`);
    return 0;
  }
  let lostTurn = false;
  const { renew, giveBack } = keepTurn(turn.sha, turn.since, () => {
    lostTurn = true;
    say("not released: someone took the turn over while this run had it");
    stopChildren();
  });
  const stop = (signal: NodeJS.Signals) => {
    say(`not released: stopped by ${signal}`);
    stopChildren();
    void giveBack().finally(() => process.exit(130));
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, stop);
  }
  try {
    const { main, release: before } = await reach(fetch, "reading main and release");
    if (isAncestor(work, before)) {
      say(`released: ${short(work)} is already in release`);
      return 0;
    }
    if (!isAncestor(before, main)) {
      say(
        `not released: release (${short(before)}) has commits that main hasn't; merge them first`,
      );
      return 1;
    }
    const commit = main;
    const paths = git("diff", "--name-only", before, commit).trim().split("\n").filter(Boolean);
    const suites = full
      ? ["check", "test", "test:offline", "test:ui", "test:loads", "test:layout", "test:e2e"]
      : suitesFor(paths);
    const { passed } = await reach(() => receipts(commit), "reading the receipts");
    const due = suites.filter((suite) => !covers(passed, suite));
    say(
      `releasing ${short(commit)}, ${paths.length} files changed since release (${short(before)}): ${suites.join(", ")}` +
        (due.length < suites.length
          ? `; receipts already cover ${suites.filter((s) => !due.includes(s)).join(", ")}`
          : ""),
    );
    const local = due.filter((one) => !isLive(one));
    const repo = local.length === 0 ? undefined : await repositoryOnActions();
    let onActions: Map<Suite, number> | undefined;
    if (repo !== undefined) {
      try {
        onActions = await runsFor(
          repo,
          commit,
          local.flatMap((script) => suiteOf(script) ?? []),
        );
      } catch (error) {
        say(`the suites run here, as GitHub didn't start them: ${String(error)}`);
      }
    }
    if (due.length > 0) {
      await prepareWorktree(commit);
    }
    const passes: Array<string> = [];
    let failed: string | undefined;
    // The live suite runs beside the others, which take their turns on this machine.
    const lane = async (suites: Array<string>) => {
      for (const suite of suites) {
        if (lostTurn || failed !== undefined) {
          return;
        }
        await settle(suite, await runSuite(suite, commit));
      }
    };
    const settle = async (suite: string, outcome: Outcome, by = "") => {
      if (failed !== undefined) {
        return;
      }
      const retried =
        outcome.ok || lostTurn || outcome.cases.length === 0
          ? undefined
          : await retryKnown(suite, commit, outcome.cases);
      if (!outcome.ok && retried === undefined) {
        failed ??=
          outcome.blocked === undefined
            ? `${suite} didn't pass on ${short(commit)}`
            : `${suite} couldn't begin on ${short(commit)}, as an image is ${outcome.blocked}`;
        stopChildren();
        if (!lostTurn) {
          await keepReceipt(
            commit,
            `${when(Date.now())} ${suite} ${outcome.blocked === undefined ? "failed" : "couldn't begin"} on ${commit} by ${holder} after ${outcome.minutes} min`,
          );
        }
        return;
      }
      passes.push(
        `${when(Date.now())} ${suite} passed on ${commit} by ${holder} in ${outcome.minutes} min${by}${retried === undefined ? "" : `; ${retried}`}`,
      );
    };
    /** Follows the runs on GitHub until each suite is settled. */
    const follow = async (repo: string, runs: Map<Suite, number>) => {
      const open = new Map(runs);
      let told = Date.now();
      while (open.size > 0 && !lostTurn && failed === undefined) {
        for (const id of new Set(open.values())) {
          const state = await reach(() => stateOf(repo, id), "asking GitHub about the suites");
          for (const [suite] of [...open].filter(([, run]) => run === id)) {
            const outcome = await outcomeOf(suite, repo, id, state);
            if (outcome !== undefined) {
              open.delete(suite);
              await settle(scriptOf(suite), outcome, ` (${state.url})`);
            }
          }
        }
        if (Date.now() - told >= PROGRESS_MS) {
          told = Date.now();
          say(`still running ${[...open.keys()].map(scriptOf).join(", ")} on GitHub`);
        }
        if (open.size > 0) {
          await sleep(POLL_MS);
        }
      }
    };
    await Promise.all([
      repo !== undefined && onActions !== undefined ? follow(repo, onActions) : lane(local),
      lane(due.filter(isLive)),
    ]);
    const changes = due.length === 0 ? "" : changesTo(commit);
    if (changes !== "") {
      say(`not released: the release checkout is no longer exactly ${short(commit)}:\n${changes}`);
      return 1;
    }
    for (const line of passes) {
      await keepReceipt(commit, line);
    }
    if (failed !== undefined && !lostTurn) {
      say(`not released: ${failed}`);
      return 1;
    }
    const isHeld = await reach(() => {
      if (!lostTurn && !renew() && !lostTurn) {
        throw new Error("the turn could not be renewed before moving release");
      }
      return !lostTurn;
    }, "renewing the turn");
    if (!isHeld) {
      return 1;
    }
    const now = await reach(fetch, "reading main and release");
    if (now.release !== before) {
      say(`not released: release moved to ${short(now.release)} while ${short(commit)} was tested`);
      return 1;
    }
    if (!isAncestor(commit, now.main)) {
      say(`not released: ${short(commit)} is no longer on main`);
      return 1;
    }
    const builds = buildChecks(commit);
    const moved = await reach(() => moveRelease(before, commit), "moving release");
    if (!moved) {
      say(`not released: release moved while it was being moved to ${short(commit)}`);
      return 1;
    }
    await keepReceipt(commit, `${when(Date.now())} released on ${commit} by ${holder}`);
    const isBuilt = await startsBuild(commit, builds);
    say(
      `released: release moved from ${short(before)} to ${short(commit)}, which ${due.length === 0 ? "receipts" : "this run"} tested` +
        (isBuilt
          ? ""
          : `. IT ISN'T LIVE: Cloudflare started no build of it in ${BUILD_MS / 60_000} min`),
    );
    return 0;
  } finally {
    await giveBack();
  }
}

const args = new Set(process.argv.slice(2));
if (args.has("--status")) {
  status();
} else {
  try {
    process.exitCode = await release(args.has("--full"));
  } catch (error) {
    say(`not released: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
