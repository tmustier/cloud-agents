import { head, tail } from "./clip.ts";
import type { AssistantMessage, Context, Message, ToolCall } from "@earendil-works/pi-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { LiveDoc } from "@earendil-works/pi-durable";
import type { Conversation, EntryRecord } from "@earendil-works/pi-durable";
import { formatDeliveredMessage } from "./protocol.ts";
import { isJsonObject } from "./parse.ts";

/** The watchdog of `/wut` in tmustier/vibes (`extensions/wut.ts`): its questions, notes, timings and limits are the same. */
export const WATCHDOG_TIMING = {
  tickMs: 30_000,
  /** How long an agent works on a message before it may be nudged. */
  minRunMs: 15 * 60_000,
  checkIntervalMs: 3 * 60_000,
  longToolMs: 10 * 60_000,
  cooldownMs: 10 * 60_000,
};
export type WatchdogTiming = typeof WATCHDOG_TIMING;
const MIN_CALLS = 3;
const MAX_NUDGES = 2;

const MAX_TRANSCRIPT = 100_000;
const MAX_GOAL = 3000;
const MAX_SAID = 4000;
const MAX_ARGUMENTS = 600;
const MAX_RESULT = 1500;
const MAX_SUMMARY = 2000;
const MAX_PARTIAL = 2000;

const SYSTEM_PROMPT =
  "You are checking whether a coding agent is making progress for its owner. Give any reason in plain language.";

const QUESTION = [
  "This is an automatic check, not the user asking.",
  "Judge whether the agent is genuinely stuck: repeating near-identical commands or edits, hitting the same error again and again, undoing and redoing the same change, or looping without getting closer to the goal.",
  "Also judge any tool call listed as running right now. The agent can do nothing else until it returns. It is hung if it is waiting on something that will not happen, sleeping or polling far longer than the task needs, or has stalled with no sign of finishing.",
  "Slow, methodical progress is NOT stuck. A long-running build, test, or download that is still making progress is NOT hung. Never call a tool hung if stopping it could leave work half-done: a push, deploy, migration, message send, or anything else that changes state. Be conservative: only call it stuck or hung with clear evidence.",
  "If a running tool call is clearly hung, reply exactly: HUNG: <one short sentence - why waiting on it is pointless and one concrete suggestion>",
  "Otherwise, if the agent is clearly stuck, reply exactly: STUCK: <one short sentence - what it keeps repeating and one concrete suggestion>",
  "Otherwise reply exactly: OK",
].join("\n");

/** What the watchdog keeps about the message an agent works on: each new one starts afresh. */
export type Watched = {
  /** The entry of that message. */
  anchor: number;
  /** The newest entry looked at. */
  through: number;
  startedAt: number;
  checkedAt: number;
  callsSinceCheck: number;
  nudges: number;
  interrupted: boolean;
  actedAt: number;
};

export type RunningCall<Id> = {
  id: Id;
  /** Its tool and arguments. */
  call: string;
  startedAt: number;
  output: string;
  /** Grows with the output, also once its beginning is dropped. */
  outputSize: number;
};

/** An agent at work: the first entry of its run, and the calls that block it. Parked ones, which wait for a person, another agent or a time, are not among them. */
export type Work<Id> = {
  first: number;
  running: ReadonlyArray<RunningCall<Id>>;
  /** The answer, or else the thoughts, being written. */
  partial: string;
};

type Entry = Pick<EntryRecord, "id" | "kind" | "data" | "model">;

/** A note can steer only the run it was written for, before Pi withdraws its queue on abort. */
export async function noteFromWatchdog(
  root: Conversation,
  first: number,
  owner: string,
  text: string,
): Promise<boolean> {
  const data = { owner, requester: "watchdog", author: "Watchdog", source: "watchdog" } as const;
  return root.commit(async (tx) => {
    const { run } = await tx.doc(LiveDoc, root.id);
    // Pi keeps the run live until its tools return, but abort already withdrew the queue.
    if (
      run?.first !== first ||
      run.afterRun !== undefined ||
      (await tx.task(run.taskId))?.abortRequested !== false
    ) {
      return false;
    }
    await root.admit(tx, {
      type: "input",
      requestId: crypto.randomUUID(),
      content: formatDeliveredMessage({ ...data, text }),
      whenBusy: "steer",
      entry: { kind: "cloud.message", data },
    });
    return true;
  }, BACKGROUND_CONTEXT);
}

export type Watchable<Id> = {
  kept: { get: () => Watched | undefined; put: (watched: Watched) => void };
  /** Undefined while the agent rests or only waits. */
  work: () => Promise<Work<Id> | undefined>;
  /** Entries from `min` on, oldest first. */
  entriesFrom: (min: number) => AsyncIterable<Entry>;
  /** Entries newest first. */
  entriesBack: () => AsyncIterable<Entry>;
  ask: (context: Context, signal: AbortSignal) => Promise<string>;
  /** Tells the agent `text` at its next step, unless its run is over. */
  note: (text: string, first: number) => Promise<boolean>;
  stop: (calls: ReadonlyArray<Id>) => Promise<void>;
  onError: (error: unknown) => void;
};

type Finding = { kind: "stuck" | "hung"; reason: string };

export class Watchdog<Id extends string | number> {
  readonly #agent: Watchable<Id>;
  readonly #timing: WatchdogTiming;
  readonly #outputs = new Map<Id, { size: number; since: number }>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #looking: AbortController | undefined;

  constructor(agent: Watchable<Id>, timing: WatchdogTiming = WATCHDOG_TIMING) {
    this.#agent = agent;
    this.#timing = timing;
  }

  /** Looks every so often while the agent `isActive`. */
  watch(isActive: boolean): void {
    if (!isActive) {
      clearInterval(this.#timer);
      this.#timer = undefined;
      this.#looking?.abort();
      this.#outputs.clear();
    } else if (this.#timer === undefined) {
      this.#timer = setInterval(() => void this.look(), this.#timing.tickMs);
    }
  }

  /** When a running call was last seen to have printed something; undefined if it was not. */
  printedAt(id: Id): number | undefined {
    const output = this.#outputs.get(id);
    return output === undefined || output.size === 0 ? undefined : output.since;
  }

  async look(): Promise<void> {
    if (this.#looking !== undefined) {
      return;
    }
    const looking = new AbortController();
    this.#looking = looking;
    try {
      await this.#look(looking.signal);
    } catch (error) {
      if (!looking.signal.aborted) {
        this.#agent.onError(error);
      }
    } finally {
      this.#looking = undefined;
    }
  }

  async #look(signal: AbortSignal): Promise<void> {
    const work = await this.#agent.work();
    if (work === undefined) {
      return;
    }
    const watched = await this.#follow(work.first);
    this.#seeOutputs(work.running);
    const now = Date.now();
    const mayNudge =
      now - watched.startedAt >= this.#timing.minRunMs &&
      watched.callsSinceCheck >= MIN_CALLS &&
      watched.nudges < MAX_NUDGES;
    const observed = new Set(this.#blocking(work).map(({ id }) => id));
    const mayStop = !watched.interrupted && observed.size > 0;
    if (now - watched.checkedAt < this.#timing.checkIntervalMs || (!mayNudge && !mayStop)) {
      return;
    }
    let finding: Finding | undefined;
    try {
      const said = await this.#agent.ask(await this.#context(watched, work), signal);
      finding = parseFinding(said);
    } finally {
      const latest = this.#agent.kept.get();
      if (latest?.anchor === watched.anchor) {
        this.#agent.kept.put({ ...latest, checkedAt: Date.now(), callsSinceCheck: 0 });
      }
    }
    if (finding !== undefined && !signal.aborted) {
      await this.#act(finding, watched.anchor, mayNudge, observed);
    }
  }

  async #act(
    { kind, reason }: Finding,
    anchor: number,
    mayNudge: boolean,
    observed: ReadonlySet<Id>,
  ): Promise<void> {
    // The call may have returned, or a new message come, while the model answered.
    const work = await this.#agent.work();
    if (work === undefined) {
      return;
    }
    const watched = await this.#follow(work.first);
    if (watched.anchor !== anchor) {
      return;
    }
    const now = Date.now();
    const isCooling = now - watched.actedAt < this.#timing.cooldownMs;
    const blocking = this.#blocking(work).filter(({ id }) => observed.has(id));
    const isHung = kind === "hung" && blocking.length > 0;
    if (isHung ? watched.interrupted : isCooling || !mayNudge) {
      return;
    }
    if (isHung) {
      this.#agent.kept.put({ ...watched, actedAt: now, interrupted: true });
      const longest = now - Math.min(...blocking.map(({ startedAt }) => startedAt));
      const admitted = await this.#agent.note(
        stoppedNote(
          blocking.map(({ call }) => call),
          longest,
          reason,
        ),
        work.first,
      );
      if (admitted) {
        await this.#agent.stop(blocking.map(({ id }) => id));
      }
      return;
    }
    this.#agent.kept.put({ ...watched, actedAt: now, nudges: watched.nudges + 1 });
    await this.#agent.note(nudge(reason), work.first);
  }

  /** Reads on to the newest entry, and starts afresh at a new message or run. */
  async #follow(first: number): Promise<Watched> {
    const { kept } = this.#agent;
    const before = kept.get();
    let watched = before !== undefined && before.anchor >= first ? before : startedAt(first);
    for await (const entry of this.#agent.entriesFrom(watched.through + 1)) {
      const id = Number(entry.id);
      watched = isAsked(entry)
        ? startedAt(id)
        : {
            ...watched,
            through: id,
            callsSinceCheck: watched.callsSinceCheck + resultsIn(entry),
          };
    }
    if (watched !== before) {
      kept.put(watched);
    }
    return watched;
  }

  #seeOutputs(running: Work<Id>["running"]): void {
    const active = new Set(running.map(({ id }) => id));
    for (const id of this.#outputs.keys()) {
      if (!active.has(id)) {
        this.#outputs.delete(id);
      }
    }
    for (const { id, outputSize } of running) {
      if (this.#outputs.get(id)?.size !== outputSize) {
        this.#outputs.set(id, { size: outputSize, since: Date.now() });
      }
    }
  }

  #blocking({ running }: Work<Id>): Work<Id>["running"] {
    return running.filter(({ startedAt: at }) => Date.now() - at > this.#timing.longToolMs);
  }

  async #context(watched: Watched, work: Work<Id>): Promise<Context> {
    const sections: Array<string> = [];
    let size = 0;
    let isCut = false;
    let goal = "";
    for await (const entry of this.#agent.entriesBack()) {
      if (Number(entry.id) <= watched.anchor) {
        break;
      }
      const section = sectionOf(entry);
      size += section.length;
      if (size > MAX_TRANSCRIPT) {
        isCut = true;
        break;
      }
      if (section !== "") {
        sections.unshift(section);
      }
    }
    for await (const entry of this.#agent.entriesFrom(watched.anchor)) {
      goal = (entry.model ?? []).map(textOf).join("\n");
      break;
    }
    const now = Date.now();
    const live = work.running.map((call) => {
      const since = this.#outputs.get(call.id)?.since ?? now;
      const output = tail(call.output.trim(), MAX_RESULT);
      const quiet =
        output === "" ? "no output yet" : `no new output for at least ${minutes(now - since)}`;
      return [
        `${call.call}\n(running for ${minutes(now - call.startedAt)}, ${quiet})`,
        ...(output === "" ? [] : [`Latest output:\n${output}`]),
      ].join("\n");
    });
    const activity = [
      `The user's last message (the goal):\n${clip(goal, MAX_GOAL)}`,
      ...(isCut ? ["[… earlier steps left out …]"] : []),
      ...sections,
      live.length === 0
        ? work.partial === ""
          ? "The agent is currently working (between steps)."
          : `RIGHT NOW (in flight):\nAgent's reply so far (still streaming):\n${tail(work.partial, MAX_PARTIAL)}`
        : `RIGHT NOW (in flight):\nTools running right now (the agent is blocked until they return):\n${live.join("\n\n")}`,
    ].join("\n\n");
    // Keeps what the agent read from closing the tag it stands in.
    const quoted = activity.replaceAll("</activity", "&lt;/activity");
    const text = `Here is what the coding agent has been doing since the user's last message:\n\n<activity>\n${quoted}\n</activity>\n\n${QUESTION}`;
    return {
      systemPrompt: SYSTEM_PROMPT,
      messages: [{ role: "user", content: text, timestamp: now }],
    };
  }
}

function startedAt(anchor: number): Watched {
  const now = Date.now();
  return {
    anchor,
    through: anchor,
    startedAt: now,
    checkedAt: now,
    callsSinceCheck: 0,
    nudges: 0,
    interrupted: false,
    actedAt: 0,
  };
}

/** Whether a person or another agent asks something in `entry`, rather than a check, a schedule or this watchdog. */
function isAsked({ kind, data }: Entry): boolean {
  const source = isJsonObject(data) ? data["source"] : undefined;
  return (
    kind === "pi.user" ||
    kind === "pi.harness.input" ||
    (kind === "cloud.message" && (source === "user" || source === "agent"))
  );
}

function resultsIn({ model }: Entry): number {
  return (model ?? []).filter(({ role }) => role === "toolResult").length;
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) {
    return trimmed;
  }
  const prefixLength = Math.ceil(max * 0.6);
  const prefix = head(trimmed, prefixLength);
  const suffix = tail(trimmed, max - prefixLength);
  return `${prefix}\n[… ${trimmed.length - prefix.length - suffix.length} characters left out …]\n${suffix}`;
}

function textOf({ content }: Message): string {
  return typeof content === "string"
    ? content
    : content
        .flatMap((part) =>
          part.type === "text" ? [part.text] : part.type === "image" ? ["[an image]"] : [],
        )
        .join("\n");
}

/** A tool call in one line, its arguments shortened. */
export function callText({ name, arguments: given }: Pick<ToolCall, "name" | "arguments">): string {
  return `${name}: ${clip(JSON.stringify(given), MAX_ARGUMENTS)}`;
}

/** The watchdog needs just the labels from the single assistant entry named by a round's tasks. */
export function watchedCalls(read: (entry: number) => Promise<Pick<Entry, "model"> | undefined>) {
  let round: { entry: number; calls: Map<string, string> } | undefined;
  return async (entry: number, callId: string): Promise<string | undefined> => {
    if (round?.entry !== entry) {
      const message = (await read(entry))?.model?.find((part) => part.role === "assistant");
      const calls = new Map<string, string>();
      for (const part of message?.content ?? []) {
        // Pi resolves a repeated call ID to its first occurrence (pi-durable's readCall).
        if (part.type === "toolCall" && !calls.has(part.id)) {
          calls.set(part.id, callText(part));
        }
      }
      round = { entry, calls };
    }
    return round.calls.get(callId);
  };
}

function sectionOf(entry: Entry): string {
  if (entry.kind === "pi.compaction") {
    const summary = (entry.model ?? []).map(textOf).join("\n");
    return `(The agent's context was compacted here. Its own summary of what came before:\n${clip(summary, MAX_SUMMARY)})`;
  }
  return (entry.model ?? [])
    .flatMap((message) => {
      if (message.role === "assistant") {
        return spoken(message);
      }
      const text = textOf(message);
      return message.role === "toolResult"
        ? [
            `Result of ${message.toolName}${message.isError ? " (FAILED)" : ""}:\n${clip(text === "" ? "(no output)" : text, MAX_RESULT)}`,
          ]
        : [`Message to the agent:\n${clip(text, MAX_RESULT)}`];
    })
    .join("\n\n");
}

function spoken(message: AssistantMessage): Array<string> {
  const text = textOf(message);
  return [
    ...(text.trim() === "" ? [] : [`Agent said:\n${clip(text, MAX_SAID)}`]),
    ...message.content.flatMap((part) => {
      if (part.type !== "toolCall") {
        return [];
      }
      return [`Agent ran tool ${callText(part)}`];
    }),
  ];
}

export function parseFinding(text: string): Finding | undefined {
  const [, kind, reason = ""] = /^(STUCK|HUNG)\b[:\s]*([\s\S]*)/i.exec(text.trim()) ?? [];
  if (kind === undefined) {
    return undefined;
  }
  return kind.toUpperCase() === "HUNG"
    ? { kind: "hung", reason: reason.trim() || "the call looks hung" }
    : { kind: "stuck", reason: reason.trim() || "repeating the same actions without progress" };
}

function minutes(ms: number): string {
  return `${Math.round(ms / 6000) / 10} min`;
}

function nudge(reason: string): string {
  return `A friendly observer agent thinks you may be going in circles. It said: "${reason}"\nPause, consider the user's intent, and consider whether you should take a step back and change approach, fix the source of current friction directly to enable progress, or stay the course. Then proceed with your chosen course of action.`;
}

function stoppedNote(calls: ReadonlyArray<string>, blockedMs: number, reason: string): string {
  return `The watchdog interrupted you: you had been blocked for ${Math.round(blockedMs / 60_000)} min on:\n${calls.join("\n")}\nObserver: "${reason}"\nThe call was stopped. Check the state it left behind, then choose a new approach: retry with a timeout, run it in the background, or change course toward the owner's goal.`;
}
