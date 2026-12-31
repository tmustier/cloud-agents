import { shortened } from "./clip.ts";
import { moveLine, moveOf } from "../clients/pi-roam/shared/whose-move.ts";
import { plansLine } from "./plan-limits";
import type { Limits } from "./plan-limits";
import { formatFleetTree, withoutFinished } from "./protocol";
import type { AgentRecord } from "./protocol";
import { slackEscape } from "./slack";
import { missingMethod } from "./session-queries";

// agent-default (not a user rule): 2026-12-31 — how much of what an agent was asked the list says, of one's own and of others.
const FAMILY_TASK_CHARS = 300;
const TASK_CHARS = 120;

export type ForAgent = { self: string; finished: boolean };

type Source = {
  listAgents: (owner: string) => Promise<Array<AgentRecord>>;
  planLimits: (owner: string) => Promise<Limits>;
  fleetText: (owner: string, forAgent?: ForAgent) => Promise<string>;
};

/** An older Control can still return its agents for the caller to format. */
export async function readFleet(
  control: Source,
  owner: string,
  forAgent?: ForAgent,
): Promise<string> {
  try {
    return await control.fleetText(owner, forAgent);
  } catch (error) {
    if (!missingMethod(error, "fleetText")) {
      throw error;
    }
    const [rows, limits] = await Promise.all([
      control.listAgents(owner),
      forAgent === undefined ? undefined : control.planLimits(owner),
    ]);
    return fleetText(rows, forAgent, limits);
  }
}

/** The same fleet for Slack's short list or an agent's tool result. */
export function fleetText(
  rows: ReadonlyArray<AgentRecord>,
  forAgent?: ForAgent,
  limits?: Limits,
): string {
  if (forAgent === undefined) {
    const lines = formatFleetTree(rows)
      .slice(0, 25)
      .map(({ agent: a, depth }) => {
        const indent = "  ".repeat(depth);
        const cost = a.usageCost > 0 ? ` $${a.usageCost.toFixed(2)} at API prices` : "";
        return `${indent}• *${slackEscape(a.name)}* \`${a.id.slice(0, 8)}\`${cost}\n${indent}  ${slackEscape(moveLine(moveOf(a)))}`;
      });
    return lines.length > 0 ? lines.join("\n") : "No cloud agents yet.";
  }
  const { self, finished: listsAll } = forAgent;
  const all = formatFleetTree(rows);
  const { shown, finished: whole } = listsAll
    ? { shown: all.map((entry) => ({ ...entry, finished: 0 })), finished: 0 }
    : withoutFinished(all, self);
  const agents = shown
    .map(({ agent: a, depth, finished }) => {
      const over = finished === 0 ? "" : `\n${"  ".repeat(depth + 1)}${finished} finished`;
      const indent = "  ".repeat(depth);
      const sandboxTag = a.sandbox ? " sandbox:on" : "";
      const costTag = a.usageCost > 0 ? ` $${a.usageCost.toFixed(2)} at API prices` : "";
      const selfTag = a.id === self ? " (you)" : "";
      const wakeTag = [
        a.schedules === undefined ? "" : ` schedules:${a.schedules.length}`,
        a.watches === undefined ? "" : ` watches:${a.watches.length}`,
      ].join("");
      return `${indent}${a.id}${selfTag}\t[${a.status}${sandboxTag}${costTag}${wakeTag}]\t${a.name}\t${a.model}\t${new Date(a.createdAt).toISOString()}\n${indent}  ${moveLine(moveOf(a))}\n${indent}  task: ${shortened(a.task, a.id === self || a.parentId === self ? FAMILY_TASK_CHARS : TASK_CHARS)}${over}`;
    })
    .join("\n");
  const left = plansLine(limits?.plans ?? {});
  const isShort = whole > 0 || shown.some(({ finished }) => finished > 0);
  const rest =
    whole === 0 ? "" : `${whole} more ${whole === 1 ? "agent has" : "agents have"} finished. `;
  const more = isShort ? `${rest}To list the finished ones too: {"finished": true}.` : "";
  return [left, agents || "No agents.", more].filter(Boolean).join("\n\n");
}
