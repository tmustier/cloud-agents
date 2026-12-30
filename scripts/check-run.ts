import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { INVESTIGATE_FAILED_CHECK } from "../src/agent-rules.ts";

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
const started = `${new Date().toISOString()} ${revision()} ${check}${args.length ? " (with arguments)" : ""}`;
const child = spawn("sh", ["-c", `${command} "$@"`, "sh", ...args], {
  stdio: ["inherit", "pipe", "pipe"],
});
let test: string | undefined;
let location: string | undefined;
let category: string | undefined;
let recording: string | undefined;
function inspect(raw: string) {
  const line = stripVTControlCharacters(raw).trim();
  if (check === "test:ui") {
    recording ??= /^UI evidence: (test-ui-[\w-]+\/output\.log)$/.exec(line)?.[1];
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
]
  .filter(Boolean)
  .join(" ");
const receipt =
  status === 0 ? `${started} passed` : `${started} failed (${status}) ${evidence}`.trimEnd();
const dir = process.env["CHECK_DIR"] ?? ".wrangler/checks";
const path = join(dir, `${check.replaceAll(":", "-")}.log`);
let previous: string | undefined;
try {
  mkdirSync(dir, { recursive: true });
  if (status === 0 && existsSync(path)) {
    previous = readFileSync(path, "utf8").trimEnd().split("\n").at(-1);
  }
  appendFileSync(path, `${receipt}\n`);
} catch (error) {
  process.stderr.write(`Could not save check result: ${String(error)}\n`);
}
if (status !== 0 || previous?.includes(" failed (")) {
  process.stderr.write(
    `\n${status === 0 ? `This run passed. Previous result: ${previous}` : receipt}\n${path}: ${INVESTIGATE_FAILED_CHECK}\n`,
  );
}
