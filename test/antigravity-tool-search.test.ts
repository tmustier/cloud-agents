import { describe, expect, it } from "vite-plus/test";
import type { Tool, ToolResultMessage } from "@earendil-works/pi-ai";
import { answerText, loadedBytes } from "../src/antigravity/conversation.ts";
import { answerRoom, bytesOf } from "../src/answer-room.ts";
import { lineOf, withinBytes } from "../src/tool-matches.ts";

/** Shaped like Gmail's tools of 2 January 2027: long descriptions of each argument, and Google's own keys. */
const gmailLike = (name: string): Tool => ({
  name,
  description: `[gmail] Does ${name}. ${"It says a lot about itself. ".repeat(20)}`,
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: `Optional. ${"Operators and examples. ".repeat(200)}` },
      title: { type: "string", description: "An argument that is named title." },
      view: {
        type: "string",
        enum: ["A", "B"],
        "x-google-enum-descriptions": ["What A returns at length.".repeat(30), "And B.".repeat(30)],
      },
    },
    required: ["title"],
  },
});

const sizeOf = (tool: Tool) => loadedBytes(tool, lineOf(tool));

const tools = Array.from({ length: 8 }, (_, i) => gmailLike(`gmail__tool_${i}`));

const searched = (loaded: Array<string>): ToolResultMessage => ({
  role: "toolResult",
  toolCallId: "call-1",
  toolName: "tool_search",
  content: [
    {
      type: "text",
      text: `Loaded ${loaded.length} tools. They are available from your next call:\n${tools
        .filter(({ name }) => loaded.includes(name))
        .map(lineOf)
        .join("\n")}`,
    },
  ],
  details: { loaded },
  isError: false,
  timestamp: 0,
});

describe("a tool search on Antigravity", () => {
  const room = answerRoom("antigravity");

  it("loads no more than an answer holds, and always the best match", () => {
    const chosen = withinBytes(tools, 8, room.bytes - 2500, sizeOf);
    expect(chosen).toHaveLength(1);
    const small = tools.map((tool) => ({
      ...tool,
      parameters: { type: "object" },
    }));
    expect(withinBytes(small, 8, room.bytes - 2500, sizeOf)).toHaveLength(8);
    expect(withinBytes(small, 3, room.bytes - 2500, sizeOf)).toHaveLength(3);
  });

  it("gives the arguments of what it loaded within one answer, with shorter descriptions if need be", () => {
    for (const loaded of [[tools[0]?.name ?? ""], tools.map(({ name }) => name)]) {
      const text = answerText(searched(loaded), tools);
      expect(bytesOf(text)).toBeLessThanOrEqual(room.bytes);
      expect(text).toContain("Call them with call_tool.");
      for (const name of loaded) {
        expect(text).toContain(`\n${name}: {`);
      }
      expect(text).toContain('"title":{"type":"string"');
    }
    const all = answerText(searched(tools.map(({ name }) => name)), tools);
    expect(all).not.toContain("x-google");
    expect(all).toContain('"required":["title"]');
  });

  it("keeps a schema whole when it fits", () => {
    const one = gmailLike("gmail__small");
    const small = {
      ...one,
      parameters: {
        type: "object",
        properties: { q: { type: "string", description: "What to find." } },
      },
    };
    const result = { ...searched([]), details: { loaded: [small.name] } };
    expect(answerText(result, [small])).toContain(
      `gmail__small: ${JSON.stringify(small.parameters)}`,
    );
  });
});
