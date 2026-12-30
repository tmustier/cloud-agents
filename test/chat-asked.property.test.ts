import { rejects } from "node:assert/strict";
import { expect, it } from "vite-plus/test";
import { EntryView } from "../src/entry-view.ts";
import { repliesAt, settledEntry } from "../web/settled.ts";
import { formatShown } from "../src/asks.ts";
import { formatSentBefore, formatSentFile } from "../src/protocol.ts";
import { briefOf } from "../web/since-asked.ts";
import { sinceAsked } from "../src/since-asked.ts";
import type { TimelineEntry, TimelinePart } from "../src/timeline.ts";
import { fc } from "./property.ts";

function transcript() {
  const entries: Array<TimelineEntry> = [];
  function append(role: TimelineEntry["role"], parts: Array<TimelinePart>, source?: string) {
    const id = 1 + entries.length * 3;
    entries.push({ id, role, parts, ...(source !== undefined && { source }) });
    return id;
  }
  const ask = (source: string) =>
    append(
      "user",
      [
        {
          type: "text",
          text:
            source === "agent"
              ? "[source=agent author=Scout requester=scout]\n\nReport?"
              : "Progress?",
        },
      ],
      source,
    );
  async function* backwards() {
    yield* entries.toReversed();
  }
  return { append, ask, backwards };
}

const run = fc.record({
  from: fc.constantFrom("user", "agent", "schedule", "webhook"),
  answer: fc.constantFrom("NO_REPLY", "one", "several", "sent back"),
});

it("Focus prefers the last answer to a person, however many text parts each answer has", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(run), fc.boolean(), async (runs, helper) => {
      const { append, ask, backwards } = transcript();
      let asked, person, fallback;
      for (const { from, answer } of runs) {
        const message = ask(from);
        if (from === "user" || (helper && from === "agent")) {
          asked = message;
          person = fallback = undefined;
        }
        const id = append(
          "assistant",
          answer === "several"
            ? [
                { type: "text", text: "Part one." },
                { type: "text", text: "Part two." },
              ]
            : [{ type: "text", text: answer }],
        );
        if (answer === "sent back") {
          ask("check");
        } else if (answer !== "NO_REPLY") {
          fallback = id;
          if (from !== "agent") {
            person = id;
          }
        }
      }
      const focus = await sinceAsked(backwards(), helper);
      expect(focus.asked?.id).toBe(asked);
      expect(focus.answer?.id).toBe(person ?? fallback);
    }),
  );
});

const sends = fc.array(
  fc.constantFrom("picture", "text", "question", "change", "failed", "schema"),
  { maxLength: 5 },
);

it("Focus keeps the last run that delivered something and the last visible work before the question", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(sends), async (runs) => {
      const { append, ask, backwards } = transcript();
      ask("user");
      let serial = 0;
      let last: Array<string> = [];
      let shown: Array<string> = [];
      let changes: Array<string> = [];
      for (const [index, run] of runs.entries()) {
        if (index > 0) {
          ask("webhook");
        }
        const files: Array<string> = [];
        const pictures: Array<string> = [];
        const pairs: Array<string> = [];
        for (const kind of run) {
          const id = `item-${++serial}`;
          const file = {
            id,
            name: id,
            size: 9,
            contentType: kind === "text" ? "text/plain" : "image/png",
          };
          let name = "send_file";
          let text = formatSentFile(file);
          if (kind === "question") {
            name = "ask_owner";
            text = formatShown([
              { id, question: `Show ${id}?`, shows: file, options: [], at: 1 },
            ]).join("\n");
            pictures.push(id);
          } else if (kind === "change") {
            text += `\n${formatSentBefore("Redrawn", { ...file, id: `before-${id}` })}`;
            pairs.push(id);
          } else if (kind === "failed") {
            text = "File missing";
          } else if (kind === "schema") {
            name = "ui";
            text = "Schema";
          } else {
            files.push(id);
          }
          append("assistant", [{ type: "tool_call", name, callId: id, arguments: {} }]);
          append("tool", [
            { type: "tool_result", name, callId: id, text, isError: kind === "failed" },
          ]);
        }
        if (files.length + pictures.length + pairs.length > 0) {
          last = [...files, ...pictures];
          changes = pairs;
        }
        if (run.some((kind) => kind === "picture" || kind === "question" || kind === "change")) {
          shown = [...last, ...changes];
        }
        append("assistant", [{ type: "text", text: "Done" }]);
      }
      const { made } = briefOf(await sinceAsked(backwards(), false));
      expect(made?.files.map((file) => file.id) ?? []).toEqual(last);
      expect(made?.changes.map((pair) => pair.after.id) ?? []).toEqual(changes);
      ask("user");
      const { before } = briefOf(await sinceAsked(backwards(), false));
      expect([
        ...(before?.files.map((file) => file.id) ?? []),
        ...(before?.changes.map((pair) => pair.after.id) ?? []),
      ]).toEqual(shown);
    }),
  );
});

it("suggested replies survive summaries but not later work, missing data or a busy chat", async () => {
  await fc.assert(
    fc.property(
      fc.oneof(
        fc.array(fc.constant("summary" as const)),
        fc.array(fc.constantFrom("summary", "reset", "assistant", "user", "tool")),
      ),
      fc.constantFrom("idle", "idle", "busy", "queued", "cut", "unknown"),
      fc.integer({ min: 1, max: 1000 }),
      (after, state, id) => {
        const entries = [
          { role: "assistant" as const, id },
          ...after.map((role, i) => ({ id: id + 2 * (i + 1), role })),
        ];
        const live =
          state === "unknown"
            ? undefined
            : {
                busy: state === "busy",
                queued: state === "queued" ? [{ id, text: "Wait!", steer: true }] : [],
              };
        const newest = settledEntry({ entries }, live, state === "cut");
        const replies = ["Yes", "Not now"];
        expect(repliesAt(newest, { replies, saidThrough: id }, entries)).toEqual(
          state === "idle" && after.every((role) => role === "summary") ? replies : [],
        );
        expect(
          repliesAt(newest, { replies, saidThrough: id + 2 * after.length + 1 }, entries),
        ).toEqual([]);
      },
    ),
  );
});

it("overlapping transcript readers share each revision and retry only its own failures", async () => {
  const step = fc.record({
    action: fc.constantFrom("clear", "read", "finish", "fail"),
    index: fc.nat(10),
  });
  await fc.assert(
    fc.asyncProperty(fc.array(step), async (steps) => {
      const pending: Array<PromiseWithResolvers<number>> = [];
      const view = new EntryView(() => {
        const read = Promise.withResolvers<number>();
        pending.push(read);
        return read.promise;
      });
      let current: Promise<number> | undefined;
      const clients = new Map<PromiseWithResolvers<number>, Promise<number>>();
      for (const { action, index } of steps) {
        if (action === "clear") {
          view.clear();
          current = undefined;
        } else if (action !== "read" && pending.length > 0) {
          const [request] = pending.splice(index % pending.length, 1);
          const client = request && clients.get(request);
          if (!request || !client) {
            throw new Error("Missing request or reader");
          }
          if (action === "finish") {
            request.resolve(index);
            expect(await client).toBe(index);
          } else {
            request.reject(new Error("Read failed"));
            await rejects(client, /Read failed/);
            if (client === current) {
              current = undefined;
            }
          }
        }
        const count = pending.length;
        const read = view.get();
        if (current === undefined) {
          expect(pending).toHaveLength(count + 1);
          const request = pending.at(-1);
          if (!request) {
            throw new Error("Expected a new read");
          }
          clients.set(request, read);
          current = read;
        } else {
          expect(read).toBe(current);
          expect(pending).toHaveLength(count);
        }
      }
    }),
  );
});
