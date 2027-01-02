import { gist } from "../clients/pi-roam/shared/chat-model.ts";
import type { Call, Step } from "../clients/pi-roam/shared/chat-model.ts";
import type { StepOutcome } from "../src/timeline.ts";

export type Thought = Extract<Step, { kind: "thought" }>;

/** One line of a trace: thoughts that follow each other, a call, or calls that only differ in what they read. */
export type TraceLine =
  | { kind: "thoughts"; key: string; thoughts: ReadonlyArray<Thought> }
  | { kind: "call"; key: string; call: Call }
  | { kind: "reads" | "same"; key: string; calls: ReadonlyArray<Call> };

// agent-default (not a user rule): 2027-01-02 — from Traceline, whose own defaults they are.
export const LARGE_RESULT = 10_000;
export const HUGE_RESULT = 50_000;

export const NO_MATCHES = "no matches";

export const sizeOf = (call: Call): number => call.facts?.size ?? call.output.length;

export function pathOf({ arguments: args }: Call): string | undefined {
  return args["path"] ?? args["file_path"];
}

// agent-default (not a user rule): 2027-01-02 — where a sandbox checks a project out, which says nothing of a file.
const HOME = /^\/workspace\//;

export function placeIn(path: string) {
  const shown = path.replace(HOME, "");
  const at = shown.replace(/\/+$/, "").lastIndexOf("/") + 1;
  return { folder: shown.slice(0, at), name: shown.slice(at) };
}

export function linesRead({ arguments: args }: Call): string {
  const from = Number(args["offset"] ?? "1");
  const most = Number(args["limit"] ?? "");
  if (args["offset"] === undefined && args["limit"] === undefined) {
    return "";
  }
  return most > 0 ? `:${from}–${from + most - 1}` : `:${from}`;
}

/** What a run of reads read: each file once, with all its ranges. */
export function filesRead(calls: ReadonlyArray<Call>): Array<{ name: string; lines: string }> {
  const files = new Map<string, Array<string>>();
  for (const call of calls) {
    const { name } = placeIn(pathOf(call) ?? "");
    files.set(name, [...(files.get(name) ?? []), linesRead(call).slice(1)]);
  }
  return [...files].map(([name, ranges]) => {
    const isWhole = ranges.includes("");
    return { name, lines: isWhole ? "" : `:${ranges.join(",")}` };
  });
}

const isPlainRead = (call: Call): boolean =>
  call.name === "read" &&
  call.status === "done" &&
  call.pictures === undefined &&
  pathOf(call) !== undefined &&
  sizeOf(call) < LARGE_RESULT;

const inOneFolder = (one: Call, other: Call): boolean =>
  placeIn(pathOf(one) ?? "").folder === placeIn(pathOf(other) ?? "").folder;

const isSame = (one: Call, other: Call): boolean =>
  one.status === "done" &&
  other.status === "done" &&
  one.name === other.name &&
  one.facts?.outcomes === undefined &&
  other.facts?.outcomes === undefined &&
  one.patch === undefined &&
  one.name !== "write" &&
  one.pictures === undefined &&
  other.pictures === undefined &&
  one.arguments["doing"] === other.arguments["doing"] &&
  gist(one.arguments) === gist(other.arguments);

function joined(last: TraceLine | undefined, call: Call): TraceLine | undefined {
  if (last === undefined || last.kind === "thoughts") {
    return undefined;
  }
  const calls = last.kind === "call" ? [last.call] : last.calls;
  const [first] = calls;
  if (first === undefined) {
    return undefined;
  }
  if (last.kind !== "same" && isPlainRead(first) && isPlainRead(call) && inOneFolder(first, call)) {
    return { kind: "reads", key: last.key, calls: [...calls, call] };
  }
  return last.kind !== "reads" && isSame(first, call)
    ? { kind: "same", key: last.key, calls: [...calls, call] }
    : undefined;
}

export function traceOf(steps: ReadonlyArray<Step>): Array<TraceLine> {
  const lines: Array<TraceLine> = [];
  for (const step of steps) {
    const last = lines.at(-1);
    if (step.kind === "thought") {
      if (last?.kind === "thoughts") {
        lines[lines.length - 1] = { ...last, thoughts: [...last.thoughts, step] };
      } else {
        lines.push({ kind: "thoughts", key: step.key, thoughts: [step] });
      }
      continue;
    }
    const more = joined(last, step);
    if (more === undefined) {
      lines.push({ kind: "call", key: step.key, call: step });
    } else {
      lines[lines.length - 1] = more;
    }
  }
  return lines;
}

export const callsOf = (line: TraceLine): ReadonlyArray<Call> =>
  line.kind === "thoughts" ? [] : line.kind === "call" ? [line.call] : line.calls;

/** The entries to read before a line is opened. */
export const briefEntries = (line: TraceLine): Array<number> =>
  line.kind === "thoughts"
    ? line.thoughts.flatMap(({ briefIn }) => briefIn?.entry ?? [])
    : callsOf(line).flatMap(({ briefIn = [] }) => briefIn);

export const thoughtLine = (thoughts: ReadonlyArray<Thought>): string =>
  thoughts
    .flatMap(({ text }) => text.split("\n"))
    .flatMap((line) => {
      const plain = line
        .replaceAll(/[*`]+/g, "")
        .replace(/^[#>\s-]+/, "")
        .trim();
      return plain === "" ? [] : [plain];
    })
    .join(" · ");

/** What can be the upshot of a stretch of work: the later in the list, the more it says. */
const LANDED = ["committed", "closed", "pushed", "opened", "merged", "published", "released"];

export function landedIn(steps: ReadonlyArray<Step>): StepOutcome | undefined {
  let landed: StepOutcome | undefined;
  for (const step of steps) {
    for (const outcome of step.kind === "call" ? (step.facts?.outcomes ?? []) : []) {
      if (LANDED.indexOf(outcome.verb) >= Math.max(0, LANDED.indexOf(landed?.verb ?? ""))) {
        landed = { ...outcome, data: outcome.data.slice(-1) };
      }
    }
  }
  return landed;
}

const REPORTED = /\s*<harness>\n([\s\S]*?)\n?<\/harness>\s*$/;
/** How the Antigravity CLI begins the result of a command that went well. */
const AGY_DONE =
  /^Command exited with code 0\.\n\n(?:Command output:\n|No output from the command\.)/;

/** A result's text, and apart from it what the tool reported, such as its exit code. */
export function reportedIn(output: string) {
  const said = REPORTED.exec(output)?.[1];
  return {
    text: output.replace(REPORTED, "").replace(AGY_DONE, ""),
    reported: said?.replaceAll(/^\[(?:error|warn|warning|info)\] /gm, ""),
  };
}
