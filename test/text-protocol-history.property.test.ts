import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { wholeTexts } from "../src/session-export.ts";
import { rowsOf, SessionStore } from "../src/sessions.ts";
import { toTimelineEntry } from "../src/timeline-view.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

function result(text: string) {
  return {
    id: 1,
    kind: "pi.tool",
    model: [
      {
        role: "toolResult" as const,
        toolCallId: "a1",
        toolName: "read",
        content: [{ type: "text" as const, text }],
        timestamp: 1,
        isError: false,
      },
    ],
  };
}

const letters = fc.constantFrom("🪴", "🦢", "𐐀", "👩🏾‍🚀", "🇨🇦");
it("a tool result shortened in SQLite comes back exactly, including emoji and literal replacement patterns", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(letters, fc.constantFrom("$&", "$$", "$`", "$'")),
      fc.integer({ min: 0, max: 4100 }),
      fc.string({ unit: "grapheme", maxLength: 4 }),
      async (special, at, suffix) => {
        const db = new DatabaseSync(":memory:");
        try {
          const sql = nodeSql(db);
          const store = new SessionStore(sql);
          const text = "a".repeat(at) + special + "b".repeat(4100 - at) + suffix;
          store.add("reader", { ...rowsOf([result(text)]), through: 1 }, 2);
          const { due, through } = store.dueForTrim(3, 1);
          if (through === undefined) {
            throw new Error("Nothing to trim");
          }
          store.trim(due, through);
          const [{ cell = "" } = {}] = sql
            .exec<{ cell: string }>("SELECT 'first ' || text || ' last' AS cell FROM messages")
            .toArray();
          expect(cell.length).toBeLessThan(text.length);
          const fetched = await wholeTexts(
            [[cell]],
            async (agentId, refs) => {
              expect(agentId).toBe("reader");
              expect(refs).toEqual([{ entry: 1, seq: 0 }]);
              return [text];
            },
            1,
          );
          expect(fetched.notFetched).toBe(0);
          expect(fetched.rows).toEqual([[`first ${text} last`]]);
        } finally {
          db.close();
        }
      },
    ),
  );
});

it("timeline cuts leave both ends intact and mark only the shortened preview", async () => {
  await fc.assert(
    fc.property(letters, fc.integer({ min: 0, max: 10 }), (special, extra) => {
      const text = "a".repeat(3999) + special + "x".repeat(extra) + special + "b".repeat(3999);
      const source = result(text);
      const preview = toTimelineEntry(source);
      const full = toTimelineEntry(source, "whole");
      expect(full?.parts[0]).toMatchObject({ text });
      expect(full?.clipped).toBeUndefined();
      const part = preview?.parts[0];
      if (part?.type !== "tool_result") {
        throw new Error("No tool result");
      }
      expect(part.clipped).toBe(true);
      expect(preview?.clipped).toBe(true);
      expect(part.text.isWellFormed()).toBe(true);
      const [start, cut, end] = part.text.split("\n");
      expect(start).toBe("a".repeat(3999));
      expect(end).toBe("b".repeat(3999));
      expect(cut).toContain(`${text.length - 7998} characters left out`);
    }),
  );
});

it("a session cell cut next to an emoji names precisely the text it skipped", async () => {
  await fc.assert(
    fc.property(letters, fc.integer({ min: -3, max: 1 }), (special, offset) => {
      const text = "a".repeat(100_000 + offset) + special;
      const cell = rowsOf([result(text)]).messages[0]?.text;
      if (cell === undefined) {
        throw new Error("Missing result");
      }
      if (text.length <= 100_000) {
        expect(cell).toBe(text);
        return;
      }
      const [kept = "", cut] = cell.split("\n");
      expect(kept.isWellFormed()).toBe(true);
      expect(text.startsWith(kept)).toBe(true);
      expect(kept.length).toBeGreaterThanOrEqual(99_999);
      expect(cut).toContain(`${text.length - kept.length} characters left out`);
    }),
  );
});
