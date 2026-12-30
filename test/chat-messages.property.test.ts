import { deepStrictEqual, ok } from "node:assert/strict";
import { it } from "vite-plus/test";
import { queuedRow, rowsOf, sentRow } from "../clients/pi-roam/shared/chat-model.ts";
import { formatDeliveredMessage, MESSAGE_SOURCES } from "../src/protocol.ts";
import { IDLE } from "../src/timeline.ts";
import { TimelineFeed, toTimelineEntries, toUnread } from "../src/timeline-view.ts";
import { fc } from "./property.ts";

const words = fc.oneof(
  fc.string({ unit: "grapheme" }),
  fc.constantFrom("", "\n", "Send both.\n\n", "[source=user author=ada requester=ada]\n\nQuoted"),
);
const file = fc.record(
  {
    id: fc.uuid(),
    name: fc.constantFrom("library.png", "one (2).txt", "🪴.png", "note\nnotes.txt"),
    contentType: fc.constantFrom("text/plain", "image/png"),
    size: fc.nat(),
  },
  { noNullPrototype: true },
);
const message = fc.record({
  text: words,
  files: fc.array(file, { maxLength: 3 }),
  requester: fc.constantFrom("ada", "lee"),
  machine: fc.constantFrom("sandbox", "other"),
});

it("Pi, the queue and the chat present the same message and attachments, without model instructions", async () => {
  await fc.assert(
    fc.property(
      message,
      fc.constantFrom(...MESSAGE_SOURCES),
      fc.boolean(),
      ({ text, files, requester, machine }, source, steer) => {
        const data = {
          requester,
          source,
          author: requester,
          owner: "ada",
          messageId: "m-1",
          files,
        };
        const delivered = formatDeliveredMessage({ ...data, text }, machine);
        const images = files.flatMap((f) =>
          source === "user" && f.contentType === "image/png"
            ? [{ type: "image" as const, mimeType: f.contentType, data: "YQ==" }]
            : [],
        );
        const content =
          images.length === 0 ? delivered : [{ type: "text" as const, text: delivered }, ...images];
        const entry = { kind: "cloud.message", data };
        const item = { id: 1, mode: steer ? "steer" : "followUp", content, entry };
        const pending = new TimelineFeed().snapshot({
          entries: [],
          docs: { "pi.inbox": { items: [item] } },
        }).live.queued[0];
        ok(pending);
        const record = {
          ...entry,
          id: 1,
          model: [{ role: "user" as const, timestamp: 10, content }],
        };
        const [shown] = rowsOf(toTimelineEntries([record]), IDLE);
        ok(shown);
        deepStrictEqual(pending.messageId, data.messageId);
        deepStrictEqual(pending.steer, steer);
        deepStrictEqual(queuedRow(pending), { ...shown, key: "queued-1", at: undefined });
        deepStrictEqual(sentRow(record, data), { ...shown, at: undefined });
        if (source === "user") {
          ok(shown.kind === "message");
          deepStrictEqual([shown.text, shown.files], [text, files]);
        }
      },
    ),
  );
});

it("stop gives the writer back what they sent, not the routed text the model would read", async () => {
  await fc.assert(
    fc.property(message, ({ text, files, requester, machine }) => {
      const data = { source: "user" as const, owner: "ada", requester, author: requester, files };
      const delivered = formatDeliveredMessage({ ...data, text }, machine);
      const withdrawn = toTimelineEntries([
        { id: 1, kind: "cloud.withdrawn", data: { ...data, text: delivered } },
      ]);
      const [shown] = rowsOf(withdrawn, IDLE);
      ok(shown?.kind === "message");
      deepStrictEqual([shown.text, shown.files], [text, files]);
      deepStrictEqual(toUnread(delivered, data), { text, files });
    }),
  );
});
