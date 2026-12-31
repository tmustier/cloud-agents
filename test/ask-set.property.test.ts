import { describe, expect, it } from "vite-plus/test";
import {
  applyAskSet,
  askKindOf,
  EMPTY_ASK_SET,
  openAsksOf,
  prepareAskDelivery,
  readAskSet,
  transitionAskSet,
  writeAskSet,
} from "../src/asks.ts";
import type { Ask, AskSetEvent } from "../src/asks.ts";
import { fc } from "./property.ts";

function memoryKv() {
  const map = new Map<string, unknown>();
  return {
    map,
    kv: {
      get: <T>(key: string) =>
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SyncKvStorage, the caller names what is stored.
        map.get(key) as T | undefined,
      put: (key: string, value: unknown) => {
        map.set(key, structuredClone(value));
      },
      delete: (key: string) => map.delete(key),
    } satisfies Pick<SyncKvStorage, "get" | "put" | "delete">,
  };
}

function makeAsk(id: string, extra: Partial<Ask> = {}): Ask {
  return {
    id,
    question: `Question ${id}?`,
    options: [],
    at: 100,
    ...extra,
  };
}

describe("AskSet state machine", () => {
  it("lazily migrates legacy asks, skipped, and lastAnswer KV keys into askSet", () => {
    const { map, kv } = memoryKv();
    const q1 = makeAsk("q1");
    map.set("asks", [q1]);
    map.set("skipped", "Skipped without an answer: Old?");
    map.set("lastAnswer", "op-0");

    expect(readAskSet(kv)).toEqual({
      open: [q1],
      skipped: "Skipped without an answer: Old?",
      lastAnswer: "op-0",
    });
    expect(openAsksOf(kv)).toEqual([q1]);

    applyAskSet(kv, { kind: "answered", closed: ["q1"], operationId: "op-1" });

    expect(map.has("asks")).toBe(false);
    expect(map.has("skipped")).toBe(false);
    expect(map.has("lastAnswer")).toBe(false);
    expect(readAskSet(kv)).toEqual({ open: [], lastAnswer: "op-1" });
  });

  it("clears both open asks and stale skipped notes on run abort while keeping lastAnswer", () => {
    const { kv } = memoryKv();
    const q1 = makeAsk("q1");
    const q2 = makeAsk("q2");

    applyAskSet(kv, { kind: "replaced", asks: [q1, q2] });
    applyAskSet(kv, { kind: "skipped", ids: ["q1"] });
    writeAskSet(kv, { ...readAskSet(kv), lastAnswer: "op-prev" });

    expect(readAskSet(kv)).toEqual({
      open: [q2],
      skipped: "Skipped without an answer: Question q1?",
      lastAnswer: "op-prev",
    });

    const aborted = applyAskSet(kv, { kind: "aborted" });
    expect(aborted.changed).toBe(true);
    expect(readAskSet(kv)).toEqual({ open: [], lastAnswer: "op-prev" });

    // Second abort is a no-op.
    expect(applyAskSet(kv, { kind: "aborted" }).changed).toBe(false);
  });

  it("removes only the matching OAuth sign-in ask on connectCompleted", () => {
    const qGmail = makeAsk("g1", { connect: { connector: "gmail", purpose: "agents" } });
    const qSend = makeAsk("g2", { connect: { connector: "gmail", purpose: "send" } });
    const qOther = makeAsk("o1");

    const { state, changed } = transitionAskSet(
      { open: [qGmail, qSend, qOther], skipped: "Skipped without an answer: Prior?" },
      { kind: "connectCompleted", connector: "gmail", purpose: "send" },
    );
    expect(changed).toBe(true);
    expect(state).toEqual({
      open: [qGmail, qOther],
      skipped: "Skipped without an answer: Prior?",
    });
  });

  it("prepares owner and non-owner deliveries with replay, staleness, and skip notes", () => {
    const q1 = makeAsk("q1");
    const q2 = makeAsk("q2");
    const state = {
      open: [q1, q2],
      skipped: "Skipped without an answer: Q0?",
      lastAnswer: "op-done",
    };

    // Structured partial answer closes only q1 and includes pending skip note.
    expect(
      prepareAskDelivery(state, {
        byOwner: true,
        id: "op-2",
        text: "ignored",
        answers: [{ id: "q1", text: "Yes" }],
      }),
    ).toEqual({
      kind: "ready",
      text: "Question q1?\n→ Yes\n\nNot answered yet: Question q2?\n\nSkipped without an answer: Q0?",
      closed: ["q1"],
    });

    // Freeform owner message closes all open asks and includes pending skip note.
    expect(
      prepareAskDelivery(state, {
        byOwner: true,
        id: "op-3",
        text: "Do both",
      }),
    ).toEqual({
      kind: "ready",
      text: "Do both\n\nSkipped without an answer: Q0?",
      closed: ["q1", "q2"],
    });

    // Replay of lastAnswer when question is already closed returns replay instead of closed error.
    expect(
      prepareAskDelivery(state, {
        byOwner: true,
        id: "op-done",
        text: "old",
        answers: [{ id: "gone", text: "Yes" }],
      }),
    ).toEqual({ kind: "replay", operationId: "op-done" });

    // Stale answer with new id returns closed.
    expect(
      prepareAskDelivery(state, {
        byOwner: true,
        id: "op-new",
        text: "old",
        answers: [{ id: "gone", text: "Yes" }],
      }),
    ).toEqual({ kind: "closed" });

    // Non-owner message ignores open asks and skip notes.
    expect(
      prepareAskDelivery(state, {
        byOwner: false,
        id: "op-member",
        text: "Hi from teammate",
      }),
    ).toEqual({ kind: "ready", text: "Hi from teammate", closed: [] });

    // Suggested reply succeeds only when no asks are open and outcome matches.
    expect(
      prepareAskDelivery(
        { open: [], lastAnswer: "op-done" },
        {
          byOwner: true,
          id: "op-s1",
          text: "Ship it",
          suggestedFor: 12,
          outcome: { through: 12, replies: ["Ship it", "Wait"] },
        },
      ),
    ).toEqual({ kind: "ready", text: "Ship it", closed: [] });

    expect(
      prepareAskDelivery(state, {
        byOwner: true,
        id: "op-s2",
        text: "Ship it",
        suggestedFor: 12,
        outcome: { through: 12, replies: ["Ship it"] },
      }),
    ).toEqual({ kind: "closed" });
  });

  it("classifies all five AskKind variants", () => {
    expect(askKindOf(makeAsk("1"))).toBe("freeform");
    expect(askKindOf(makeAsk("2", { options: [{ label: "A" }, { label: "B" }] }))).toBe("choice");
    expect(askKindOf(makeAsk("3", { secret: { name: "K", use: { kind: "env" } } }))).toBe("secret");
    expect(askKindOf(makeAsk("4", { connect: { connector: "gmail", purpose: "agents" } }))).toBe(
      "connect",
    );
    expect(
      askKindOf(
        makeAsk("5", { fill: { site: "example.com", fields: [{ label: "Code", kind: "code" }] } }),
      ),
    ).toBe("fill");
  });

  it("preserves KV round-trip and abort/answer invariants across generated event sequences", async () => {
    const idArb = fc.constantFrom("a", "b", "c");
    const eventArb: fc.Arbitrary<AskSetEvent> = fc.oneof(
      fc.uniqueArray(idArb, { maxLength: 3 }).map((ids) => ({
        kind: "replaced" as const,
        asks: ids.map((id) =>
          id === "c"
            ? makeAsk(id, { connect: { connector: "gmail", purpose: "agents" } })
            : makeAsk(id),
        ),
      })),
      fc.record({
        kind: fc.constant("answered" as const),
        closed: fc.array(idArb, { maxLength: 3 }),
        operationId: fc.constantFrom("op-1", "op-2", "op-3"),
      }),
      fc.array(idArb, { minLength: 1, maxLength: 3 }).map((ids) => ({
        kind: "skipped" as const,
        ids,
      })),
      fc.constant({
        kind: "connectCompleted" as const,
        connector: "gmail",
        purpose: "agents" as const,
      }),
      fc.constant({ kind: "aborted" as const }),
    );

    await fc.assert(
      fc.property(fc.array(eventArb, { maxLength: 25 }), (events) => {
        const { kv } = memoryKv();
        let expected = EMPTY_ASK_SET;
        for (const event of events) {
          const prevLast = expected.lastAnswer;
          const pure = transitionAskSet(expected, event);
          const stored = applyAskSet(kv, event);
          expect(stored).toEqual(pure);
          expect(readAskSet(kv)).toEqual(pure.state);
          expected = pure.state;

          if (event.kind === "aborted") {
            expect(expected.open).toEqual([]);
            expect(expected.skipped).toBeUndefined();
          }
          if (event.kind === "answered") {
            expect(expected.skipped).toBeUndefined();
            expect(expected.lastAnswer).toBe(event.operationId);
          } else if (prevLast !== undefined) {
            expect(expected.lastAnswer).toBe(prevLast);
          }
        }
      }),
    );
  });
});
