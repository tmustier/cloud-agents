import { expect, it, vi } from "vite-plus/test";
import { sinceAsked } from "../src/since-asked.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import type { SinceAsked } from "../src/since-asked.ts";
import { api } from "../web/api.ts";
import { briefOf, briefNow, readSinceAsked } from "../web/since-asked.ts";

type Part = TimelineEntry["parts"][number];

const entry = (id: number, role: TimelineEntry["role"], parts: Array<Part>, source?: string) => ({
  id,
  role,
  parts,
  at: id * 1000,
  ...(source !== undefined && { source }),
});
const text = (words: string): Part => ({ type: "text", text: words });
const asks = (id: number, words: string, source = "user") =>
  entry(id, "user", [text(words)], source);
const says = (id: number, words: string) => entry(id, "assistant", [text(words)]);
const from = (name: string, words: string) =>
  `[source=agent author=${name} requester=${name}]\n\n${words}`;
const does = (id: number, name: string, output: string) => [
  entry(id, "assistant", [
    text("On it."),
    { type: "tool_call", callId: `c${id}`, name, arguments: {} },
  ]),
  entry(id + 1, "tool", [
    { type: "tool_result", callId: `c${id}`, name, text: output, isError: false },
  ]),
];
const sends = (id: number, file: string) =>
  does(id, "send_file", `Uploaded file "${file}" (9 bytes, image/png). fileId=${file}-id`);

const file = (name: string) => ({ id: name, name, contentType: "image/png", size: 9 });

const read = async (entries: ReadonlyArray<TimelineEntry>, isHelper = false) => {
  let count = 0;
  const newestFirst = async function* () {
    for (const one of entries.toReversed()) {
      count++;
      yield one;
    }
  };
  const since = await sinceAsked(newestFirst(), isHelper);
  const { before, asked, made, answer } = briefOf(since);
  return {
    before: before?.files.map(({ name }) => name),
    asked: asked?.text,
    files: made?.files.map(({ name }) => name),
    answer,
    count,
    since,
  };
};

const briefly = async (entries: ReadonlyArray<TimelineEntry>) =>
  briefOf((await read(entries)).since);

it("finds what was asked, sent and answered, however much work and talk with agents came after", async () => {
  const work = Array.from({ length: 200 }, (_, step) => does(20 + step * 2, "bash", "ok")).flat();
  const seen = await read([
    asks(1, "An older wish"),
    says(2, "Done long ago."),
    asks(3, "Make the charts dark"),
    ...sends(4, "after.png"),
    ...work,
    says(500, "The charts are dark now."),
    asks(501, "[source=webhook author=GitHub requester=x]\n\nAll checks passed.", "webhook"),
    says(502, "It is live."),
    asks(503, from("Boss", "Is main free?"), "agent"),
    says(504, "Yes, main is free."),
  ]);
  expect(seen).toMatchObject({
    asked: "Make the charts dark",
    files: ["after.png"],
    answer: "It is live.",
  });
  expect(seen.count).toBe(408);
  expect(seen.since.sent).toHaveLength(2);
});

it("shows all that the last run which sent something sent, and nothing from the runs before it", async () => {
  const { files } = await read([
    asks(1, "Draw it"),
    ...sends(2, "draft.png"),
    says(4, "A first draft."),
    asks(5, "[source=webhook author=GitHub requester=x]\n\nA check failed.", "webhook"),
    ...sends(6, "phone.png"),
    asks(8, from("Boss", "Hurry"), "agent"),
    ...sends(9, "desktop.png"),
    says(11, "Both sizes are drawn."),
    asks(12, "[source=webhook author=GitHub requester=x]\n\nAll checks passed.", "webhook"),
    says(13, "Live."),
  ]);
  expect(files).toEqual(["phone.png", "desktop.png"]);
});

it("goes back to the agent that asked a helper, and gives its answer to that agent", async () => {
  const entries = [
    asks(1, from("Boss", "Look for old browsers"), "agent"),
    says(2, "Two are left."),
  ];
  expect(await read(entries, true)).toMatchObject({
    asked: "Look for old browsers",
    answer: "Two are left.",
  });
});

it("has no answer yet while a first run works, and no message where a schedule alone wakes it", async () => {
  expect(await read([asks(1, "Go"), ...does(2, "bash", "ok")])).toMatchObject({
    asked: "Go",
    answer: undefined,
  });
  const alone = await read([asks(1, "Look for news", "schedule"), says(2, "None.")]);
  expect(alone).toMatchObject({ asked: undefined, answer: "None." });
});

it("keeps a drawing on the card through the replies to it, until something newer is shown", async () => {
  const drawn = [
    asks(1, "Draw it"),
    ...sends(2, "drawing.png"),
    says(4, "Drawn. Build it?"),
    asks(5, "how does it start threads?"),
    says(6, "By itself."),
    asks(7, "Build it?\n→ Yes"),
    ...does(8, "bash", "ok"),
    says(10, "It is live."),
  ];
  expect(await read(drawn)).toMatchObject({
    before: ["drawing.png"],
    asked: "Build it?\n→ Yes",
    files: undefined,
    answer: "It is live.",
  });
  expect(await read([...drawn, asks(11, "Show me"), ...sends(12, "live.png")])).toMatchObject({
    before: undefined,
    files: ["live.png"],
  });
  const notes = does(8, "send_file", 'Uploaded file "a.txt" (9 bytes, text/plain). fileId=a');
  expect(await read([...drawn.slice(0, 7), ...notes])).toMatchObject({
    before: ["drawing.png"],
    files: ["a.txt"],
  });
});

it("doesn't bring back what was shown many messages ago", async () => {
  const talk = [5, 7, 9, 11].flatMap((id) => [asks(id, "And?"), says(id + 1, "Yes.")]);
  const seen = await read([asks(1, "Draw it"), ...sends(2, "old.png"), says(4, "Drawn."), ...talk]);
  expect(seen).toMatchObject({ before: undefined, files: undefined });
});

it("tells what came with the answer from what an earlier answer brought", async () => {
  const drawn = [asks(1, "Draw it"), ...sends(2, "drawing.png"), says(4, "Drawn.")];
  const woken = [asks(5, "All checks passed.", "webhook"), says(6, "It is live.")];
  expect(await briefly(drawn)).toMatchObject({ isMadeBefore: false, madeAt: 3000 });
  expect(await briefly([...drawn, ...woken])).toMatchObject({ isMadeBefore: true, madeAt: 3000 });
  expect(
    await briefly([...drawn, ...woken, asks(7, "Look again", "schedule"), ...sends(8, "new.png")]),
  ).toMatchObject({ isMadeBefore: false, madeAt: 9000 });
  expect(await briefly([...drawn, asks(5, "Release it"), says(6, "Live.")])).toMatchObject({
    beforeAt: 3000,
    made: undefined,
  });
});

it("shows what was chosen in an answered question", async () => {
  const shown = {
    question: "Which one?",
    options: [
      { label: "Bars", shows: file("bars.png") },
      { label: "Line", shows: file("line.png") },
    ],
  };
  const { before } = await read([
    asks(1, "Draw it"),
    ...does(2, "ask_owner", `Asked.\nShown: ${JSON.stringify(shown)}`),
    says(4, "Two ways."),
    asks(5, "Which one?\n→ Line"),
    says(6, "The line is live."),
  ]);
  expect(before).toEqual(["line.png"]);
});

it("a late read-ahead cannot overwrite a card that has since changed", async () => {
  const earlier = Promise.withResolvers<SinceAsked>();
  const asksFor = vi
    .spyOn(api, "sinceAsked")
    .mockReturnValueOnce(earlier.promise)
    .mockResolvedValueOnce({ asked: asks(2, "Now"), before: [], sent: [] });
  try {
    const old = readSinceAsked({ id: "a", updatedAt: 1 });
    await readSinceAsked({ id: "a", updatedAt: 2 });
    expect(briefNow("a")?.asked?.text).toBe("Now");
    earlier.resolve({ asked: asks(1, "Then"), before: [], sent: [] });
    await old;
    expect(briefNow("a")?.asked?.text).toBe("Now");
  } finally {
    asksFor.mockRestore();
  }
});
