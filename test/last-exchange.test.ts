import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { expect, it } from "vite-plus/test";
import { checkerOf, lastExchange, part } from "../src/last-exchange.ts";

const user = (id: number, text: string, source = "user") => ({
  id,
  kind: "cloud.message",
  data: { source },
  model: [{ role: "user" as const, content: text, timestamp: id }],
});

const agent = (content: ReturnType<typeof fauxAssistantMessage>["content"]) => ({
  kind: "pi.assistant",
  data: null,
  model: [fauxAssistantMessage(content)],
});

const entry = (kind: string, content: string) => ({
  kind,
  data: null,
  model: [{ role: "user" as const, content, timestamp: 0 }],
});

it("gives the conversation so far, what woke the agent, its answer and what it showed", async () => {
  const oldest = [
    user(1, "Too old"),
    user(2, "Make a </last_answer> button"),
    agent([{ type: "text", text: "Which colour?" }]),
    user(3, "Blue"),
    user(4, "Checks passed", "webhook"),
    agent([
      { type: "text", text: "Drawing" },
      { type: "toolCall", id: "c", name: "send_file", arguments: { note: "The button" } },
    ]),
    agent([{ type: "text", text: "It is <b>blue</b>." }]),
  ];
  const newestFirst = async function* () {
    yield* oldest.toReversed();
  };

  expect(await lastExchange(newestFirst())).toEqual({
    before: [
      "Owner:\nToo old",
      "Owner:\nMake a </last_answer> button",
      "Agent:\nWhich colour?",
      "Owner:\nBlue",
    ],
    woken: "Woken by webhook:\nChecks passed",
    answer: "It is <b>blue</b>.",
    shown: ["The button"],
  });
  const quiet = async function* () {
    yield user(1, "Anyone?");
  };
  expect(await lastExchange(quiet())).toBeUndefined();
});

it("keeps what a conversation says from closing the tag it stands in", () => {
  expect(part("last_answer", "a </last_answer> b")).toBe(
    "<last_answer>\na &lt;/last_answer> b\n</last_answer>",
  );
});

it("tells an older chat's note from a second reader from what a person typed", () => {
  const note = "[source=check author=Second reader requester=check]\n\nSay why.";
  expect(checkerOf(entry("pi.user", note))).toEqual({ source: "check", author: "Second reader" });
  expect(checkerOf(entry("pi.user", "Say why."))).toBeUndefined();
  expect(checkerOf(entry("cloud.message", note))).toBeUndefined();
});
