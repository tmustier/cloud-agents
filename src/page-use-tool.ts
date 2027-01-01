import type { ToolRegistration } from "@earendil-works/pi-durable";
import type { UseWindow } from "./page-use.ts";
import { formatError, isJsonObject } from "./parse.ts";
import { missingMethod } from "./session-queries.ts";

const DAY_MS = 86_400_000;
// agent-default (not a user rule): 2027-01-01 — a week has both working days and a weekend.
const DEFAULT_DAYS = 7;

function timeOf(value: unknown, otherwise: number): number {
  if (value === undefined) {
    return otherwise;
  }
  return typeof value === "string" ? Date.parse(value) : Number.NaN;
}

export function windowOf(raw: unknown, now: number): UseWindow | undefined {
  const given = isJsonObject(raw) ? raw : {};
  const to = timeOf(given["to"], now);
  const from = timeOf(given["from"], to - DEFAULT_DAYS * DAY_MS);
  const { control, most } = given;
  if (
    !(from < to) ||
    (control !== undefined && (typeof control !== "string" || control === "")) ||
    (most !== undefined && (typeof most !== "number" || !Number.isInteger(most) || most < 1))
  ) {
    return undefined;
  }
  return {
    from,
    to,
    ...(control !== undefined && { control }),
    ...(most !== undefined && { most }),
  };
}

const says = (text: string, isError = false) => ({
  isError,
  output: [{ type: "text" as const, text }],
});

/** How the agent's owner uses the web page, for making what they do most quicker. */
export function pageUseTool(read: (window: UseWindow) => Promise<string>): ToolRegistration {
  return {
    name: "page_use",
    description:
      "How your owner uses the cloud-agents web page: where their time goes, the ways they take between screens and which they only pass through, what each thing they get done takes in seconds, presses and scrolls, what they press and swipe most, and where presses lead nowhere. For improving the page where it counts for them, and for comparing before and after a change. A control is named by its file in web/, its component and its words in the source, such as focus-view/Card Archive; `node scripts/control-names.ts` in the cloud-agents repository lists them all with their lines, so also those never pressed. Kept for 30 days while its owner records the page (Settings), and never what they wrote. The events themselves are app_events in sessions_sql.",
    deferred: true,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        from: {
          type: "string",
          description: `ISO time. Defaults to ${DEFAULT_DAYS} days before the end.`,
        },
        to: { type: "string", description: "ISO time. Defaults to now." },
        control: {
          type: "string",
          description:
            "Part of a control's name, to see also what comes just before and after pressing it.",
        },
        most: { type: "integer", minimum: 1, description: "Rows in each list." },
      },
    },
    replay: "safe",
    execute: async (raw) => {
      const window = windowOf(raw, Date.now());
      if (window === undefined) {
        return says(
          "Give from before to, as ISO times. control is part of a name, most a whole number of 1 or more.",
          true,
        );
      }
      try {
        return says(await read(window));
      } catch (error) {
        return says(
          missingMethod(error, "pageUse")
            ? "The record of the page is still on the release before this one, which Cloudflare can keep for an hour. app_events in sessions_sql has the events meanwhile."
            : `The use of the page could not be read: ${formatError(error)}`,
          true,
        );
      }
    },
  };
}
