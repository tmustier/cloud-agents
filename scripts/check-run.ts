import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { INVESTIGATE_FAILED_CHECK } from "../src/agent-rules.ts";
import { serializeChecks } from "./test-workers.ts";
import { sayOfGitHub } from "./ci-plan.ts";
import { isPublic, repositoryIn } from "./ci-run.ts";
import { casesIn, lookUp } from "./failing.ts";

const git = (...args: Array<string>) => spawnSync("git", args, { encoding: "utf8" });

function revision(): string {
  const sha = process.env["CHECK_REVISION"];
  if (sha && /^[a-f0-9]{40}$/.test(sha)) {
    return sha;
  }
  const head = git("rev-parse", "HEAD");
  if (head.status !== 0) {
    return "unknown";
  }
  return head.stdout.trim() + (git("status", "--porcelain").stdout ? "+worktree" : "");
}

const [command, ...args] = process.argv.slice(2);
const check = process.env["npm_lifecycle_event"];
if (!command || !check || !/^[\w:-]+$/.test(check)) {
  throw new Error("Run through npm");
}
const startedAt = performance.now();
const started = `${new Date().toISOString()} ${revision()} ${check}${args.length ? " (with arguments)" : ""}${process.env["SHARD"] ? ` (${process.env["SHARD"]})` : ""}`;
const lock =
  process.platform === "linux" &&
  !process.env["CHECK_LOCKED"] &&
  serializeChecks() &&
  existsSync("/usr/bin/flock")
    ? join(tmpdir(), `cloud-agents-check-${process.getuid?.()}.lock`)
    : undefined;
if (lock && spawnSync("/usr/bin/flock", ["-n", lock, "true"]).status === 1) {
  process.stderr.write(
    `Waiting for another check to finish before ${check}; the two together may run out of memory.\n`,
  );
}
const shell = ["-c", `${command} "$@"`, "sh", ...args];
const child = spawn(
  lock ? "/usr/bin/flock" : "sh",
  lock ? ["--close", lock, "sh", ...shell] : shell,
  {
    env: lock ? { ...process.env, CHECK_LOCKED: "1" } : process.env,
    stdio: ["inherit", "pipe", "pipe"],
  },
);
let test: string | undefined;
let location: string | undefined;
let category: string | undefined;
let recording: string | undefined;
let seed: string | undefined;
const cases = new Set<string>();
/** Whether presses given to `test:ui` could not all be made, which says nothing of the page. */
let stopped = false;
/** The rule that `test:ui` said was broken, until it says on what. */
let rule: { name: string; label?: string } | undefined;

/** A test by the words its file has for it. Those that a test makes up as it runs may hold what it was given. */
function caseOf(file: string, path: string): string {
  const source = existsSync(file) ? readFileSync(file, "utf8").replaceAll("\\", "") : "";
  const names = path.split(" > ");
  const title = names
    .map((_, at) => names.slice(at).join(" > "))
    .find((one) => source.includes(one));
  return title ? `${file}: ${title}` : file;
}

function inspectRule(line: string): void {
  const name = /^✗ ([\w-]+)$/.exec(line)?.[1];
  if (name !== undefined || / actions in .* broken\.$/.test(line)) {
    if (rule?.name === "replayCompleted") {
      stopped = true;
    } else if (rule !== undefined) {
      cases.add(`test:ui: ${rule.name}`);
    }
    rule = name === undefined ? undefined : { name };
  } else if (line === "Error: no actions available") {
    cases.add("test:ui: no actions available");
  } else if (rule !== undefined) {
    const label = /^label: (.+)$/.exec(line)?.[1];
    const where = /^where: "(\S+) at /.exec(line)?.[1];
    if (label !== undefined) {
      rule.label = label;
    } else if (where !== undefined) {
      cases.add(`test:ui: ${[rule.name, rule.label, `on ${where}`].filter(Boolean).join(" ")}`);
      rule = undefined;
    }
  }
}

function inspect(raw: string) {
  const line = stripVTControlCharacters(raw).trim();
  if (check === "test:ui") {
    inspectRule(line);
    recording ??= /^UI evidence: (test-ui-[\w-]+\/output\.log)$/.exec(line)?.[1];
  }
  if (check === "test:layout") {
    const layout =
      /^✗ (.+?, (?:\d+×\d+ \d+% (?:dark|light) [\w-]+(?: keyboard)?(?: draft)?|on devices(?: keyboard)?(?: draft)?, [\w ]+|written in, [\w ]+(?:, \d+ px)?(?:, once turned)?))(?:: .+)? — /.exec(
        line,
      )?.[1];
    if (layout) {
      cases.add(`test:layout: ${layout}`);
    }
    recording ??= /^Layout evidence: (test-layout-[\w-]+)$/.exec(line)?.[1];
    seed ??= /^-?\d+$/.exec(process.env["PROPERTY_SEED"] ?? "")?.[0];
  }
  if (check === "test:writes") {
    const visit = /^✗ (.+?, (?:refused|offline|timeout|saved|left)): /.exec(line)?.[1];
    if (visit) {
      cases.add(`test:writes: ${visit}`);
    }
  }
  if (check === "test:loads") {
    const screen = /^✗ (.+), (?:phone|wide)$/.exec(line)?.[1];
    if (screen) {
      cases.add(`test:loads: ${screen}`);
    }
  }
  seed ??= /^Order (\d+): /.exec(line)?.[1];
  const failed = /^FAIL\s+(test\/[\w./-]+\.test\.ts)(?: > (.+))?$/.exec(line);
  if (failed?.[1] !== undefined) {
    cases.add(caseOf(failed[1], failed[2] ?? ""));
  }
  if (!test) {
    test =
      check === "test:ui"
        ? /^✗ ([\w-]+)$/.exec(line)?.[1]
        : /^FAIL\s+(test\/[\w./-]+\.test\.ts)\b/.exec(line)?.[1];
    if (test) {
      location = undefined;
      category = undefined;
    }
  }
  location ??=
    /(?:^|\s|\[)((?:test|src|web|scripts)\/[\w./-]+\.tsx?:\d+:\d+)\b/.exec(line)?.[1] ??
    /^((?:test|src|web|scripts)\/[\w./-]+\.tsx?) \(\d+ms\)$/.exec(line)?.[1];
  category ??=
    /^(AssertionError|TypeError|RangeError|ReferenceError|SyntaxError|TimeoutError|Error):/.exec(
      line,
    )?.[1];
}
for (const [input, output] of [
  [child.stdout, process.stdout],
  [child.stderr, process.stderr],
] as const) {
  input.pipe(output, { end: false });
  createInterface({ input }).on("line", inspect);
}
await once(child, "close");
const status = child.signalCode ? 128 + constants.signals[child.signalCode] : child.exitCode;
if (status === null) {
  throw new Error("Missing check exit status");
}
process.exitCode = status;
const evidence = [
  test && !location?.startsWith(`${test}:`) ? test : undefined,
  location,
  category,
  recording,
  seed && `seed ${seed}`,
  ...[...cases].map((one) => JSON.stringify(one)),
]
  .filter(Boolean)
  .join(" ");
const isUnplayed = stopped && cases.size === 0;
const receipt =
  status === 0
    ? `${started} passed`
    : `${started} ${isUnplayed ? "stopped" : "failed"} (${status}) ${evidence}`.trimEnd();
const dir = process.env["CHECK_DIR"] ?? ".wrangler/checks";
const path = join(dir, `${check.replaceAll(":", "-")}.log`);
let previous: string | undefined;
try {
  mkdirSync(dir, { recursive: true });
  if (status === 0 && existsSync(path)) {
    previous = readFileSync(path, "utf8")
      .trimEnd()
      .split("\n")
      .findLast((line) => !/ stopped \(\d+\)/.test(line));
  }
  appendFileSync(path, `${receipt}\n`);
} catch (error) {
  process.stderr.write(`Could not save check result: ${String(error)}\n`);
}
if (isUnplayed) {
  process.stderr.write(`\n${path}: ${receipt}\n`);
} else if (status !== 0 || previous?.includes(" failed (")) {
  const failed = status === 0 ? (previous ?? "") : receipt;
  const known = await lookUp(status === 0 ? casesIn(failed) : [...cases], failed);
  const about =
    status === 0
      ? `This run passed. The one before it, whose cases are above: ${previous}`
      : receipt;
  process.stderr.write(
    `\n${known.map((one) => `${one}\n`).join("")}${path}: ${INVESTIGATE_FAILED_CHECK}\n${about}\n`,
  );
}

// Not for a part of a suite, nor for a machine whose job it is: GitHub's, the hourly check's and a release's.
const isForAll =
  args.length === 0 &&
  !process.env["SHARD"] &&
  !process.env["CI"] &&
  !process.env["CHECK_REVISION"];
const hint = isForAll ? sayOfGitHub(check, performance.now() - startedAt) : undefined;
if (hint !== undefined) {
  const repo = repositoryIn(git("config", "remote.origin.url").stdout);
  if (repo !== undefined && (await isPublic(repo).catch(() => false))) {
    process.stderr.write(`\n${hint}\n`);
  }
}
