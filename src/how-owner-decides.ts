import type { JsonObject, ToolRegistration } from "@earendil-works/pi-durable";
import { withReason } from "./call-reason.ts";
import { MAX_INSTRUCTIONS } from "./instructions.ts";
import { isJsonObject } from "./parse.ts";

export const HOW_OWNER_DECIDES = "how_owner_decides";
export const SECTION = "how-your-owner-decides";

/** One change to the text: `old` alone takes it out, `new` alone adds it at the end, both put `new` where `old` was. */
export type Edit = { old?: string; new?: string };

export type HowOwnerDecides = {
  text: string;
  /** Whether an agent proposes edits each week. */
  weekly: boolean;
  changedAt?: number;
};

// agent-default (not a user rule): 2027-01-03 — Thomas picked "This text, I approve edits", with an agent drafting changes each week.
export const USUALLY_WEEKLY = true;
// agent-default (not a user rule): 2027-01-03 — the "each week" of the option he picked.
export const WEEK_MS = 7 * 86_400_000;

const FRAME =
  "What agents observed of how your owner decides, from what they wrote to their agents and how they answered them. Your owner approved this text and can change it. The quotes are theirs, with typos tidied. These are observations and not rules: what they ask for in a message or in their instructions comes first.";

export function sectionText(text: string | undefined): string | undefined {
  const kept = text?.trim() ?? "";
  return kept === "" ? undefined : `${FRAME}\n\n${kept}`;
}

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

export function editsIn(args: JsonObject): Array<Edit> | Error | undefined {
  const given = args["edits"];
  if (given === undefined) {
    return undefined;
  }
  if (!Array.isArray(given) || given.length === 0) {
    return new Error("edits is a list of at least one change; leave it out to read the text");
  }
  const edits: Array<Edit> = [];
  for (const one of given) {
    const { old, new: added } = isJsonObject(one) ? one : {};
    if (!isText(old) && !isText(added)) {
      return new Error("each edit has old, new or both, as text");
    }
    edits.push({ ...(isText(old) && { old }), ...(isText(added) && { new: added.trim() }) });
  }
  return edits;
}

const tidy = (text: string): string => text.replaceAll(/\n{3,}/g, "\n\n").trim();

export function withEdits(text: string, edits: ReadonlyArray<Edit>): string | Error {
  let next = text;
  for (const { old, new: added } of edits) {
    if (old === undefined) {
      next = next.trim() === "" ? (added ?? "") : `${next.trimEnd()}\n${added ?? ""}`;
      continue;
    }
    const at = next.indexOf(old);
    if (at === -1) {
      return new Error(
        `The text has no ${JSON.stringify(old)}. Read it again: your owner may have changed it.`,
      );
    }
    if (next.includes(old, at + 1)) {
      return new Error(`The text has ${JSON.stringify(old)} more than once; give more of it.`);
    }
    const rest = next.slice(at + old.length);
    next =
      added === undefined
        ? next.slice(0, at).replace(/[^\S\n]*$/, "") + rest.replace(/^[^\S\n]*\n?/, "")
        : next.slice(0, at) + added + rest;
  }
  next = tidy(next);
  return next.length > MAX_INSTRUCTIONS
    ? new Error(`The text would have ${next.length} characters; it holds ${MAX_INSTRUCTIONS}.`)
    : next;
}

const says = (text: string, isError = false) => ({
  isError,
  output: [{ type: "text" as const, text }],
});

export function howOwnerDecidesTool(of: {
  read: () => Promise<string>;
  edit: (edits: ReadonlyArray<Edit>) => Promise<string | Error>;
}): ToolRegistration {
  return {
    name: HOW_OWNER_DECIDES,
    description:
      "The text about how your owner decides, which each new agent of theirs reads beside their instructions: observations with their own words quoted. Without `edits` it returns the text as it is now, which your owner may have changed since you started. With `edits` it proposes changes: your owner gets a card with exactly what would be added, replaced and removed, and it is saved once they approve. They can answer the card with what to change instead, and they can rewrite the text themselves in Settings.",
    deferred: true,
    parameters: withReason({
      type: "object",
      additionalProperties: false,
      properties: {
        edits: {
          type: "array",
          description:
            "The changes, made in this order. Leave it out to read the text; then `reason` can be empty.",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              old: {
                type: "string",
                description:
                  "Text that is there now, exactly and only once, such as a whole observation. Alone, it is removed.",
              },
              new: {
                type: "string",
                description: "What replaces `old`. Alone, it is added at the end, on a new line.",
              },
            },
          },
        },
      },
    }),
    replay: "unsafe",
    execute: async (raw) => {
      const edits = editsIn(isJsonObject(raw) ? raw : {});
      if (edits instanceof Error) {
        return says(edits.message, true);
      }
      if (edits === undefined) {
        const text = await of.read();
        return says(text === "" ? "There is no text yet." : text);
      }
      const saved = await of.edit(edits);
      return saved instanceof Error
        ? says(saved.message, true)
        : says(`Saved. New agents read it from now on. The text is now:\n\n${saved}`);
    },
  };
}

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

export function weeklyTask(since: number): string {
  return `Your owner keeps a text about how they decide, which each new agent of theirs reads beside their instructions. It holds observations with their own words quoted, and no rules. Once a week an agent brings it up to date, and this week that is you: from what they wrote and decided since ${day.format(since)}.

\`${HOW_OWNER_DECIDES}\` returns the text, and with \`edits\` proposes changes to it. Your owner gets a card with exactly what would be added, replaced and removed, reads it on a phone, and each change is saved only once they approve. They may answer the card with what to change instead.

What they wrote and decided is in \`sessions_sql\`. Their own messages are the rows of \`messages\` with role 'user' and source 'user'; a week is some hundreds, which can be read whole, a page at a time. \`decisions\` has each question put to them, each call on an approval card and each choice made for them, with how it ended. Earlier proposals for this text are among its approvals, with what they answered.

The text is for what would change what an agent does: what they said more than once or in strong words, what they corrected, what they were glad of. A week in which they went against an observation counts as much as one that adds to it. What holds for one project or one trip is that project's. Each new agent reads all of the text, so every line costs all of them a little.

When the week shows nothing that the text doesn't already say, there is nothing to propose and nothing for your owner to read: archive yourself with \`agent_archive\`. Otherwise, once the card is answered, say in a few lines what changed and which of their words it came from.`;
}
