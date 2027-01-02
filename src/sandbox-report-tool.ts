import type { ToolRegistration } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";

export type ReportScope = "all" | "trial";
export type ReportWindow = { from: number; to: number; scope: ReportScope; agentCosts?: boolean };

function timestamp(value: unknown): number {
  if (typeof value === "number") {
    return value;
  }
  return typeof value === "string" && /T.*(?:Z|[+-]\d\d:\d\d)$/i.test(value)
    ? Date.parse(value)
    : Number.NaN;
}

export function reportWindow(raw: unknown, now: number): ReportWindow | undefined {
  if (!isJsonObject(raw)) {
    return undefined;
  }
  const from = timestamp(raw["from"]);
  // agent-default (not a user rule): 2026-12-30 — Sailbox bills whole minutes; skip the current partial minute.
  const to = raw["to"] === undefined ? Math.floor(now / 60_000) * 60_000 : timestamp(raw["to"]);
  const scope = raw["scope"] ?? "all";
  const agentCosts = raw["agentCosts"];
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from <= 0 ||
    from >= to ||
    to > now ||
    (agentCosts !== undefined && typeof agentCosts !== "boolean") ||
    (scope !== "all" && scope !== "trial")
  ) {
    return undefined;
  }
  return { from, to, scope, ...(agentCosts && { agentCosts }) };
}

export function sandboxReportTool(
  read: (window: ReportWindow) => Promise<string>,
): ToolRegistration {
  const time = { anyOf: [{ type: "string" }, { type: "integer" }] };
  return {
    name: "sandbox_report",
    deferred: true,
    description:
      "Compare the costs and speeds of your owner's Cloudflare, E2B and Sailbox agents. It reads active turn hours, metered USD and cost per active agent-hour, start and wake times, failures, unfinished attempts and foreground test durations. Times are ISO timestamps with a time zone or Unix milliseconds; use whole minutes for Sailbox. Costs can lag, and E2B reports when a machine pauses or stops. Trial agents are grouped by original assignment, including the cost of a switch to Cloudflare.",
    parameters: {
      type: "object",
      required: ["from"],
      properties: {
        from: { ...time, description: "Inclusive start, e.g. 2026-12-30T12:00:00Z." },
        to: { ...time, description: "Exclusive end. Defaults to the last completed minute." },
        agentCosts: {
          type: "boolean",
          description:
            "Include individual meter rows by short agent ID, sorted by cost, including E2B and Sailbox running hours and Sailbox resource charges where available.",
        },
        scope: {
          type: "string",
          enum: ["all", "trial"],
          description:
            "all: agents with turns or machine events in the window (default). trial: only randomized agents created in it.",
        },
      },
    },
    replay: "safe",
    execute: async (raw) => {
      const window = reportWindow(raw, Date.now());
      if (!window) {
        return {
          isError: true,
          output: [
            {
              type: "text",
              text: "Use from before to, through the present, as ISO timestamps with time zone or Unix milliseconds. Scope is all or trial. agentCosts is a boolean.",
            },
          ],
        };
      }
      try {
        return { output: [{ type: "text", text: await read(window) }] };
      } catch {
        return {
          isError: true,
          output: [
            {
              type: "text",
              text: "The sandbox report couldn't be read. The Worker may still be updating, or the requested window may be too large.",
            },
          ],
        };
      }
    },
  };
}
