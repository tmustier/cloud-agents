import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { describe, expect, it } from "vite-plus/test";
import { nextMessagesContext, parseNextMessages } from "../src/next-messages.ts";

const asked = (text: string, source = "user") => ({
  kind: "cloud.message",
  data: { source },
  model: [{ role: "user" as const, content: text, timestamp: 1 }],
});
const said = (text: string) => ({ kind: "pi.assistant", model: [fauxAssistantMessage(text)] });

async function given(...oldestFirst: ReadonlyArray<ReturnType<typeof asked | typeof said>>) {
  async function* newestFirst() {
    yield* oldestFirst.toReversed();
  }
  const context = await nextMessagesContext(newestFirst());
  const [message] = context?.messages ?? [];
  return typeof message?.content === "string" ? message.content : undefined;
}

describe("what the model that suggests messages reads", () => {
  it("says who wrote each message, so that another agent's question isn't taken for the owner's", async () => {
    const text = await given(
      asked("fix the swipe"),
      said("Fixed."),
      asked("Shall I release it myself?", "agent"),
      said("Yes, release it yourself."),
    );
    expect(text).toContain("Owner:\nfix the swipe\n\nAgent:\nFixed.");
    expect(text).toContain("<woken_with>\nWoken by agent:\nShall I release it myself?");
    expect(text).toContain("<last_answer>\nYes, release it yourself.\n</last_answer>");
  });

  it.each(["NO_REPLY", "👍", ""])("goes back past a wake that ended with '%s'", async (quiet) => {
    const text = await given(
      asked("fix the swipe"),
      said("Fixed. The cause is unknown."),
      asked("All checks passed", "webhook"),
      said(quiet),
    );
    expect(text).toContain("<last_answer>\nFixed. The cause is unknown.\n</last_answer>");
    expect(text).not.toContain("All checks passed");
  });

  it("is nothing before the first answer", async () => {
    const calls = {
      kind: "pi.assistant",
      model: [fauxAssistantMessage([fauxToolCall("bash", {})], { stopReason: "toolUse" })],
    };
    expect(await given(asked("fix the swipe"), calls)).toBeUndefined();
  });
});

const offer = (...replies: ReadonlyArray<unknown>) =>
  parseNextMessages(`Here:\n${JSON.stringify({ replies })}`);

describe("the messages it suggests", () => {
  it("are at most three, each once and short enough to read before it is pressed", () => {
    expect(
      offer("why did it fail?", 4, "x".repeat(200), "why did it fail?", "b", "c", "d"),
    ).toEqual(["why did it fail?", "b", "c"]);
  });

  it("hide nothing", () => {
    expect(offer("Yes\u202E", "N\u200Bo", "Sure\u0000", "Go\n\nDeploy", "\u{E0041}Yes")).toEqual(
      [],
    );
  });

  it("are none when the model wrote something else", () => {
    for (const text of ["", "nothing", "{}", '{"replies":"go"}', "{replies}"]) {
      expect(parseNextMessages(text)).toEqual([]);
    }
  });
});
