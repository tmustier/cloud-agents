import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

/** What test/iphone/Steps.swift takes. */
export type Step = {
  kind: "tap" | "hold" | "drag" | "type" | "wait" | "home" | "reopen" | "shot";
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  ms?: number;
  rest?: number;
  hold?: number;
  text?: string;
};

export const COMPARE_HELP = `npm run phone -- compare <steps file> <before> [<after>]

Takes the same steps on an iPhone 18 Pro for each of two commits, each on a Mac of GitHub's, which cost nothing and
take no minutes from other agents. It returns at once; the pictures and a recording of each are there about a quarter
of an hour later, or half an hour when nobody used it for a week. GitHub lends five Macs at once, so a third run waits
for the first. Without <after> that is HEAD. Everything about the run is public, as the repository is.
--preview "PREVIEW_ONLY=works,child PREVIEW_MANY=900" has settings of scripts/preview-page.mjs, and a file they name has
to be in both commits. --light leaves dark mode off.

The steps file has one step a line, with places in points on a screen of 402 by 874, and # before a remark:

  shot <name>      a picture
  tap <x> <y>      hold <x> <y> keeps the finger there for --ms 800
  drag <x> <y> <to x> <to y>   a finger that moves there in --ms 400, after it rested for --rest 0 ms and before it
                   stays for --hold 0 ms: --rest 700 picks up a row that can be moved
  type <x> <y> <text>   taps the field there and writes with the keyboard on the screen
  wait <ms>        home leaves the page, reopen closes it and opens it anew`;

const PLACES = { tap: 2, hold: 2, drag: 4, type: 2, wait: 1, home: 0, reopen: 0, shot: 0 } as const;

const isKind = (word: string): word is keyof typeof PLACES => Object.hasOwn(PLACES, word);

function stepIn(line: string): Step {
  const wrong = (why: string) => new Error(`${why}: ${line}`);
  const [kind = "", ...rest] = line.split(/\s+/);
  if (!isKind(kind)) {
    throw wrong("No step is called that");
  }
  const count = PLACES[kind];
  const places = rest.slice(0, count).map(Number);
  if (places.length < count || !places.every(Number.isFinite)) {
    throw wrong(`This step needs ${count} numbers`);
  }
  const [x, y, toX, toY] = places;
  const words = rest.slice(count);
  switch (kind) {
    case "shot": {
      const [name = ""] = words;
      if (words.length !== 1 || !/^[\w-]+$/.test(name)) {
        throw wrong("A picture needs one name of letters, digits and dashes");
      }
      return { kind, text: name };
    }
    case "type":
      return { kind, x, y, text: words.join(" ") };
    case "wait":
      return { kind, ms: x };
    default: {
      const { values } = parseArgs({
        args: words,
        options: {
          ...((kind === "hold" || kind === "drag") && { ms: { type: "string" } }),
          ...(kind === "drag" && { rest: { type: "string" }, hold: { type: "string" } }),
        },
      });
      const times = Object.entries(values).map(([name, value]) => [name, Number(value)] as const);
      if (!times.every(([, ms]) => Number.isFinite(ms) && ms >= 0)) {
        throw wrong("A time is a number of milliseconds");
      }
      return {
        kind,
        ...(count >= 2 && { x, y }),
        ...(count === 4 && { toX, toY }),
        ...(kind === "hold" && { ms: 800 }),
        ...(kind === "drag" && { ms: 400 }),
        ...Object.fromEntries(times),
      };
    }
  }
}

export function stepsIn(text: string): Array<Step> {
  const steps = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map(stepIn);
  if (!steps.some(({ kind }) => kind === "shot")) {
    steps.push({ kind: "shot", text: "end" });
  }
  return steps;
}

function run(command: string, ...args: ReadonlyArray<string>): string {
  const { status, stdout, stderr } = spawnSync(command, args, { encoding: "utf8" });
  if (status !== 0) {
    throw new Error(`${command} ${args.slice(0, 2).join(" ")} failed: ${stderr.trim()}`);
  }
  return stdout.trim();
}

export function compare(
  steps: ReadonlyArray<Step>,
  {
    before,
    after,
    preview,
    isLight,
  }: { before: string; after: string; preview: string; isLight: boolean },
): string {
  const repo = run("gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner");
  const [from, to] = [before, after].map((name) => run("git", "rev-parse", `${name}^{commit}`));
  const away: Array<string> = [];
  for (const sha of new Set([from, to])) {
    if (sha !== undefined && run("git", "branch", "--remotes", "--contains", sha) === "") {
      run("git", "push", "origin", `${sha}:refs/heads/phone/${sha}`);
      away.push(`phone/${sha}`);
    }
  }
  const answer = run(
    "gh",
    "api",
    `repos/${repo}/actions/workflows/phone.yml/dispatches`,
    "-H",
    "X-GitHub-Api-Version: 2026-03-10",
    "-f",
    "ref=main",
    "-f",
    `inputs[before]=${from}`,
    "-f",
    `inputs[after]=${to}`,
    "-f",
    `inputs[steps]=${JSON.stringify(steps)}`,
    "-f",
    `inputs[preview]=${preview}`,
    "-f",
    `inputs[appearance]=${isLight ? "light" : "dark"}`,
    "--jq",
    String.raw`"\(.workflow_run_id) \(.html_url)"`,
  );
  const [id = "", url = ""] = answer.split(" ");
  const watched = run("gh", "run", "view", id, "--json", "headSha", "--jq", ".headSha");
  return [
    url,
    `Be woken when it ends: github_watch ${repo}@${watched}`,
    `Then: gh run download ${id} --dir .shots/${id}, which has before/ and after/ with the same names`,
    ...away.map((branch) => `After that: git push origin --delete ${branch}`),
  ].join("\n");
}
