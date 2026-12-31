// Releases the work in this checkout: npm run release [-- --full | --status]
// It lands HEAD on main, takes the release turn, tests main's tip as AGENTS.md asks for the changes since the last
// release, and moves `release` to that exact commit if nobody moved it meanwhile. Each suite that passes is kept as a
// receipt, a git note on the commit, so whoever releases that commit next needn't run it again.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { covers, suitesFor } from "./release-plan.ts";

const REMOTE = process.env["RELEASE_REMOTE"] ?? "origin";
const TURN = "refs/heads/release-turn";
const NOTES = "refs/notes/releases";
// agent-default (not a user rule): 2026-12-31 — a turn not renewed for 10 minutes is taken to have lost its holder;
// it is renewed every minute, and a git push can take a few seconds when many agents push at once.
const TURN_MS = Number(process.env["RELEASE_TURN_SECONDS"] ?? 600) * 1000;
const RENEW_MS = Number(process.env["RELEASE_RENEW_SECONDS"] ?? 60) * 1000;
const POLL_MS = Number(process.env["RELEASE_POLL_SECONDS"] ?? 15) * 1000;
// agent-default (not a user rule): 2026-12-31 — a quiet line every two minutes keeps scripts/e2e-wait.mjs from
// taking a long suite for a stalled one.
const PROGRESS_MS = 120_000;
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

type Turn = { sha: string; holder: string; process: string; since: number; renewed: number };

type Ran = { status: number; stdout: string; stderr: string };

function run(command: string, args: Array<string>, cwd = root): Ran {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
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

function say(line: string): void {
  process.stdout.write(`release: ${line}\n`);
}

function isAncestor(older: string, newer: string): boolean {
  return tryGit("merge-base", "--is-ancestor", older, newer);
}

function remoteSha(ref: string): string | undefined {
  return /^([\da-f]{40})\s/.exec(git("ls-remote", REMOTE, ref))?.[1];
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

function readTurn(): Turn | undefined {
  const sha = remoteSha(TURN);
  if (sha === undefined) {
    return undefined;
  }
  if (!tryGit("cat-file", "-e", `${sha}^{commit}`)) {
    git("fetch", "--quiet", REMOTE, `+${TURN}:refs/release/turn`);
  }
  const text = git("log", "-1", "--format=%B", sha);
  const field = (name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(text)?.[1] ?? "";
  return {
    sha,
    holder: field("holder"),
    process: field("process"),
    since: Date.parse(field("since")) || 0,
    renewed: Date.parse(field("renewed")) || 0,
  };
}

function emptyTree(): string {
  return run("git", ["mktree"]).stdout.trim();
}

/** Sets the turn to ours if it is still `expected` (undefined: if nobody has it). */
function writeTurn(expected: string | undefined, since: number): string | undefined {
  const message = [
    `release turn held by ${holder}`,
    "",
    `holder: ${holder}`,
    `process: ${runId}`,
    `since: ${when(since)}`,
    `renewed: ${when(Date.now())}`,
  ].join("\n");
  const commit = git("commit-tree", emptyTree(), "-m", message).trim();
  const pushed = run("git", [
    "push",
    "--quiet",
    `--force-with-lease=${TURN}:${expected ?? ""}`,
    REMOTE,
    `${commit}:${TURN}`,
  ]);
  return pushed.status === 0 ? commit : undefined;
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

/** Waits for the turn; undefined when our work was released meanwhile. */
async function takeTurn(work: string): Promise<{ sha: string; since: number } | undefined> {
  let told = "";
  for (;;) {
    if (isAncestor(work, fetch().release)) {
      return undefined;
    }
    const turn = readTurn();
    const since = Date.now();
    if (turn === undefined) {
      const sha = writeTurn(undefined, since);
      if (sha !== undefined) {
        return { sha, since };
      }
      continue;
    }
    const lapsed = Date.now() - turn.renewed > TURN_MS;
    const left = turn.holder === holder && turn.process !== runId;
    if (lapsed || left) {
      const sha = writeTurn(turn.sha, since);
      if (sha !== undefined) {
        say(
          `took over the turn from ${turn.holder}, ${lapsed ? `not renewed since ${when(turn.renewed)}` : "an earlier run of ours"}`,
        );
        return { sha, since };
      }
      continue;
    }
    const news = `${turn.holder} since ${when(turn.since)}`;
    if (news !== told) {
      say(`waiting: the turn is held by ${news}, renewed ${when(turn.renewed)}`);
      told = news;
    }
    await sleep(POLL_MS);
  }
}

/** Renews the turn until stopped; calls `lost` if someone else took it. */
function keepTurn(first: string, since: number, lost: () => void): () => Promise<void> {
  let current = first;
  let stopped = false;
  const done = (async () => {
    let renewed = Date.now();
    while (!stopped) {
      await sleep(Math.min(RENEW_MS, 1000));
      if (stopped || Date.now() - renewed < RENEW_MS) {
        continue;
      }
      try {
        const next = writeTurn(current, since);
        if (next !== undefined) {
          current = next;
          renewed = Date.now();
          continue;
        }
        if (remoteSha(TURN) !== current) {
          stopped = true;
          lost();
        }
      } catch (error) {
        say(`could not renew the turn: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!stopped && Date.now() - renewed > TURN_MS) {
        stopped = true;
        lost();
      }
    }
  })();
  let given: Promise<void> | undefined;
  return () => {
    given ??= (async () => {
      stopped = true;
      await done;
      freeTurn(current);
    })();
    return given;
  };
}

function prepareWorktree(commit: string): void {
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
    say("installing dependencies in the release checkout");
    const setup = run("sh", ["-c", SETUP], worktree);
    if (setup.status !== 0) {
      throw new Error(`${SETUP} failed in ${worktree}: ${setup.stderr.trim().slice(-2000)}`);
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

let child: ReturnType<typeof spawn> | undefined;

async function runSuite(suite: string, commit: string): Promise<boolean> {
  const log = join(worktree, ".wrangler", `${suite.replaceAll(":", "-")}.log`);
  mkdirSync(join(worktree, ".wrangler"), { recursive: true });
  say(`running ${suite} on ${short(commit)}; its log: ${log}`);
  const out = createWriteStream(log);
  const started = Date.now();
  const proc = spawn("sh", ["-c", `${RUN} "$1"`, "sh", suite], {
    cwd: worktree,
    detached: true,
    env: { ...process.env, CHECK_REVISION: commit },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child = proc;
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.pipe(out, { end: false });
    createInterface({ input: stream }).on("line", (line) => {
      if (/Waiting for a model sign-in|\] signed in/.test(line)) {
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
  child = undefined;
  out.end();
  if (status !== 0) {
    const text = readFileSync(log, "utf8");
    say(
      `${suite} failed (${status}) on ${short(commit)}. The end of ${log}:\n${text.slice(-3000)}`,
    );
    return false;
  }
  const changes = changesTo(commit);
  if (changes !== "") {
    say(
      `${suite} passed, but the release checkout is no longer exactly ${short(commit)}:\n${changes}`,
    );
    return false;
  }
  return true;
}

function status(): void {
  const turn = readTurn();
  const { main, release } = fetch();
  say(
    turn === undefined
      ? "nobody has the turn"
      : `the turn is held by ${turn.holder} (${turn.process}) since ${when(turn.since)}, renewed ${when(turn.renewed)}`,
  );
  say(`release is at ${short(release)}, main at ${short(main)}`);
  for (const line of receipts(release).lines) {
    say(`receipt for ${short(release)}: ${line}`);
  }
}

async function release(full: boolean): Promise<number> {
  const work = await land();
  const turn = await takeTurn(work);
  if (turn === undefined) {
    say(`released: ${short(work)} is already in release`);
    return 0;
  }
  let lostTurn = false;
  const giveBack = keepTurn(turn.sha, turn.since, () => {
    lostTurn = true;
    say("not released: someone took the turn over while this run had it");
    if (child?.pid !== undefined) {
      process.kill(-child.pid, "SIGTERM");
    }
  });
  const stop = (signal: NodeJS.Signals) => {
    say(`not released: stopped by ${signal}`);
    if (child?.pid !== undefined) {
      process.kill(-child.pid, "SIGTERM");
    }
    void giveBack().finally(() => process.exit(130));
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, stop);
  }
  try {
    const { main, release: before } = fetch();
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
      ? ["check", "test", "test:offline", "test:ui", "test:loads", "test:e2e"]
      : suitesFor(paths);
    const { passed } = receipts(commit);
    const due = suites.filter((suite) => !covers(passed, suite));
    say(
      `releasing ${short(commit)}, ${paths.length} files changed since release (${short(before)}): ${suites.join(", ")}` +
        (due.length < suites.length
          ? `; receipts already cover ${suites.filter((s) => !due.includes(s)).join(", ")}`
          : ""),
    );
    if (due.length > 0) {
      prepareWorktree(commit);
    }
    for (const suite of due) {
      if (lostTurn) {
        return 1;
      }
      if (!(await runSuite(suite, commit))) {
        if (!lostTurn) {
          addReceipt(commit, `${when(Date.now())} ${suite} failed on ${commit} by ${holder}`);
          say(`not released: ${suite} didn't pass on ${short(commit)}`);
        }
        return 1;
      }
      addReceipt(commit, `${when(Date.now())} ${suite} passed on ${commit} by ${holder}`);
    }
    if (lostTurn) {
      return 1;
    }
    const now = fetch();
    if (now.release !== before) {
      say(`not released: release moved to ${short(now.release)} while ${short(commit)} was tested`);
      return 1;
    }
    if (!isAncestor(commit, now.main)) {
      say(`not released: ${short(commit)} is no longer on main`);
      return 1;
    }
    if (
      !tryGit(
        "push",
        "--quiet",
        `--force-with-lease=refs/heads/release:${before}`,
        REMOTE,
        `${commit}:refs/heads/release`,
      )
    ) {
      say(`not released: release moved while it was being moved to ${short(commit)}`);
      return 1;
    }
    addReceipt(commit, `${when(Date.now())} released on ${commit} by ${holder}`);
    say(
      `released: release moved from ${short(before)} to ${short(commit)}, which ${due.length === 0 ? "receipts" : "this run"} tested`,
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
