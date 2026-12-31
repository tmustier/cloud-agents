import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { parseJsonObject } from "../src/parse.ts";

const scripts = join(import.meta.dirname, "../scripts");
const ADA = "11111111-1111-4111-8111-111111111111";
const BEN = "22222222-2222-4222-8222-222222222222";
const CASE = 'test/doors.test.ts: shuts "softly"';

/** Stands in for `gh api` with the issues of one repository, kept in a file. */
const GH = `#!${process.execPath}
const { readFileSync, writeFileSync } = require("node:fs");
const [, path, ...args] = process.argv.slice(2);
const file = process.env.ISSUES;
const { issues, comments, events, rival, late = 0 } = JSON.parse(readFileSync(file, "utf8"));
const save = (next = {}) => writeFileSync(file, JSON.stringify({ issues, comments, events, ...next }));
const fields = Object.fromEntries(args.flatMap((one, at) => args[at - 1] === "-f" ? [[one.slice(0, one.indexOf("=")), one.slice(one.indexOf("=") + 1)]] : []));
const say = (value) => console.log(JSON.stringify(value));
const [, number, part] = /issues(?:\\/(\\d+))?(?:\\/(\\w+))?/.exec(path);
const at = "2026-12-30T07:00:00Z";
if (args.includes("--paginate")) {
  if (!part && late > 0) save({ late: late - 1 });
  const list = part === "comments" ? comments : part === "events" ? events : issues.slice(0, late > 0 ? -2 : undefined).toReversed();
  for (const one of part ? list.filter(({ of }) => of === Number(number)) : list) say(one);
} else if (part === "comments") {
  comments.push({ of: Number(number), body: fields.body });
  save();
} else if (args.includes("PATCH")) {
  Object.assign(issues.find((one) => one.number === Number(number)), fields);
  save();
} else {
  // As at GitHub, whose list shows a new issue some seconds late.
  if (rival) issues.push({ number: 1, state: "open", title: fields.title, body: rival, created_at: at, html_url: "https://issues/1" });
  const made = { number: issues.length + 1, state: "open", title: fields.title, body: fields.body, created_at: at, html_url: "https://issues/" + (issues.length + 1) };
  issues.push(made);
  save({ late: rival ? 1 : 0 });
  say(made);
}
`;

/** What `test:ui` prints of a press that nothing answered. */
const broken = (label: string) =>
  `✗ aPressIsHeard\npress = \n  isHeard: false\n  label: ${label}\n  where: "/scheduled at 86, 550: <button"\n  after\n    01:42.469 Going back\n`;

let root = "";
let env: NodeJS.ProcessEnv = {};
const folder = (id: string) => join(root, id);

function node(id: string, ...args: ReadonlyArray<string>) {
  return spawnSync(process.execPath, args, { cwd: folder(id), env, encoding: "utf8" });
}
/** Runs a check that fails on the case, as agent `id`. */
const fails = (id: string) =>
  node(
    id,
    join(scripts, "check-run.ts"),
    `echo ' FAIL  test/doors.test.ts > a house > shuts "softly"'; echo ' FAIL  test/doors.test.ts > opens for ada@example.org'; exit 1`,
  );
/** Runs `test:ui` as Ada, which says that `rule` broke. */
const breaks = (rule: string) =>
  node(
    ADA,
    join(scripts, "check-run.ts"),
    String.raw`printf '✗ ${rule}\nfound\n\n9 actions in 9 s at 402×780: 1 broken.\n'; exit 1`,
  );
const passes = (id: string) => node(id, join(scripts, "check-run.ts"), "true");
const failing = (id: string, ...args: ReadonlyArray<string>) =>
  node(id, join(scripts, "failing.ts"), ...args);
const git = (id: string, ...args: ReadonlyArray<string>) =>
  spawnSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.org", ...args], {
    cwd: folder(id),
    encoding: "utf8",
  }).stdout.trim();
type Closed = { of: number; event: "closed"; commit_id: string | null };
type Hub = {
  issues: Array<{ state: string }>;
  comments: Array<{ of: number; body: string }>;
};
function hub(): Hub {
  const now: Hub = JSON.parse(readFileSync(join(root, "issues.json"), "utf8"));
  return now;
}
function has(change: Partial<Hub> & { events?: ReadonlyArray<Closed>; rival?: string }) {
  const file = join(root, "issues.json");
  writeFileSync(
    file,
    JSON.stringify({ ...parseJsonObject(readFileSync(file, "utf8")), ...change }),
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "failing-"));
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/gh"), GH);
  chmodSync(join(root, "bin/gh"), 0o755);
  writeFileSync(
    join(root, "issues.json"),
    JSON.stringify({ issues: [], comments: [], events: [] }),
  );
  env = {
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env["PATH"]}`,
    ISSUES: join(root, "issues.json"),
    npm_lifecycle_event: "test",
    CHECK_DIR: ".checks",
    CHECK_REVISION: "",
  };
  delete env["CLOUD_AGENTS_AGENT_ID"];
  for (const id of [ADA, BEN]) {
    mkdirSync(join(folder(id), "test"), { recursive: true });
    writeFileSync(
      join(folder(id), "test/doors.test.ts"),
      'it("shuts \\"softly\\"", () => {});\nit.each(people)("opens for %s", () => {});\n',
    );
    git(id, "init", "-q");
    git(id, "add", ".");
    git(id, "commit", "-qm", "Doors");
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("has the first agent open an issue and start a thread, and tells the next who is on it", () => {
  const first = fails(ADA);
  expect(first.stderr).toContain(`${CASE}\ntest/doors.test.ts\n  No issue yet`);
  expect(first.stderr).not.toContain("ada@example.org");
  const opened = failing(ADA, "softly");
  expect(opened.stdout).toContain("Start a thread with agent_start");
  expect(opened.stdout).toContain("npm run failing -- --mine 1");
  expect(failing(BEN, "--mine", "1").stderr).toBe("");

  const second = fails(BEN);
  expect(second.stderr).toContain(
    `#1, seen by 1 agent since 2026-12-30T07:00:00Z. ${BEN} is on it: https://issues/1`,
  );
  expect(failing(BEN, "softly", "--note", "Only beside other tests").stdout).not.toContain(
    "agent_start",
  );
  expect(fails(ADA).stderr).toContain("seen by 2 agents");
  expect(hub().issues).toHaveLength(1);
  expect(hub().comments.at(-1)?.body).toMatch(/Only beside other tests\n\n<!-- cloud-agent -->$/);
});

it("takes an agent's id where the folder doesn't have it", () => {
  fails(ADA);
  failing(ADA, "softly");
  mkdirSync(join(root, "elsewhere"));
  env["CLOUD_AGENTS_AGENT_ID"] = ADA;
  expect(failing("elsewhere", "--mine", "1").stderr).toBe("");
  expect(hub().comments.at(-1)?.body).toContain(`On it: ${ADA}\n`);
  expect(failing("elsewhere", "--mine", "1", "--agent", BEN).stderr).toBe("");
  expect(hub().comments.at(-1)?.body).toContain(`On it: ${BEN}\n`);
});

it("says that main has the fix, and opens the issue again when it fails with the fix", () => {
  fails(ADA);
  failing(ADA, "softly");
  git(BEN, "commit", "--allow-empty", "-qm", "Fixes #1");
  const commit = git(BEN, "rev-parse", "HEAD");
  has({
    issues: [{ ...hub().issues[0], state: "closed" }],
    events: [{ of: 1, event: "closed", commit_id: commit }],
  });

  expect(fails(ADA).stderr).toContain(`Fixed by ${commit.slice(0, 8)}, which the checkout`);
  expect(failing(ADA, "softly").stdout).not.toContain("agent_start");
  expect(hub().issues[0]?.state).toBe("closed");

  expect(fails(BEN).stderr).toContain("#1 was closed, and here it is again");
  expect(failing(BEN, "softly").stdout).toContain("agent_start");
  expect(hub().issues[0]?.state).toBe("open");
});

it("still says so once the checkout has the fix too, and somebody closed the issue by hand", () => {
  fails(ADA);
  failing(ADA, "softly");
  git(ADA, "commit", "--allow-empty", "-qm", "Fixes #1");
  const commit = git(ADA, "rev-parse", "HEAD");
  has({
    issues: [{ ...hub().issues[0], state: "closed" }],
    events: [
      { of: 1, event: "closed", commit_id: commit },
      { of: 1, event: "closed", commit_id: null },
    ],
  });
  expect(failing(ADA, "softly").stdout).toContain(`Fixed by ${commit.slice(0, 8)}`);
  expect(hub().issues[0]?.state).toBe("closed");
  expect(node(ADA, join(scripts, "check-run.ts"), "true").stderr).toContain(
    `Fixed by ${commit.slice(0, 8)}`,
  );
});

it("leaves one issue when two agents open it at once", () => {
  fails(ADA);
  has({ rival: `Seen by ${BEN}\n\n<!-- cloud-agent -->` });
  expect(failing(ADA, "softly").stdout).toContain("#1, seen by 1 agent");
  expect(hub().issues.map(({ state }) => state)).toEqual(["open", "closed"]);
  expect(hub().comments).toMatchObject([{ of: 1 }]);
});

it("names the cases to choose from, and says so where GitHub can't be asked", () => {
  fails(ADA);
  expect(failing(ADA, "test/doors").stderr).toContain(`2 of the cases that failed here match`);
  writeFileSync(join(root, "bin/gh"), "#!/bin/sh\nexit 1\n");
  const alone = fails(ADA);
  expect(alone.status).toBe(1);
  expect(alone.stderr).toContain(`${CASE}\n`);
  expect(alone.stderr).toContain("GitHub couldn't be asked about it");
});

it("tells the presses that a page didn't hear apart by what was pressed, and where", () => {
  env = { ...env, npm_lifecycle_event: "test:ui" };
  const said = `${broken("Run now")}\n${broken("Pause")}\n${broken("Run now")}\n✗ noUncaughtExceptions\nerror\n\n99 actions in 9 s at 402×780: 4 broken.`;
  writeFileSync(join(folder(ADA), "said"), said);
  const { stderr } = node(ADA, join(scripts, "check-run.ts"), "cat said; exit 1");
  expect(stderr.match(/^test:ui: .+$/gm)).toEqual([
    "test:ui: aPressIsHeard Run now on /scheduled",
    "test:ui: aPressIsHeard Pause on /scheduled",
    "test:ui: noUncaughtExceptions",
  ]);
});

it("doesn't take presses that could not be made for a failing case, nor lets them hide one", () => {
  env = { ...env, npm_lifecycle_event: "test:ui" };
  const stopped = breaks("replayCompleted");
  expect(stopped.status).toBe(1);
  expect(stopped.stderr).toContain("test:ui stopped (1) replayCompleted");
  expect(stopped.stderr).not.toContain("No issue yet");
  expect(passes(ADA).stderr).toBe("");
  expect(breaks("nothingShakes").stderr).toContain("No issue yet");
  breaks("replayCompleted");
  expect(passes(ADA).stderr).toContain("test:ui: nothingShakes\n  No issue yet");
});

it("doesn't say that a fix failed when only the same rule of the page broke again", () => {
  env = { ...env, npm_lifecycle_event: "test:ui" };
  const title = "test:ui: nothingShakes";
  const issue = { number: 1, title, html_url: "https://issues/1", state: "closed" };
  has({ issues: [issue] });
  const { stderr } = breaks("nothingShakes");
  expect(stderr).toContain("Different faults can break this rule");
  failing(ADA, title);
  expect(hub().comments.at(-1)?.body).toContain("It may be another fault");
  expect(hub().comments.at(-1)?.body).not.toContain("with the fix.");

  git(BEN, "commit", "--allow-empty", "-qm", "Fixes #1");
  has({
    issues: [{ ...hub().issues[0], state: "closed" }],
    events: [{ of: 1, event: "closed", commit_id: git(BEN, "rev-parse", "HEAD") }],
  });
  failing(ADA, title);
  expect(hub().issues[0]?.state).toBe("closed");
  failing(ADA, title, "--note", "The header this time");
  expect(hub().issues[0]?.state).toBe("open");
  expect(hub().comments.at(-1)?.body).toContain("The header this time");
});
