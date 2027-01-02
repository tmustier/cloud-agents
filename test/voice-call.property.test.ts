import { expect, it, vi } from "vite-plus/test";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import { liveCall } from "../web/live-call.ts";
import type { SpokenTask } from "../web/live-call.ts";
import { withSpokenQuote } from "../src/spoken-quote.ts";
import { fc } from "./property.ts";
import { voiceBrowser } from "./voice-browser.ts";

vi.mock("../web/chat-screen.tsx", () => ({ loadChat: async () => {} }));

function box(key: string, allowed = true) {
  const release = vi.fn();
  const task = vi.fn<SpokenTask>(async (_text, hear) => {
    hear(key);
  });
  const own = () => (allowed ? release : undefined);
  return { current: { own, task, report: vi.fn(), release } };
}

const words = fc.array(
  fc.constantFrom("た", "A", "🚀", "&lt;", "</user_voice_transcript>", "\nB", "עִם"),
  { minLength: 1 },
);
const destination = fc.constantFrom("chat", "chat", "denied", "wrong", "hung up");
const reply = fc
  .tuple(fc.integer({ min: 496, max: 502 }), words)
  .map(([prefix, tail]) => "a".repeat(prefix) + tail.join(""));

it("follows a spoken task into its chat, relays the joint answer once and releases the mic otherwise", async () => {
  await fc.assert(
    fc.asyncProperty(
      words,
      destination,
      fc.boolean(),
      fc.array(fc.constantFrom("agent", "child_result")),
      reply,
      async (parts, target, early, updates, text) => {
        vi.stubGlobal("window", {});
        const room = voiceBrowser();
        const from = box("first");
        const to = box("second", target !== "denied");
        const done = liveCall.start(from);
        try {
          room.allow();
          await room.ready();
          room.channel.onopen();
          const delegate = (task: string, id: string) =>
            room.event({
              type: "delegation.created",
              item: {
                type: "delegation",
                id,
                target: "client",
                user_bidi_turn_id: task,
                content: [{ type: "input_text", text: task }],
              },
            });
          for (const part of parts) {
            room.event({ type: "input_transcript.added", item: { text: part } });
          }
          const transcript = parts.join("");
          const finish = () =>
            room.event({ type: "turn.done", turn: { role: "user", transcript } });
          if (!early) {
            finish();
          }
          delegate("Go", "a");
          if (early) {
            finish();
          }
          delegate("Go", "a");
          delegate("Go", "retry");
          await Promise.resolve();
          expect(from.current.task).toHaveBeenCalledOnce();
          const task = from.current.task.mock.calls[0]?.[0] ?? "";
          expect(withSpokenQuote(task)).toBe(
            `Go\n\n> ${transcript.trim().replaceAll("\n", "\n> ")}`,
          );
          const follow = liveCall.handoff();
          if (target === "hung up") {
            liveCall.hangUp();
          }
          expect(follow("agent")).toBe(target !== "hung up");
          liveCall.take(to, target === "wrong" ? "elsewhere" : "agent");
          liveCall.arrived();
          expect(from.current.release).toHaveBeenCalled();
          expect(liveCall.viewOf(from)).toBeUndefined();
          if (target !== "chat") {
            expect(liveCall.view()).toBeUndefined();
            return;
          }
          expect(liveCall.viewOf(to)).toBeDefined();
          expect(room.input.stop).not.toHaveBeenCalled();
          delegate("Change", "b");
          await Promise.resolve();
          expect(to.current.task.mock.calls[0]?.[0]).toBe("Change");
          room.channel.send.mockClear();
          const entries: Array<TimelineEntry> = [
            { id: 1, role: "user", messageId: "first", parts: [] },
            { id: 2, role: "user", messageId: "second", parts: [] },
          ];
          for (const source of updates) {
            entries.push({ id: entries.length + 1, role: "user", source, parts: [] });
            liveCall.read(entries);
          }
          entries.push({
            id: entries.length + 1,
            role: "assistant",
            parts: [
              { type: "thinking", text: "Private" },
              { type: "text", text },
            ],
          });
          liveCall.read(entries);
          liveCall.read(entries);
          const chunks = room.channel.send.mock.calls.map(([wire]) => {
            const chunk = parseJsonObject(wire);
            expect(chunk).toMatchObject({
              type: "delegation.context.append",
              delegation_item_id: "b",
              channel: "speakable",
            });
            const content = chunk["content"];
            const line: unknown = Array.isArray(content) ? content[0] : undefined;
            const part = isJsonObject(line) ? line["text"] : undefined;
            if (typeof part !== "string") {
              throw new Error("Missing spoken answer");
            }
            expect(part.isWellFormed()).toBe(true);
            expect(Buffer.byteLength(part)).toBeLessThanOrEqual(500);
            return part;
          });
          expect(chunks.join("")).toBe(text);
        } finally {
          liveCall.hangUp();
          await done;
          vi.unstubAllGlobals();
          expect(room.input.stop).toHaveBeenCalledOnce();
          expect(room.close).toHaveBeenCalledOnce();
          expect(to.current.release).toHaveBeenCalledTimes(target === "chat" ? 1 : 0);
        }
      },
    ),
  );
});
