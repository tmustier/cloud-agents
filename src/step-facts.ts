import type { JsonObject } from "@earendil-works/pi-durable";
import { traceFacts } from "pine-of-glass/dist/pi-traceline/facts.js";
import { onOneLine, shortened } from "./clip.ts";
import type { StepFacts } from "./timeline.ts";

export type StepCall = { name: string; arguments: JsonObject };
export type StepResult = { text: string; isError: boolean; patch?: string | undefined };

// agent-default (not a user rule): 2027-01-02 — the last line of an error can be a whole document.
const MOST_FAILURE = 160;

/** How Pi ends a result with what the tool reported besides its output. */
const REPORTED = /\s*<harness>\n([\s\S]*?)\n?<\/harness>\s*$/;
/** How the Antigravity CLI begins the result of a command. */
const AGY_RESULT =
  /^Command exited with code \d+\.\n\n(?:Command output:\n|No output from the command\.)/;

/** A result in the wording of Pi's own terminal, which Traceline reads. */
export function plainResult(text: string, isError: boolean): string {
  const plain = text
    .replace(AGY_RESULT, "")
    .replace(REPORTED, (_, said: string) =>
      isError ? `\n\n${/^\[error\] (.*)$/m.exec(said)?.[1] ?? said}` : "",
    );
  return plain.trim() === "" ? "(no output)" : plain;
}

const linesIn = (text: string): number => text.replace(/\n$/, "").split("\n").length;

export function stepFacts(call: StepCall | undefined, name: string, result: StepResult): StepFacts {
  const { text, isError, patch } = result;
  const command = call?.arguments["command"];
  const content = call?.arguments["content"];
  const { outcomes, failure, diff } = traceFacts(
    { name, ...(typeof command === "string" && { command }) },
    { text: plainResult(text, isError), isError, ...(patch !== undefined && { diff: patch }) },
  );
  return {
    size: text.length,
    ...(outcomes.length > 0 && {
      outcomes: outcomes.map(({ verb, data, tone }) => ({
        verb,
        tone,
        data: data.map((one) => ({
          text: one.text,
          ...(one.href !== undefined && { href: one.href }),
        })),
      })),
    }),
    ...(failure !== undefined && { failure: shortened(onOneLine(failure), MOST_FAILURE) }),
    ...(diff !== undefined && { diff }),
    ...(name === "write" && typeof content === "string" && { lines: linesIn(content) }),
  };
}
