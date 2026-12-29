import type { Context } from "@earendil-works/pi-ai";
import { imageMark, fileMark } from "./image-marks.ts";
import type { AgentRecord, AgentSettings, FileRef } from "./protocol.ts";
import { answerContext, parseAnswer, parseSorting, sortContext, whole } from "./sorting.ts";
import type { AskedThread, Part, SortedThread } from "./sorting.ts";

/** What someone said without choosing where it goes, and what new agents it needs start with. */
export type Said = {
  /** The same for each try. */
  key: string;
  text: string;
  files: Array<FileRef>;
  model: string;
  modes: AgentSettings;
};

/** Where one thing they said went. */
export type SentPart = {
  words: string;
  files: number;
  agent?: { id: string; name: string };
  isNew: boolean;
  isTakenBack: boolean;
  /** It asked about their threads, which this answers from those in `about`. */
  answer?: { text: string; about: Array<string> };
};

export type Goal = { kind: "thread"; id: string } | { kind: "new" } | { kind: "none" };

/** What `Control` keeps of what was said, so that a second try or a change of mind finds it. */
export type KeptSaying = {
  said: Said;
  parts: Array<Part>;
  sent: Array<SentPart & { moves: number }>;
};

/** What saying something needs of the rest of the Worker. */
export type Threads = {
  mine: () => Promise<Array<AgentRecord>>;
  projects: () => Promise<Array<{ id: string; name: string }>>;
  /** What the model answers; undefined when none could be asked. */
  ask: (context: Context, picked: string) => Promise<string | undefined>;
  lastAnswer: (id: string) => Promise<string | undefined>;
  start: (of: {
    requestId: string;
    task: string;
    name?: string;
    project?: string;
    files: Array<FileRef>;
    said: Said;
  }) => Promise<{ id: string; name: string }>;
  send: (id: string, of: { id: string; text: string; files: Array<FileRef> }) => Promise<void>;
  /** Stops an agent that was started by mistake and puts it away. */
  putAway: (id: string) => Promise<void>;
  kept: (key: string) => Promise<KeptSaying | undefined>;
  /** Keeps `saying` unless there is one under its key, and gives the one there is. */
  keep: (saying: KeptSaying) => Promise<KeptSaying>;
  change: (saying: KeptSaying) => Promise<void>;
};

const COULD_NOT_ANSWER = "I couldn’t find that out just now.";

const isOpen = ({ archivedAt, parentId, access }: AgentRecord): boolean =>
  archivedAt === undefined && parentId === undefined && access === undefined;

const threadOf = ({ id, name, project, task, activity }: AgentRecord): SortedThread => ({
  id,
  name,
  task,
  ...(project !== undefined && { project: project.name }),
  ...(activity !== undefined && { line: activity }),
});

const agoOf = (at: number, now: number): string => {
  const minutes = Math.round((now - at) / 60_000);
  return minutes < 60
    ? `${minutes} minutes ago`
    : minutes < 48 * 60
      ? `${Math.round(minutes / 60)} hours ago`
      : `${Math.round(minutes / 60 / 24)} days ago`;
};

function stateOf({ status, needsYou, unread, updatedAt }: AgentRecord, now: number): string {
  const since = agoOf(updatedAt, now);
  switch (needsYou) {
    case "approval":
      return `waits for their approval since ${since}`;
    case "question":
      return `waits for their answer since ${since}`;
    case "failure":
      return `stopped with an error ${since}`;
    case undefined:
      return status === "running"
        ? "working now"
        : `finished ${since}${unread === true ? ", not read yet" : ""}`;
  }
}

const marksOf = (files: ReadonlyArray<FileRef>): Array<string> => {
  let pictures = 0;
  return files.map(({ name, contentType }) => {
    if (contentType.startsWith("image/")) {
      pictures += 1;
      return imageMark(pictures);
    }
    return fileMark(name);
  });
};

async function sorted(said: Said, threads: Threads): Promise<Array<Part>> {
  const marks = marksOf(said.files);
  const [mine, projects] = await Promise.all([threads.mine(), threads.projects()]);
  const open = mine.filter(isOpen).map(threadOf);
  const names = projects.map(({ name }) => name);
  const answer = await threads.ask(sortContext(said.text, marks, open, names), said.model);
  return (
    (answer === undefined ? undefined : parseSorting(answer, said.text, marks, open, names)) ??
    whole(said.text, marks)
  );
}

async function answered(
  question: string,
  about: ReadonlyArray<string>,
  picked: string,
  threads: Threads,
): Promise<{ text: string; about: Array<string> }> {
  const now = Date.now();
  const asked = await Promise.all(
    (await threads.mine()).filter(isOpen).map(async (record): Promise<AskedThread> => {
      const said = about.includes(record.id)
        ? await threads.lastAnswer(record.id).catch(() => undefined)
        : undefined;
      return {
        ...threadOf(record),
        state: stateOf(record, now),
        ...(said !== undefined && { said }),
      };
    }),
  );
  const answer = await threads.ask(answerContext(question, asked), picked);
  return (
    (answer === undefined ? undefined : parseAnswer(answer, asked)) ?? {
      text: COULD_NOT_ANSWER,
      about: [...about],
    }
  );
}

const filesOf = (said: Said, part: Part) => part.files.flatMap((at) => said.files[at] ?? []);

/** Sends `part` where `goal` says, in a way that a second try with the same `requestId` does not repeat. */
async function sendTo(
  goal: Goal | Extract<Part["to"], { kind: "new" }>,
  part: Part,
  requestId: string,
  said: Said,
  threads: Threads,
): Promise<Pick<SentPart, "agent" | "isNew" | "isTakenBack">> {
  if (goal.kind === "none") {
    return { isNew: false, isTakenBack: true };
  }
  const files = filesOf(said, part);
  if (goal.kind === "thread") {
    const record = (await threads.mine()).find(({ id }) => id === goal.id);
    if (record !== undefined) {
      await threads.send(goal.id, { id: requestId, text: part.words, files });
      return { agent: { id: record.id, name: record.name }, isNew: false, isTakenBack: false };
    }
  }
  const { name, project } = "name" in goal || "project" in goal ? goal : {};
  const projectId =
    project === undefined
      ? undefined
      : (await threads.projects()).find((one) => one.name === project)?.id;
  const agent = await threads.start({
    requestId,
    task: part.words,
    files,
    said,
    ...(name !== undefined && { name }),
    ...(projectId !== undefined && { project: projectId }),
  });
  return { agent, isNew: true, isTakenBack: false };
}

const shownOf = ({ sent }: KeptSaying): Array<SentPart> =>
  sent.map(({ moves: _moves, ...part }) => part);

/** Sends each thing they said to the thread it belongs to, or to a new one, and answers what they ask about their threads. */
export async function say(said: Said, threads: Threads): Promise<Array<SentPart>> {
  const kept =
    (await threads.kept(said.key)) ??
    (await threads.keep({ said, parts: await sorted(said, threads), sent: [] }));
  if (kept.sent.length > 0) {
    return shownOf(kept);
  }
  const sent = await Promise.all(
    kept.parts.map(async (part, at) => {
      const shown = { words: part.words, files: part.files.length, moves: 0 };
      return part.to.kind === "ask"
        ? {
            ...shown,
            isNew: false,
            isTakenBack: false,
            answer: await answered(part.words, part.to.about, said.model, threads),
          }
        : { ...shown, ...(await sendTo(part.to, part, `${said.key}:${at}`, kept.said, threads)) };
    }),
  );
  const saying = { ...kept, sent };
  await threads.change(saying);
  return shownOf(saying);
}

/**
 * Sends the thing at `at` elsewhere, or nowhere, from where it went by mistake. `from` is the agent they saw it at: a
 * second try finds it gone from there, and changes nothing.
 */
export async function sendElsewhere(
  key: string,
  at: number,
  goal: Goal,
  from: string | undefined,
  threads: Threads,
): Promise<Array<SentPart> | undefined> {
  const kept = await threads.kept(key);
  const part = kept?.parts[at];
  const was = kept?.sent[at];
  if (kept === undefined || part === undefined || was === undefined) {
    return undefined;
  }
  if (was.agent?.id !== from) {
    return shownOf(kept);
  }
  const moves = was.moves + 1;
  const requestId = `${key}:${at}:${moves}`;
  const to = goal.kind === "new" && part.to.kind === "new" ? part.to : goal;
  const { answer: _answer, agent: _agent, ...shown } = was;
  const now = { ...shown, moves, ...(await sendTo(to, part, requestId, kept.said, threads)) };
  if (was.agent !== undefined) {
    await (was.isNew
      ? threads.putAway(was.agent.id)
      : threads.send(was.agent.id, {
          id: `${requestId}:back`,
          text: `This was meant for another thread, so leave it out: “${part.words}”`,
          files: [],
        }));
  }
  const saying = { ...kept, sent: kept.sent.map((one, index) => (index === at ? now : one)) };
  await threads.change(saying);
  return shownOf(saying);
}
