import type { Context } from "@earendil-works/pi-ai";
import { head } from "./clip.ts";
import { isKind, isVerdict, KINDS } from "./decisions.ts";
import type { DecisionLabel, DecisionToRead } from "./decisions.ts";

// agent-default (not a user rule): 2027-01-02 — no thread, and so no picked model, goes with this reading. In a trial of
// sorting messages into threads smaller models than these were wrong more often.
export const READERS = ["anthropic/claude-opus-5-6", "openai-codex/gpt-6.3-astra"];
// agent-default (not a user rule): 2027-01-02 — a line of answer for each of 40 decisions fits many times over, and
// a slow model has time to read them.
export const READ_LIMITS = { maxTokens: 4000, ms: 90_000 };
// agent-default (not a user rule): 2027-01-02 — enough of each decision to tell what it was about.
const TEXT_CHARS = 600;

const READER = `Below are decisions from one person's work with their AI agents, one JSON object on each line. Later agents are shown how this person tends to decide. Give each decision a kind and, where asked, a verdict.

\`way\` is how it reached them. \`question\`: the agent asked, with the option it \`recommended\` and their \`answer\`. \`approval\`: a call such as sending an email that they approved, changed or sent back on a card. \`alone\`: the agent decided by itself and said so afterwards; \`answer\` is then what they wrote next in that conversation, which is often about something else.

The kind is what the decision was about:
${Object.entries(KINDS)
  .map(([kind, [, covers]]) => `- ${kind}: ${covers}`)
  .join("\n")}
When two fit, take the one the agent needed decided: "Book the cabin for £300?" is money and "Which cabin?" is personal; "Build the list as drawn?" is design and "Fix all three bugs?" is build.

Where \`verdict\` is "?", the verdict is what \`answer\` says of this decision. One message may follow several decisions: go by what it says of this one.
- stood: after a question, they take the recommended option, also with a detail or a further request added, or leave it to the agent; after a choice made alone, nothing they wrote objects to it, also when it is about something else
- changed: they want something other than what was recommended: another option, a wider or narrower scope, another way; or they reverse or adjust a choice made alone
- questioned: they decide nothing about it: after a question they ask back, want to know more or write about something else; after a choice made alone they ask why or push back without saying what to do instead

Answer with one line for each decision and nothing else: its \`n\`, the kind, and the verdict, or - where none was asked for. For example:
1 release stood
2 design -`;

export function readerContext(items: ReadonlyArray<DecisionToRead>): Context {
  const lines = items.map(({ way, text, pick, answer, needsVerdict }, index) =>
    JSON.stringify({
      n: index + 1,
      way,
      text: head(text, TEXT_CHARS),
      ...(pick !== null && { recommended: pick }),
      ...(answer !== null && { answer: head(answer, TEXT_CHARS * 2) }),
      ...(needsVerdict && { verdict: "?" }),
    }),
  );
  return {
    systemPrompt: READER,
    messages: [{ role: "user", content: lines.join("\n"), timestamp: Date.now() }],
  };
}

/** The labels a reader's answer gives, for the decisions it names with a kind we know. */
export function labelsIn(text: string, items: ReadonlyArray<DecisionToRead>): Array<DecisionLabel> {
  const labels = new Map<string, DecisionLabel>();
  for (const line of text.split("\n")) {
    const [, n = "", kind = "", verdict = ""] =
      /^\s*(\d+)[.:)]?\s+([a-z]+)\s+([a-z]+|-)\s*$/.exec(line) ?? [];
    const item = items[Number(n) - 1];
    if (item === undefined || !isKind(kind)) {
      continue;
    }
    if (item.needsVerdict && !isVerdict(verdict)) {
      continue;
    }
    labels.set(item.id, {
      id: item.id,
      kind,
      ...(item.needsVerdict && isVerdict(verdict) && { verdict }),
    });
  }
  return [...labels.values()];
}
