import { expect, it } from "vite-plus/test";
import { filesOf, sharedParts, withoutWork } from "../src/shared-chat.ts";
import type { SharedChat } from "../src/shared-chat.ts";
import { sharedRequest, sharedUrl } from "../src/shared-links.ts";
import { sharedPage } from "../src/shared-page.ts";
import type { TimelineEntry, TimelinePart } from "../src/timeline.ts";

const SECRET = "hunter2";
const call = (callId: string, name: string, args = {}): TimelinePart => ({
  type: "tool_call",
  callId,
  name,
  arguments: { command: SECRET, ...args },
});
const result = (callId: string, name: string, text: string, isError = false): TimelinePart => ({
  type: "tool_result",
  callId,
  name,
  text,
  isError,
  images: [0],
});
const entry = (
  id: number,
  role: TimelineEntry["role"],
  parts: Array<TimelinePart>,
  more: Partial<TimelineEntry> = {},
): TimelineEntry => ({ id, role, parts, at: id * 60_000, ...more });
const text = (words: string): TimelinePart => ({ type: "text", text: words });
const uploaded = (name: string, type: string, id: string) =>
  `Uploaded file "${name}" (9 bytes, ${type}). fileId=${id}`;

const CHAT: ReadonlyArray<TimelineEntry> = [
  entry(1, "user", [text("Find us a table <b>tonight</b>")], { source: "user", author: "ada" }),
  entry(2, "assistant", [
    { type: "thinking", text: SECRET },
    call("a", "bash"),
    call("b", "send_file", { note: "The room" }),
    call("c", "send_file", { path: SECRET }),
  ]),
  entry(3, "tool", [result("a", "bash", SECRET)]),
  entry(4, "tool", [result("b", "send_file", uploaded("room.png", "image/png", "room"))]),
  entry(5, "tool", [result("c", "send_file", `No such file: ${SECRET}`, true)]),
  entry(6, "assistant", [], { error: SECRET }),
  entry(7, "assistant", [text("Booked for **two**.")]),
  entry(8, "user", [text(`[source=agent author="x" requester=other]\n${SECRET}`)], {
    source: "agent",
    author: "helper",
  }),
  entry(9, "assistant", [text(`For the helper: ${SECRET}`)]),
  entry(10, "user", [text(SECRET)], { source: "webhook", author: "GitHub" }),
  entry(11, "assistant", [text("NO_REPLY")]),
  entry(12, "user", [text(SECRET)], { source: "withdrawn", author: "ada" }),
  entry(13, "summary", [text(SECRET)]),
  entry(14, "user", [text("Which one?\n→ The corner\n\nThanks")], {
    source: "user",
    author: "ada",
  }),
];

it("shares what people and the agent said and showed, and nothing of the work in between", () => {
  const parts = sharedParts(CHAT.map(withoutWork), new Map());
  expect(JSON.stringify(parts)).not.toContain(SECRET);
  expect(parts).toMatchObject([
    { kind: "said", text: "Find us a table <b>tonight</b>" },
    { kind: "worked", ms: 360_000 },
    { kind: "file", file: { id: "room", note: "The room" } },
    { kind: "answer", text: "Booked for **two**." },
    {
      kind: "said",
      text: "Thanks",
      answered: [{ question: "Which one?", answer: "The corner" }],
    },
  ]);
  expect(filesOf(parts)).toEqual(["room"]);
  expect(JSON.stringify(CHAT.map(withoutWork).slice(0, 7))).not.toContain(SECRET);
});

it("draws names and messages as text, and only files it was given", async () => {
  const evil = '"><script>alert(1)</script>';
  const file = { id: "gone", name: evil, contentType: "image/png", size: 1 };
  const chat: SharedChat = {
    owner: "ada",
    agent: "one",
    title: evil,
    at: 0,
    parts: [
      { kind: "said", text: evil, from: evil, answered: [], files: [file], pictures: [] },
      { kind: "file", file },
      {
        kind: "file",
        file: { id: "kept", name: evil, contentType: "text/html", size: 1, note: evil },
      },
    ],
    files: {
      kept: { id: "kept", name: evil, contentType: "text/html", size: 1, r2Key: SECRET },
    },
    maps: {},
  };
  const answer = sharedPage(chat, {
    origin: "https://x.example",
    base: "/s/t",
    markdown: String,
  });
  const page = await answer.text();
  expect(page).not.toContain("<script>alert");
  expect(page).not.toContain("/files/gone");
  expect(page).toContain("/s/t/files/kept?as=page");
  expect(page).not.toContain(SECRET);
  expect(answer.headers.get("content-security-policy")).toMatch(/script-src 'sha256-[^']+';/);
});

it("finds shared chats on their own host with a portals domain, and under /s/ without", () => {
  const token = "a".repeat(22);
  for (const [origin, domain] of [
    ["https://worker.example.dev", ""],
    ["https://worker.example.dev", "Portals.dev"],
  ] as const) {
    const url = sharedUrl(token, origin, domain);
    expect(sharedRequest(new URL(`${url}/files/one`), domain)).toMatchObject({
      token,
      rest: "/files/one",
    });
  }
  expect(sharedRequest(new URL("https://agents.example/settings"), "portals.dev")).toBeUndefined();
  expect(sharedRequest(new URL("https://one-3000.portals.dev/x"), "portals.dev")).toBeUndefined();
});
