import { describe, expect, it } from "vite-plus/test";
import {
  answersIn,
  choicesIn,
  questionsIn,
  REPLY_WINDOW_MS,
  replyTo,
  SILENCE_MS,
  trackRecord,
} from "../src/decisions.ts";
import { labelsIn, readerContext } from "../src/decision-reader.ts";
import type { DecisionToRead } from "../src/decisions.ts";
import { settle } from "../src/asks.ts";
import type { Ask } from "../src/asks.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { parseJsonObject } from "../src/parse.ts";
import type { AgentRecord } from "../src/protocol.ts";
import { rowsOf, SessionStore } from "../src/sessions.ts";
import { nodeSql } from "./node-sql.ts";

const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const wrote = (id: number, at: number, text: string) => ({
  id,
  kind: "cloud.message",
  data: { source: "user", author: "ada" },
  model: [{ role: "user" as const, content: text, timestamp: at }],
});

const said = (
  id: number,
  at: number,
  text: string,
  asks?: { call: string; questions: Array<JsonObject> },
) => ({
  id,
  kind: "pi.assistant",
  model: [
    {
      role: "assistant" as const,
      content: [
        { type: "text" as const, text },
        ...(asks === undefined
          ? []
          : [
              {
                type: "toolCall" as const,
                id: asks.call,
                name: "ask_owner",
                arguments: { questions: asks.questions },
              },
            ]),
      ],
      api: "anthropic-messages" as const,
      provider: "anthropic",
      model: "claude",
      usage,
      stopReason: asks === undefined ? ("stop" as const) : ("toolUse" as const),
      timestamp: at,
    },
  ],
});

const asked = (id: number, at: number, call: string, text = "Asked: 1 open now.") => ({
  id,
  kind: "pi.tool",
  model: [
    {
      role: "toolResult" as const,
      toolCallId: call,
      toolName: "ask_owner",
      content: [{ type: "text" as const, text }],
      isError: !text.startsWith("Asked"),
      timestamp: at,
    },
  ],
});

const agent = (id: string, parentId?: string): AgentRecord => ({
  id,
  owner: "ada",
  requester: "ada",
  name: `Agent ${id}`,
  task: "Count files",
  model: "anthropic/claude",
  createdAt: 0,
  status: "idle",
  sandbox: true,
  pendingApprovals: 0,
  usageInput: 0,
  usageOutput: 0,
  usageCost: 0,
  updatedAt: 1,
  ...(parentId !== undefined && { parentId }),
});

type Entries = Parameters<typeof rowsOf>[0];

function storeOf(entries: Entries, agents = [agent("a")]) {
  const sql = nodeSql();
  const store = new SessionStore(sql);
  store.setAgents(agents);
  const add = (more: Entries, id = "a") =>
    store.add(id, { ...rowsOf(more), through: Math.max(...more.map((one) => one.id)) }, 1);
  if (entries.length > 0) {
    add(entries);
  }
  const rows = () =>
    sql
      .exec<{
        way: string;
        text: string;
        reply: string | null;
        verdict: string | null;
        answer: string | null;
        closed: number;
      }>("SELECT way, text, reply, verdict, answer, closed FROM decisions ORDER BY entry, id")
      .toArray();
  return { sql, store, add, rows };
}

const release = {
  question: "Release the new page?",
  pick: "Release it",
  options: [{ label: "Release it" }, { label: "Change something first" }],
};

const ask = (question: string, id = question): Ask => ({ id, question, options: [], at: 0 });

describe("what an ask_owner call asks", () => {
  it("leaves out what only the owner's hands can do", () => {
    expect(
      questionsIn(
        JSON.stringify({
          questions: [
            release,
            { question: "Add the key?", secret: { name: "KEY", kind: "env" } },
            { question: "Which name?" },
          ],
        }),
      ),
    ).toEqual([
      {
        question: release.question,
        pick: "Release it",
        options: ["Release it", "Change something first"],
      },
      { question: "Which name?", options: [] },
    ]);
    expect(questionsIn("not json")).toEqual([]);
  });
});

describe("answers in the message that settles questions", () => {
  it("reads each answer as asks.ts writes it, also one of several lines", () => {
    const open = [
      ask("Release the new page?"),
      ask("Which name?\nIt shows in the list."),
      ask("Later?"),
    ];
    const sent = settle(open, [
      { id: open[0]?.id ?? "", text: "Release it" },
      { id: open[1]?.id ?? "", text: "scrub-traces\n\nand keep the old one" },
    ]);
    const { answers, skipped } = answersIn(
      open.map(({ question }) => question),
      sent?.text ?? "",
    );
    expect([...answers]).toEqual([
      ["Release the new page?", "Release it"],
      ["Which name?\nIt shows in the list.", "scrub-traces\n\nand keep the old one"],
    ]);
    expect(skipped).toEqual([]);
  });

  it("knows a skipped question from an unanswered one", () => {
    const { answers, skipped } = answersIn(
      ["Skip downloads?", "Switch to a train?", "Third?"],
      "Skip downloads?\n→ Yes\n\nSkipped without an answer: Switch to a train?",
    );
    expect([...answers.keys()]).toEqual(["Skip downloads?"]);
    expect(answers.get("Skip downloads?")).toBe("Yes");
    expect(skipped).toEqual(["Switch to a train?"]);
  });

  it("finds none in a message that only quotes a question", () => {
    expect(
      answersIn(["Release the new page?"], "why ask Release the new page? at all").answers.size,
    ).toBe(0);
  });
});

describe("what an answer says of the recommended option", () => {
  const question = { pick: "Release it", options: ["Release it", "Change something first"] };
  it("tells the pick, another option and the owner's own words apart", () => {
    expect(replyTo(question, "Release it")).toEqual({ reply: "pick", verdict: "stood" });
    expect(replyTo(question, "release it, but after lunch")).toEqual({
      reply: "pick",
      verdict: "stood",
    });
    expect(replyTo(question, "Change something first")).toEqual({
      reply: "other",
      verdict: "changed",
    });
    expect(replyTo(question, "what would it change?")).toEqual({ reply: "words" });
    expect(replyTo({ options: ["Yes", "No"] }, "No")).toEqual({ reply: "other" });
  });
});

describe("what an answer chose for its owner", () => {
  it("takes each item of the list, and a sentence as one", () => {
    expect(
      choicesIn(
        "Done.\n\n**Chose for you:**\n- Released it without asking.\n- Kept the old icon,\n  as nobody objected.\n\n**Checked:**\n- the tests",
      ),
    ).toEqual(["Released it without asking.", "Kept the old icon,\n  as nobody objected."]);
    expect(choicesIn("Done.\n\n**Chose for you:** I released it.\n\n**Checked:** tests")).toEqual([
      "I released it.",
    ]);
    expect(choicesIn("Done, nothing chosen.")).toEqual([]);
  });
});

describe("the record of decisions", () => {
  it("keeps a question with how it was answered", () => {
    const { rows, add } = storeOf([
      said(1, 10, "", { call: "c1", questions: [release, { question: "Which name?" }] }),
      asked(2, 11, "c1"),
    ]);
    expect(rows().map(({ reply, closed }) => [reply, closed])).toEqual([
      [null, 0],
      [null, 0],
    ]);
    add([wrote(3, 20, "Release the new page?\n→ Release it\n\nNot answered yet: Which name?")]);
    expect(rows()).toEqual([
      {
        way: "question",
        text: release.question,
        reply: "pick",
        verdict: "stood",
        answer: "Release it",
        closed: 1,
      },
      { way: "question", text: "Which name?", reply: null, verdict: null, answer: null, closed: 0 },
    ]);
    add([wrote(4, 30, "call it scrub-traces and move on")]);
    expect(rows()[1]).toMatchObject({ reply: "wrote", verdict: null, closed: 1 });
  });

  it("does not keep a question the tool refused", () => {
    const { rows } = storeOf([
      said(1, 10, "", { call: "c1", questions: [release] }),
      asked(2, 11, "c1", "why is longer than 300 characters. Nothing was asked."),
    ]);
    expect(rows()).toEqual([]);
  });

  it("marks questions replaced by a later call, and keeps one asked again as a new one", () => {
    const { rows } = storeOf([
      said(1, 10, "", { call: "c1", questions: [release] }),
      asked(2, 11, "c1"),
      said(3, 12, "", { call: "c2", questions: [{ ...release, question: "Release both pages?" }] }),
      asked(4, 13, "c2"),
      wrote(5, 20, "Release both pages?\n→ Change something first"),
    ]);
    expect(rows().map(({ text, reply, verdict }) => [text, reply, verdict])).toEqual([
      [release.question, "replaced", null],
      ["Release both pages?", "other", "changed"],
    ]);
  });

  it("keeps what an agent chose alone, with what its owner wrote next", () => {
    const { rows, add, store } = storeOf([
      said(1, 10, "Done.\n\n**Chose for you:**\n- Released it.\n- Capped waits at 60 minutes."),
    ]);
    expect(rows().map(({ way, reply }) => [way, reply])).toEqual([
      ["alone", null],
      ["alone", null],
    ]);
    add([wrote(2, 20, "why is that a limit")]);
    expect(
      rows().map(({ reply, verdict, answer, closed }) => [reply, verdict, answer, closed]),
    ).toEqual([
      ["wrote", null, "why is that a limit", 0],
      ["wrote", null, "why is that a limit", 0],
    ]);
    store.decisions.settle(20 + REPLY_WINDOW_MS + 1);
    expect(rows().every(({ closed }) => closed === 1)).toBe(true);
    expect(store.decisions.unread(10).map(({ needsVerdict }) => needsVerdict)).toEqual([
      true,
      true,
    ]);
  });

  it("takes a choice nobody wrote about to have stood, at the next answer or after two days", () => {
    const { rows, add, store } = storeOf([
      said(1, 10, "Done.\n\n**Chose for you:**\n- Released it."),
      said(2, 20, "Live now.\n\n**Chose for you:**\n- Released it.\n- Archived the helper."),
    ]);
    expect(rows().map(({ text, reply }) => [text, reply])).toEqual([
      ["Released it.", null],
      ["Archived the helper.", null],
    ]);
    add([said(3, 30, "Later.\n\n**Chose for you:**\n- Named it Scheduled.")]);
    expect(rows().map(({ reply, verdict }) => [reply, verdict])).toEqual([
      ["silence", "stood"],
      ["silence", "stood"],
      [null, null],
    ]);
    store.decisions.settle(30 + SILENCE_MS + 1);
    expect(rows()[2]).toMatchObject({ reply: "silence", verdict: "stood", closed: 1 });
  });

  it("leaves an answer by a button out of what was written about a choice", () => {
    const { rows } = storeOf([
      said(1, 10, "Done.\n\n**Chose for you:**\n- Released it."),
      said(2, 11, "", { call: "c1", questions: [release] }),
      asked(3, 12, "c1"),
      wrote(4, 20, "Release the new page?\n→ Release it"),
    ]);
    expect(rows().find(({ way }) => way === "alone")).toMatchObject({ reply: null, closed: 0 });
  });

  it("does not keep the choices of an agent that another agent reads", () => {
    const { rows, add } = storeOf([], [agent("a"), agent("b", "a")]);
    add([said(1, 10, "Done.\n\n**Chose for you:**\n- Released it.")], "b");
    expect(rows()).toEqual([]);
  });

  it("takes in the transcripts copied before it existed", () => {
    const { sql, store, rows } = storeOf([
      said(1, 10, "", { call: "c1", questions: [release] }),
      asked(2, 11, "c1"),
      wrote(3, 20, "Release the new page?\n→ Release it"),
    ]);
    sql.exec("DELETE FROM decisions");
    sql.exec("UPDATE sync SET decisions_through = NULL");
    expect(store.withoutDecisions(5)).toEqual(["a"]);
    store.takeDecisions("a");
    expect(store.withoutDecisions(5)).toEqual([]);
    expect(rows()).toHaveLength(1);
    store.takeDecisions("a");
    expect(rows()).toHaveLength(1);
  });

  it("keeps approvals with what became of the call, and reads them once", () => {
    const { store, rows } = storeOf([]);
    const card = {
      agentId: "a",
      key: "k".repeat(64),
      tool: "gmail__send_message",
      text: "Ask the archive",
      at: 5,
    };
    store.decisions.addApprovals([
      { ...card, outcome: "refused", decidedAt: 9, reason: "say happy new year" },
      { ...card, key: "j".repeat(64), outcome: "approved", decidedAt: 8 },
    ]);
    store.decisions.addApprovals([
      { ...card, outcome: "refused", decidedAt: 9, reason: "say happy new year" },
    ]);
    expect(rows().map(({ way, reply, verdict, answer }) => [way, reply, verdict, answer])).toEqual([
      ["approval", "approved", "stood", null],
      ["approval", "refused", "changed", "say happy new year"],
    ]);
    expect(store.decisions.approvalsThrough()).toBe(5);
    const unread = store.decisions.unread(10);
    expect(unread.map(({ needsVerdict }) => needsVerdict)).toEqual([false, false]);
    store.decisions.label(
      unread.map(({ id }) => ({ id, kind: "outside" })),
      "test/model",
    );
    expect(store.decisions.unread(10)).toEqual([]);
    expect(store.decisions.oldestUnread()).toBeUndefined();
  });
});

describe("what a new agent is told of earlier decisions", () => {
  it("counts each kind by how it reached the owner", () => {
    const { store, add } = storeOf([
      said(1, 10, "", { call: "c1", questions: [release] }),
      asked(2, 11, "c1"),
      wrote(3, 20, "Release the new page?\n→ Release it"),
      said(4, 30, "Done.\n\n**Chose for you:**\n- Released it."),
    ]);
    add([said(5, 40, "Again.\n\n**Chose for you:**\n- Released the fix.")]);
    store.decisions.label(
      store.decisions.unread(10).map(({ id }) => ({ id, kind: "release" })),
      "test/model",
    );
    const text = trackRecord(store.decisions.tally(0));
    expect(text).toContain(
      "- Releasing or deploying: asked once with a recommendation: 1 taken as it was, 0 changed, 0 came back as a question; decided without asking once: 0 objected to.",
    );
    expect(trackRecord(store.decisions.tally(50))).toBeUndefined();
    expect(trackRecord([])).toBeUndefined();
  });
});

describe("a model's reading of decisions", () => {
  const items: Array<DecisionToRead> = [
    {
      id: "q",
      way: "question",
      text: "Release the new page?",
      pick: "Release it",
      answer: "what would it change?",
      needsVerdict: true,
    },
    {
      id: "c",
      way: "alone",
      text: "Released it.",
      pick: null,
      answer: null,
      needsVerdict: false,
    },
    {
      id: "a",
      way: "approval",
      text: "gmail__send_message: Ask the archive",
      pick: null,
      answer: null,
      needsVerdict: false,
    },
  ];

  it("shows each decision on a line, and asks for a verdict only where words must be read", () => {
    const { messages } = readerContext(items);
    const [message] = messages;
    const lines = typeof message?.content === "string" ? message.content.split("\n") : [];
    expect(lines.map((line) => parseJsonObject(line))).toEqual([
      {
        n: 1,
        way: "question",
        text: "Release the new page?",
        recommended: "Release it",
        answer: "what would it change?",
        verdict: "?",
      },
      { n: 2, way: "alone", text: "Released it." },
      { n: 3, way: "approval", text: "gmail__send_message: Ask the archive" },
    ]);
  });

  it("takes the lines it can use and leaves the rest unread", () => {
    expect(
      labelsIn(
        "Here they are:\n1 release questioned\n2. release -\n3 correspondence -\n4 build stood",
        items,
      ),
    ).toEqual([
      { id: "q", kind: "release", verdict: "questioned" },
      { id: "c", kind: "release" },
    ]);
    expect(labelsIn("1 release -", items)).toEqual([]);
    expect(labelsIn("2 release stood", items)).toEqual([{ id: "c", kind: "release" }]);
  });
});
