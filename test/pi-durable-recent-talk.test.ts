// The patch of pi-durable in patches/pi-durable-recent-talk.ts: it applies to the installed version, and what a summary
// keeps is counted in what was said, however long the system prompt and the tools are.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import { patchCompaction } from "../patches/pi-durable-recent-talk";

const installed = join(
  dirname(createRequire(import.meta.url).resolve("@earendil-works/pi-durable")),
  "harness/compaction.js",
);
const KEEP = 100;
const said = (role: string, tokens: number) => [
  {
    role,
    content:
      role === "system" ? "x".repeat(tokens * 4) : [{ type: "text", text: "x".repeat(tokens * 4) }],
  },
];

type Compaction = {
  selectCut: (
    view: { contributions: ReadonlyArray<ReturnType<typeof said>>; head: undefined },
    keepRecentTokens: number,
  ) => number | undefined;
};

async function cutOf(
  contributions: ReadonlyArray<ReturnType<typeof said>>,
): Promise<number | undefined> {
  const { selectCut }: Compaction = await import(pathToFileURL(installed).href);
  return selectCut({ contributions, head: undefined }, KEEP);
}

describe("what pi-durable keeps from a summary", () => {
  it("applies to the installed pi-durable", async () => {
    expect(patchCompaction(await readFile(installed, "utf8"))).toContain(
      'message.role === "system"',
    );
  });

  it("finds nothing to summarize in a short chat with a long system prompt", async () => {
    expect(
      await cutOf([said("user", 2), said("system", 500), said("assistant", 5)]),
    ).toBeUndefined();
  });

  it("keeps as much of what was said, whatever system messages are between", async () => {
    const talk = [said("user", 60), said("assistant", 60), said("user", 60), said("assistant", 60)];
    expect(await cutOf(talk)).toBe(2);
    expect(await cutOf([...talk.slice(0, 3), said("system", 500), ...talk.slice(3)])).toBe(2);
  });
});
