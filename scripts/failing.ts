// npm run failing -- "<case, or a part of it>" [--note "what you know"]
// npm run failing -- --mine <issue number>
// Either takes --agent <id>, for a folder that doesn't have the agent's id in its path.
import type { JsonObject } from "@earendil-works/pi-durable";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { noIssueYet } from "../src/failing-case.ts";
import { parseJsonObject } from "../src/parse.ts";

const LABEL = "failing test";
/** Keeps a comment from waking the agents that watch the issue. */
const BY_AGENT = "<!-- cloud-agent -->";
const ON_IT = /^On it: ([\da-f-]{36})$/m;
const SEEN_BY = /^Seen by ([\da-f-]{36})$/m;
// agent-default (not a user rule): 2026-12-30 — a failed check waits this long for GitHub.
const GITHUB_MS = 15_000;
// agent-default (not a user rule): 2026-12-30 — GitHub listed a new issue after 4 to 6 seconds.
const LISTED_MS = 60_000;
const LOOK_MS = 1000;

export type Known =
  | { state: "new" }
  | {
      state: "open";
      number: number;
      url: string;
      since: string;
      seenBy: ReadonlyArray<string>;
      onIt?: string;
    }
  | { state: "fixed"; number: number; url: string; commit: string }
  | { state: "back"; number: number; url: string };

const run = promisify(execFile);
const say = (text: string) => process.stdout.write(`${text}\n`);

async function github(path: string, ...args: ReadonlyArray<string>): Promise<string> {
  const { stdout } = await run("gh", ["api", `repos/{owner}/{repo}/${path}`, ...args], {
    timeout: GITHUB_MS,
    maxBuffer: Infinity,
  });
  return stdout;
}

// Debian's gh has no `--slurp` to join the pages.
const all = async (path: string): Promise<Array<JsonObject>> =>
  (await github(path, "--paginate", "--jq", ".[] | tojson"))
    .split("\n")
    .flatMap((line) => (line === "" ? [] : [parseJsonObject(line)]));

/** The latest first. */
const issues = () => all(`issues?labels=${encodeURIComponent(LABEL)}&state=all&per_page=100`);

/** The issues once GitHub lists `number`, and with it those that others opened before. */
async function issuesWith(number: number): Promise<Array<JsonObject>> {
  const until = Date.now() + LISTED_MS;
  for (;;) {
    const listed = await issues();
    if (listed.some((issue) => issue["number"] === number) || Date.now() > until) {
      return listed;
    }
    await sleep(LOOK_MS);
  }
}

const isIn = (commit: string, revision: string): boolean =>
  spawnSync("git", ["merge-base", "--is-ancestor", commit, revision]).status === 0;

/** The commit that a receipt of `check-run.ts` was on, or the one here if a rebase dropped it. */
function testedAt(receipt: string): string {
  const commit = /^\S+ ([\da-f]{40})/.exec(receipt)?.[1];
  return commit !== undefined && isIn(commit, commit) ? commit : "HEAD";
}

/** What GitHub knows of the case called `title`, which failed at `revision`: its open issue, else its latest. */
async function known(
  title: string,
  among: ReadonlyArray<JsonObject>,
  revision = "HEAD",
): Promise<Known> {
  const same = among.filter(
    (issue) => issue["title"] === title && issue["state_reason"] !== "duplicate",
  );
  const issue = same.findLast((one) => one["state"] === "open") ?? same[0];
  if (issue === undefined) {
    return { state: "new" };
  }
  const number = Number(issue["number"]);
  const url = String(issue["html_url"]);
  if (issue["state"] === "open") {
    const said = [issue, ...(await all(`issues/${number}/comments?per_page=100`))].map((one) =>
      String(one["body"]),
    );
    const seen = new Set(said.flatMap((text) => SEEN_BY.exec(text)?.[1] ?? []));
    const onIt = said.findLast((text) => ON_IT.test(text));
    return {
      state: "open",
      number,
      url,
      since: String(issue["created_at"]),
      seenBy: [...seen],
      ...(onIt !== undefined && { onIt: ON_IT.exec(onIt)?.[1] ?? "" }),
    };
  }
  const closed = (await all(`issues/${number}/events?per_page=100`)).findLast(
    (event) => event["event"] === "closed" && typeof event["commit_id"] === "string",
  );
  const commit = closed?.["commit_id"];
  return typeof commit === "string" && !isIn(commit, revision)
    ? { state: "fixed", number, url, commit }
    : { state: "back", number, url };
}

/** Whether `title` names no more than a rule of `test:ui`, which different faults can break. */
const isRule = (title: string): boolean => /^test:ui: \w+$/.test(title);

/** What is known of a case, in a line, and of a rule in two. */
export function told(title: string, of: Known): string {
  const line = lineOf(title, of);
  return isRule(title) && of.state !== "new"
    ? `${line}\n  Different faults can break this rule. Compare what it found here with the issue; if it is another one, say so there with --note.`
    : line;
}

function lineOf(title: string, of: Known): string {
  switch (of.state) {
    case "new":
      return `${title}\n${noIssueYet(title)}`;
    case "open": {
      const who =
        of.onIt === undefined
          ? `${of.seenBy[0] ?? "Its first reporter"} opened it and was to start a thread, which hasn't said yet that it is on it`
          : `${of.onIt} is on it`;
      return `${title}\n  #${of.number}, seen by ${of.seenBy.length} ${of.seenBy.length === 1 ? "agent" : "agents"} since ${of.since}. ${who}: ${of.url}`;
    }
    case "fixed":
      return `${title}\n  Fixed by ${of.commit.slice(0, 8)}, which the checkout that failed didn't have: ${of.url}`;
    case "back":
      return `${title}\n  #${of.number} was closed, and here it is again: ${of.url}`;
  }
}

/** What is known of each case, which failed in the run that `receipt` is about. */
export async function lookUp(
  titles: ReadonlyArray<string>,
  receipt: string,
): Promise<Array<string>> {
  if (titles.length === 0) {
    return [];
  }
  try {
    const among = await issues();
    const found = await Promise.all(
      titles.map(async (title) => ({ title, of: await known(title, among, testedAt(receipt)) })),
    );
    const unknown = found.flatMap(({ title, of }) => (of.state === "new" ? [title] : []));
    return [
      ...found.flatMap(({ title, of }) => (of.state === "new" ? [] : [told(title, of)])),
      ...(unknown[0] === undefined ? [] : [`${unknown.join("\n")}\n${noIssueYet(unknown[0])}`]),
    ];
  } catch (error) {
    const [why = ""] = (error instanceof Error ? error.message : String(error)).split("\n");
    return [...titles, `  GitHub couldn't be asked about it: ${why}`];
  }
}

/** The open issue of each case that someone is on; a case without one maps to undefined. */
export async function ownedIssues(
  titles: ReadonlyArray<string>,
): Promise<Map<string, { number: number; onIt: string } | undefined>> {
  const among = await issues();
  const found = await Promise.all(
    titles.map(async (title) => {
      const of = await known(title, among);
      return [
        title,
        of.state === "open" && of.onIt !== undefined
          ? { number: of.number, onIt: of.onIt }
          : undefined,
      ] as const;
    }),
  );
  return new Map(found);
}

/** The cases that a receipt of `check-run.ts` names. */
export const casesIn = (receipt: string): Array<string> =>
  [...receipt.matchAll(/"(?:[^"\\]|\\.)*"/g)].map(([quoted]) => String(JSON.parse(quoted)));

function lastReceipts(): Array<string> {
  const dir = process.env["CHECK_DIR"] ?? ".wrangler/checks";
  const logs = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".log")) : [];
  return logs
    .flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n"))
    .filter((line) => / failed \(\d+\)/.test(line))
    .toSorted();
}

const AGENT = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/;

function me(given: string | undefined): string {
  const folders = [".", "/workspace"].flatMap((path) =>
    existsSync(path) ? [realpathSync(path)] : [],
  );
  const id = AGENT.exec(given ?? process.env["CLOUD_AGENTS_AGENT_ID"] ?? folders.join("\n"))?.[0];
  if (id === undefined) {
    throw new Error(
      "This folder doesn't say whose it is. Add --agent and your whole id, which agents_list marks as yours.",
    );
  }
  return id;
}

const comment = (number: number, ...lines: ReadonlyArray<string>) =>
  github(`issues/${number}/comments`, "-f", `body=${[...lines, "", BY_AGENT].join("\n")}`);

const brief = (title: string, number: number, url: string, receipt: string) => `
Nobody is on it yet. Start a thread with agent_start in this repository, and go on with your own work. A task for it:

  A test fails and the change at hand didn't explain it. Find the cause and fix it: ${url}
  Case: ${title}
  Seen: ${receipt}
  Run \`npm run failing -- --mine ${number}\` first, so that others see that you are on it.
  A test that fails now and then has often found a real fault of the product. Make it fail on demand, so that you know the cause and that the fix holds.
  Say the cause in the issue. "Fixes #${number}" in the commit message closes it once that is on main, and tells agents with an older checkout that main has the fix.`;

async function report(
  part: string,
  note: string | undefined,
  agent: string | undefined,
): Promise<void> {
  const receipts = lastReceipts();
  const titles = [...new Set(receipts.flatMap(casesIn))];
  const matching = titles.filter((title) => title.includes(part));
  const title = matching.find((one) => one === part) ?? matching[0];
  if (title === undefined || (matching.length > 1 && title !== part)) {
    throw new Error(
      `${matching.length} of the cases that failed here match. They are:\n${titles.join("\n")}`,
    );
  }
  const receipt =
    receipts
      .findLast((line) => casesIn(line).includes(title))
      ?.replaceAll(/ "(?:[^"\\]|\\.)*"/g, "") ?? "";
  const seen = [
    `Seen by ${me(agent)}`,
    `\`${receipt}\``,
    ...(note === undefined ? [] : ["", note]),
  ];
  const now = await known(title, await issues(), testedAt(receipt));
  if (now.state === "fixed" && !(isRule(title) && note !== undefined)) {
    say(told(title, now));
    return;
  }
  if (now.state === "open") {
    await comment(now.number, ...seen);
    say(told(title, now));
    if (now.onIt === undefined) {
      say(brief(title, now.number, now.url, receipt));
    }
    return;
  }
  if (now.state !== "new") {
    await github(`issues/${now.number}`, "-X", "PATCH", "-f", "state=open");
    await comment(
      now.number,
      isRule(title)
        ? "The rule broke again, with the last fix. It may be another fault."
        : "It fails again, with the fix.",
      ...seen,
    );
    say(brief(title, now.number, now.url, receipt));
    return;
  }
  const answer = await github(
    "issues",
    "-f",
    `title=${title}`,
    "-f",
    `body=${[...seen, "", BY_AGENT].join("\n")}`,
    "-f",
    `labels[]=${LABEL}`,
  );
  const { number: made, html_url: url } = parseJsonObject(answer);
  const number = Number(made);
  const first = await known(title, await issuesWith(number));
  if (first.state === "open" && first.number < number) {
    await comment(first.number, ...seen);
    await github(
      `issues/${number}`,
      "-X",
      "PATCH",
      "-f",
      "state=closed",
      "-f",
      "state_reason=duplicate",
    );
    say(told(title, first));
    return;
  }
  say(brief(title, number, String(url), receipt));
}

if (import.meta.main) {
  const {
    values: { mine, note, agent },
    positionals: [part],
  } = parseArgs({
    allowPositionals: true,
    options: { mine: { type: "string" }, note: { type: "string" }, agent: { type: "string" } },
  });
  if (mine !== undefined) {
    await comment(Number(mine), `On it: ${me(agent)}`);
  } else if (part === undefined) {
    throw new Error('Name the case: npm run failing -- "<case, or a part of it>"');
  } else {
    await report(part, note, agent);
  }
}
