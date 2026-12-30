import { expect, it, vi } from "vite-plus/test";
import { reserveSession } from "../web/owner.ts";
import {
  dropUnsent,
  hasUnsent,
  parkWriting,
  pickUpWriting,
  putUnsent,
  unsentOf,
} from "../web/unsent.ts";
import { storage } from "./page-data.ts";
import { fc } from "./property.ts";

const device = storage();
vi.stubGlobal("localStorage", device);
vi.stubGlobal("sessionStorage", storage());
const names = ["message/one", "replies/two", "draft/new"];
const writer = fc.constantFrom("ella", "élise", "pat@example.test");
const words = fc.string({ unit: "grapheme", maxLength: 8 });

it("recovers the last unsent edit for each writer when the device fills, empties or changes hands", async () => {
  const edit = fc.record({
    name: fc.constantFrom(...names),
    text: fc.option(words),
    full: fc.boolean(),
  });
  await fc.assert(
    fc.property(
      writer,
      fc.array(fc.oneof(edit, edit, writer), { maxLength: 35 }),
      (first, steps) => {
        device.clear();
        sessionStorage.clear();
        const expected = new Map<string, string>();
        let here = first;
        const open = () => {
          device.full = false;
          reserveSession(here);
          pickUpWriting(here);
        };
        open();
        for (const step of [...steps, first]) {
          if (typeof step === "string") {
            parkWriting(here, true);
            here = step;
            open();
          } else {
            device.full = step.full;
            const key = `${here}/${step.name}`;
            if (step.text === null) {
              dropUnsent(step.name);
              expected.delete(key);
            } else {
              putUnsent(step.name, { written: [step.text] });
              expected.set(key, step.text);
            }
          }
          const actual = unsentOf("");
          for (const name of names) {
            const value = expected.get(`${here}/${name}`);
            expect(hasUnsent(name)).toBe(value !== undefined);
            expect(actual.get(name)).toEqual(
              value === undefined ? undefined : { written: [value], writer: here },
            );
          }
        }
      },
    ),
  );
});

const row = { task: "One chat", model: "demo" };
const start = { ...row, sendsDraft: true, files: [], speed: "standard", thinking: "high" };
const queued = { key: "bad", row, at: 0, written: [row.task] };
const broken = fc.oneof(
  fc.constant("{"),
  fc.json(),
  fc
    .constantFrom(
      { message: [null], isSaved: false },
      { message: [{ kind: "quote", id: "x", label: "label", text: null }], isSaved: false },
      { message: [], isSaved: false, pending: [null] },
      { message: [], isSaved: false, offered: [{}] },
      { message: [], isSaved: false, leaving: 42 },
      { words: 3, picked: {}, looks: {} },
      { written: [], at: 0, key: "bad", kind: "start" },
      { ...queued, kind: "start", body: { ...start, requestId: "new:other:1" } },
      { ...queued, kind: "say", body: { ...start, text: row.task, key: "other" } },
      {
        written: ["lost"],
        at: 0,
        key: "other",
        kind: "message",
        agent: "chat",
        body: { id: "other", text: "lost", files: [], steer: true },
      },
    )
    .map((value) => JSON.stringify(value)),
);

it("reads each draft, pending message and reply independently of unreadable or misfiled neighbors", async () => {
  vi.useFakeTimers();
  try {
    await fc.assert(
      fc.asyncProperty(broken, words, async (raw, intact) => {
        vi.resetModules();
        device.full = false;
        device.clear();
        sessionStorage.clear();
        const page = await import("../web/draft.ts");
        const { sendWhatWaits } = await import("../web/outbox.ts");
        const { afterSends } = await import("../web/sending.ts");
        const { repliesTo, forgetReplies } = await import("../web/replies-kept.ts");
        const { api } = await import("../web/api.ts");
        const sent = vi.spyOn(api, "send").mockResolvedValue({ operationId: "ok" });
        const opened = vi.spyOn(api, "start").mockResolvedValue({ id: "unexpected" });
        const routed = vi.spyOn(api, "say").mockResolvedValue([]);
        for (const name of ["draft", "message", "replies"]) {
          device.setItem(`unsent/${name}/bad`, raw);
        }
        sessionStorage.setItem("draft/bad", raw);
        device.setItem("unsent/draft/good", JSON.stringify({ message: [intact], isSaved: false }));
        device.setItem(
          "unsent/replies/good",
          JSON.stringify({ words: { q: intact }, picked: {}, looks: {} }),
        );
        device.setItem(
          "unsent/message/ok",
          JSON.stringify({
            kind: "message",
            agent: "chat",
            key: "ok",
            written: [intact],
            at: 1,
            body: { id: "ok", text: intact, files: [], steer: true },
          }),
        );
        page.adoptUnsentDrafts();
        expect(page.storedDraft("good")).toEqual([intact]);
        expect(page.storedDraft("bad")).toEqual([]);
        expect(page.recoverDraft("bad", new Set())).toBeUndefined();
        expect(repliesTo("good").words["q"]).toEqual(intact);
        expect(repliesTo("bad")).toEqual({ picked: {}, looks: {}, words: {} });
        forgetReplies("bad", []);
        sendWhatWaits();
        await afterSends("chat");
        expect(sent.mock.calls.map(([, body]) => body.id)).toEqual(["ok"]);
        expect(opened).not.toHaveBeenCalled();
        expect(routed).not.toHaveBeenCalled();
        vi.clearAllTimers();
        vi.restoreAllMocks();
      }),
    );
  } finally {
    vi.useRealTimers();
  }
});
