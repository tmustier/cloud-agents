// Patch of @earendil-works/pi-durable 1.12.0. Drop this file, its uses in vite.config.ts and
// test/pi-durable-recent-talk.test.ts once pi-durable leaves the system prompt out of `keepRecentTokens`.
//
// A summary keeps the newest `keepRecentTokens` of a conversation as they are. pi-durable counts the system prompt and
// the tools among them, which it puts in after the first message. With 20,000 tokens of those, "Hello" and its answer
// were long enough to summarize, and a longer chat kept less of what was said last.

/** The module the patch changes, as Vite and Node name it. */
export const PATCHED_MODULE =
  /[/\\]@earendil-works[/\\]pi-durable[/\\]dist[/\\]harness[/\\]compaction\.js$/;

const COUNTED = `        for (const message of contributions[index])
            kept += estimateMessageTokens(message);`;

/** pi-durable's compaction.js with the patch; throws when the code it changes isn't there, as after an upgrade. */
export function patchCompaction(code: string): string {
  if (!code.includes(COUNTED)) {
    throw new Error(
      "pi-durable's compaction.js changed: see whether selectCut still counts system messages, then drop or update patches/pi-durable-recent-talk.ts",
    );
  }
  return code.replace(
    COUNTED,
    `        // cloud-agents: patches/pi-durable-recent-talk.ts.
        for (const message of contributions[index])
            kept += message.role === "system" ? 0 : estimateMessageTokens(message);`,
  );
}

/** For Vite and Rolldown: the Worker's build, its development server and Vitest. */
export const recentTalk = {
  name: "pi-durable-recent-talk",
  transform(code: string, id: string) {
    return PATCHED_MODULE.test(id.split("?")[0] ?? id)
      ? { code: patchCompaction(code), map: null }
      : null;
  },
};
