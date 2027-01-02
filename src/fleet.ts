import { shortened } from "./clip.ts";
import { moveLine, moveOf } from "../clients/pi-roam/shared/whose-move.ts";
import { plansLine } from "./plan-limits";
import type { Limits } from "./plan-limits";
import { answerRoom, bytesOf, partsThatFit, roomAfter } from "./answer-room.ts";
import type { AnswerRoom } from "./answer-room.ts";
import { formatFleetTree, isAgentBusy, withoutFinished } from "./protocol";
import type { AgentRecord } from "./protocol";
import { slackEscape } from "./slack";
import { missingMethod } from "./session-queries";

// agent-default (not a user rule): 2026-12-31 — how much of what an agent was asked the list says, of one's own and of others.
const FAMILY_TASK_CHARS = 300;
const TASK_CHARS = 120;
const ONE_TASK_CHARS = 1500;

export type ForAgent = {
  self: string;
  finished: boolean;
  /** One agent, in full or by its first characters, with those below it. */
  id?: string;
  /** Words that the name, task, model or id of each agent listed has. */
  search?: string;
  room?: AnswerRoom;
};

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
  const { self, finished: listsAll, id, search } = forAgent;
  const room = forAgent.room ?? answerRoom(undefined);
  if (id !== undefined) {
    return oneAgent(rows, id, self, room);
  }
  if (search !== undefined) {
    return searched(rows, search, self, room);
  }
  const all = formatFleetTree(rows);
  const { shown, finished: whole } = listsAll
    ? { shown: all.map((entry) => ({ ...entry, finished: 0 })), finished: 0 }
    : withoutFinished(all, self);
  const family = familyOf(rows, self);
  const blocks = shown.map(({ agent, depth, finished }) =>
    family.has(agent.id)
      ? fullBlock(agent, depth, self, finished)
      : shortLine(agent, depth, finished),
  );
  const left = plansLine(limits?.plans ?? {});
  const isShort = whole > 0 || shown.some(({ finished }) => finished > 0);
  const rest =
    whole === 0 ? "" : `${whole} more ${whole === 1 ? "agent has" : "agents have"} finished. `;
  const more = isShort ? `${rest}To list the finished ones too: {"finished": true}.` : "";
  const kept = keptFor(
    shown.map(({ agent }) => agent),
    blocks,
    roomAfter([left, more].filter(Boolean).join("\n\n"), room),
    (agent) => (family.has(agent.id) ? 0 : isAsking(agent) ? 1 : isAgentBusy(agent.status) ? 2 : 3),
  );
  const agents = blocks.filter((_, index) => kept.has(index)).join("\n");
  const out = shown.length - kept.size;
  const cut =
    out === 0
      ? ""
      : `${out} more ${out === 1 ? "agent is" : "agents are"} left out, as they would not fit in one answer. ${NARROW}`;
  return [left, agents || "No agents.", [cut, more].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join("\n\n");
}

const NARROW =
  '{"search": "words"} finds agents by their name, task or model, finished ones too; {"id": "…"} shows one agent with those below it.';

const isAsking = (agent: AgentRecord): boolean =>
  agent.needsYou !== undefined || agent.pendingApprovals > 0;

/** `self`, those above it, and those below it. */
function familyOf(rows: ReadonlyArray<AgentRecord>, self: string): Set<string> {
  const byId = new Map(rows.map((agent) => [agent.id, agent]));
  const family = new Set([self]);
  for (let up = byId.get(self)?.parentId; up !== undefined && !family.has(up);) {
    family.add(up);
    up = byId.get(up)?.parentId;
  }
  for (const id of below(rows, self)) {
    family.add(id);
  }
  return family;
}

/** The ids of those `id` started, and of those they started, in turn. */
function below(rows: ReadonlyArray<AgentRecord>, id: string): Array<string> {
  const found: Array<string> = [];
  const seen = new Set([id]);
  for (let at = [id]; at.length > 0;) {
    const next = rows.flatMap((agent) =>
      agent.parentId !== undefined && at.includes(agent.parentId) && !seen.has(agent.id)
        ? [agent.id]
        : [],
    );
    for (const child of next) {
      seen.add(child);
      found.push(child);
    }
    at = next;
  }
  return found;
}

/**
 * Which of `blocks` go in an answer of `room`, the first `rank` first, each with the agents shown above it, so that the
 * tree still reads as one.
 */
function keptFor(
  agents: ReadonlyArray<AgentRecord>,
  blocks: ReadonlyArray<string>,
  room: AnswerRoom,
  rank: (agent: AgentRecord) => number,
): Set<number> {
  const at = new Map(agents.map((agent, index) => [agent.id, index]));
  const kept = new Set<number>();
  const reserve = { bytes: bytesOf(NARROW) + 80, lines: 1 };
  const sizes = blocks.map((block) => ({
    bytes: bytesOf(block) + 1,
    lines: block.split("\n").length,
  }));
  const sum = (indices: Iterable<number>) => {
    const total = { bytes: 0, lines: 0 };
    for (const index of indices) {
      total.bytes += sizes[index]?.bytes ?? 0;
      total.lines += sizes[index]?.lines ?? 0;
    }
    return total;
  };
  const all = sum(blocks.keys());
  if (all.bytes <= room.bytes && all.lines <= room.lines) {
    return new Set(blocks.keys());
  }
  const used = { bytes: 0, lines: 0 };
  const order = [...agents.entries()]
    .toSorted(([a, first], [b, second]) => rank(first) - rank(second) || a - b)
    .map(([index]) => index);
  for (const index of order) {
    const chain: Array<number> = [];
    for (let up: number | undefined = index; up !== undefined && !kept.has(up);) {
      chain.push(up);
      const parent: string | undefined = agents[up]?.parentId;
      up = parent === undefined ? undefined : at.get(parent);
    }
    const more = sum(chain);
    if (
      used.bytes + more.bytes <= room.bytes - reserve.bytes &&
      used.lines + more.lines <= room.lines - reserve.lines
    ) {
      used.bytes += more.bytes;
      used.lines += more.lines;
      for (const block of chain) {
        kept.add(block);
      }
    }
  }
  return kept;
}

function fullBlock(
  a: AgentRecord,
  depth: number,
  self: string,
  finished = 0,
  taskChars = a.id === self || a.parentId === self ? FAMILY_TASK_CHARS : TASK_CHARS,
): string {
  const over = finished === 0 ? "" : `\n${"  ".repeat(depth + 1)}${finished} finished`;
  const indent = "  ".repeat(depth);
  const sandboxTag = a.sandbox ? " sandbox:on" : "";
  const costTag = a.usageCost > 0 ? ` $${a.usageCost.toFixed(2)} at API prices` : "";
  const selfTag = a.id === self ? " (you)" : "";
  const task = shortened(a.task, taskChars);
  return `${indent}${a.id}${selfTag}\t[${a.status}${sandboxTag}${costTag}${wakeTags(a)}]\t${a.name}\t${a.model}\t${new Date(a.createdAt).toISOString()}\n${indent}  ${moveLine(moveOf(a))}\n${indent}  task: ${task}${over}`;
}

function shortLine(a: AgentRecord, depth: number, finished: number): string {
  const over = finished === 0 ? "" : ` · ${finished} finished below`;
  return `${"  ".repeat(depth)}${a.id}\t[${a.status}${wakeTags(a)}]\t${a.name} · ${moveLine(moveOf(a))}${over}`;
}

const wakeTags = (a: AgentRecord): string =>
  [
    a.schedules === undefined ? "" : ` schedules:${a.schedules.length}`,
    a.watches === undefined ? "" : ` watches:${a.watches.length}`,
  ].join("");

/** The agent `id` names, in full or by its first characters, with all those below it. */
function oneAgent(
  rows: ReadonlyArray<AgentRecord>,
  id: string,
  self: string,
  room: AnswerRoom,
): string {
  const asked = id.trim().toLowerCase();
  const exact = rows.find((agent) => agent.id === asked);
  const matches =
    exact === undefined ? rows.filter((agent) => agent.id.startsWith(asked)) : [exact];
  const [found] = matches;
  if (asked === "" || found === undefined) {
    return `No agent ${id} that isn't archived.`;
  }
  if (matches.length > 1) {
    return `${matches.length} agents begin with ${id}: ${matches.map((agent) => agent.id).join(", ")}.`;
  }
  const mine = new Set([found.id, ...below(rows, found.id)]);
  const tree = formatFleetTree(rows.filter((agent) => mine.has(agent.id)));
  const above = found.parentId === undefined ? "" : `Started by ${found.parentId}.`;
  const blocks = tree.map(({ agent, depth }) =>
    agent.id === found.id
      ? fullBlock(agent, depth, self, 0, ONE_TASK_CHARS)
      : fullBlock(agent, depth, self),
  );
  return withinRoom(
    [above, ...blocks],
    room,
    (out) =>
      `${out} more below it are left out, as they would not fit in one answer; {"id": "…"} shows one of them with those below it.`,
  );
}

/** The agents, finished ones too, whose name, task, model or id has every word of `search`. */
function searched(
  rows: ReadonlyArray<AgentRecord>,
  search: string,
  self: string,
  room: AnswerRoom,
): string {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = rows
    .filter((agent) => {
      const text = `${agent.name} ${agent.task} ${agent.model} ${agent.id}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .toSorted((a, b) => b.createdAt - a.createdAt);
  if (found.length === 0) {
    return `No agent that isn't archived has ${words.map((word) => `“${word}”`).join(" and ")} in its name, task, model or id; sessions_sql finds archived ones too.`;
  }
  const blocks = found.map((agent) => {
    const above = agent.parentId === undefined ? "" : `\n  started by ${agent.parentId}`;
    return `${fullBlock(agent, 0, self)}${above}`;
  });
  return withinRoom(
    [
      `${found.length} ${found.length === 1 ? "agent matches" : "agents match"}, newest first:`,
      ...blocks,
    ],
    room,
    (out) =>
      `${out} more are left out, as they would not fit in one answer; more words narrow the search.`,
  );
}

function withinRoom(
  parts: ReadonlyArray<string>,
  room: AnswerRoom,
  cut: (out: number) => string,
): string {
  const shown = parts.filter(Boolean);
  const fit = partsThatFit(shown, room, { bytes: bytesOf(cut(shown.length)) + 2, lines: 2 });
  const kept = shown.slice(0, Math.max(1, fit));
  const out = shown.length - kept.length;
  return [...kept, ...(out === 0 ? [] : [`\n${cut(out)}`])].join("\n");
}
