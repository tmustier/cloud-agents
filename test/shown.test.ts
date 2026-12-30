import { describe, expect, it } from "vite-plus/test";
import { rowsOf, withTurns } from "../clients/pi-roam/shared/chat-model.ts";
import type { Made } from "../clients/pi-roam/shared/chat-model.ts";
import type { AgentAsk } from "../clients/pi-roam/shared/agent-row.ts";
import { formatShown } from "../src/asks.ts";
import type { Ask } from "../src/asks.ts";
import { IDLE } from "../src/timeline.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import { askedNow, firstOf, leavesOf, previewRows, shownFor, withWords } from "../web/shown.ts";

const file = (id: string, contentType = "image/png") => ({
  id,
  name: `${id}.png`,
  contentType,
  size: 1,
});

const ASK: Ask & AgentAsk = {
  id: "1",
  question: "Which?",
  options: [
    { label: "Tabs", shows: file("tabs") },
    { label: "Tabs, but small", shows: file("small") },
    { label: "Neither" },
  ],
  pick: "Neither",
  at: 1,
};

describe("what a question shows", () => {
  it("starts at the agent's pick, and shares a page that neighbours show", () => {
    expect(firstOf(ASK)).toBe(2);
    expect(firstOf({ options: ASK.options })).toBe(0);
    const page = file("page", "text/html");
    expect(
      leavesOf([{ label: "A", shows: page }, { label: "B", shows: page }, { label: "C" }]).map(
        ({ at }) => at,
      ),
    ).toEqual([[0, 1], [2]]);
  });

  it("finds what an answer chose, also with more words", () => {
    const asked = {
      question: "Which?",
      options: [
        { label: "Tabs", shows: file("tabs") },
        { label: "Tabs, but small", shows: file("small") },
      ],
    };
    expect(shownFor(asked, "Tabs")?.file.id).toBe("tabs");
    expect(shownFor(asked, "Tabs, but small")?.file.id).toBe("small");
    expect(shownFor(asked, withWords("Tabs", "but larger"))?.file.id).toBe("tabs");
    expect(shownFor(asked, "Something else")).toBeUndefined();
    expect(shownFor({ ...asked, shows: file("all") }, "Something else")?.file.id).toBe("all");
  });

  it("joins an option and the words about it, also when they name it again", () => {
    expect(withWords("Tasmania", " but no Hobart ")).toBe("Tasmania, but no Hobart");
    expect(withWords("Tasmania", "no Hobart")).toBe("Tasmania, but no Hobart");
    expect(withWords("Tasmania", "Tasmania, but no Hobart")).toBe("Tasmania, but no Hobart");
    expect(withWords("Tasmania", "tasmania but no Hobart")).toBe("Tasmania, but no Hobart");
    expect(withWords("Tasmania", "Tasmania. No Hobart")).toBe("Tasmania. No Hobart");
    expect(withWords("Tasmania", "Tasmania")).toBe("Tasmania");
    expect(withWords("No", "nobody asked")).toBe("No, but nobody asked");
    expect(withWords("No", "")).toBe("No");
  });

  it("stays in the chat once the question is closed", () => {
    const entries: Array<TimelineEntry> = [
      { id: 1, role: "user", source: "user", parts: [{ type: "text", text: "Go" }], at: 1 },
      {
        id: 2,
        role: "assistant",
        parts: [{ type: "tool_call", callId: "c", name: "ask_owner", arguments: {} }],
        at: 2,
      },
      {
        id: 3,
        role: "tool",
        parts: [
          {
            type: "tool_result",
            callId: "c",
            name: "ask_owner",
            text: ["Asked: 1 open now.", ...formatShown([ASK])].join("\n"),
            isError: false,
          },
        ],
        at: 3,
      },
      { id: 4, role: "assistant", parts: [{ type: "text", text: "Done." }], at: 4 },
    ];
    const rows = withTurns(rowsOf(entries, IDLE, new Map()), false);
    expect(rows.flatMap((row) => (row.kind === "made" ? row.asked : []))).toMatchObject([
      { question: "Which?", options: [{ label: "Tabs" }, { label: "Tabs, but small" }] },
    ]);
    const open = askedNow(rows, [ASK]);
    expect([...open.elsewhere].map((one) => one.question)).toEqual(["Which?"]);
    expect([...open.files]).toEqual(["tabs", "small"]);
  });
});

it("leaves each open view and live page in place when results from different steps fold together", () => {
  const native = file("map", "application/vnd.cloud-agents.map+json");
  const text = file("text", "application/vnd.cloud-agents.file+json");
  const page = file("page", "text/html");
  const other = file("ordinary");
  const made: Made = {
    kind: "made",
    key: "made-after-1",
    files: [native],
    pictures: [],
    changes: [],
    agents: [],
    asked: [],
  };
  const another = {
    ...made,
    key: "made-after-3",
    files: [page, other, text],
    agents: [{ name: "Look", callId: "second" }],
  };
  const open = [...previewRows(made), ...previewRows(another)];
  const closed = previewRows({ ...another, key: "made-turn-1", files: [native, ...another.files] });
  expect(closed.flatMap((row) => row.files)).toEqual([other, native, text, page]);
  expect(closed.flatMap((row) => row.agents)).toEqual(another.agents);
  expect(new Set(closed.map((row) => row.key)).size).toBe(closed.length);
  for (const view of [native, text, page]) {
    const previous = open.find((row) => row.files.includes(view));
    expect(previous?.files).toEqual([view]);
    expect(closed.find((row) => row.files.includes(view))?.key).toBe(previous?.key);
  }
});
