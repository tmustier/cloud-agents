import { expect, it } from "vite-plus/test";
import {
  answeredChoice,
  observedChoice,
  sendingChoice,
  showingChoice,
} from "../web/chat-choice.ts";
import type { ChatChoice } from "../web/chat-choice.ts";
import type { Choice } from "../web/model-order.ts";
import { fc } from "./property.ts";

const pick = fc.record({
  model: fc.constantFrom("openai/gpt", "anthropic/claude"),
  thinking: fc.constantFrom("low", "medium", "high"),
  speed: fc.constantFrom("standard", "fast", "ultrafast"),
});
const refused = { text: "Not supported", signedOut: false };

it("keeps the latest successful model settings through refusals and delayed stream echoes", async () => {
  await fc.assert(
    fc.property(
      pick,
      fc.array(fc.record({ next: pick, ok: fc.boolean(), echo: fc.boolean() })),
      (live, writes) => {
        let state: ChatChoice = { live, awaitingEcho: [] };
        let saved: Choice = live;
        const stream: Array<Choice> = [];
        for (const { next, ok, echo } of writes) {
          state = sendingChoice({ ...state, saving: next, failed: undefined }, next);
          expect(showingChoice(state)).toEqual(next);
          if (ok) {
            stream.push(next);
            saved = next;
          }
          const first = echo ? stream.shift() : undefined;
          if (first !== undefined) {
            state = observedChoice(state, first);
            expect(showingChoice(state)).toEqual(next);
          }
          state = answeredChoice(state, next, ok ? undefined : refused);
          state = observedChoice(state, { ...state.live });
          expect(showingChoice(state)).toEqual(saved);
          if (!ok && JSON.stringify(saved) !== JSON.stringify(next)) {
            expect(state.failed?.choice).toEqual(next);
          }
        }
        for (const choice of stream) {
          state = observedChoice(state, choice);
          expect(showingChoice(state)).toEqual(saved);
        }
        const external = { ...live, model: "another/device" };
        expect(showingChoice(observedChoice(state, external))).toEqual(external);
      },
    ),
  );
});

it("a late answer cannot undo a newer pick or a newer stream change", async () => {
  await fc.assert(
    fc.property(pick, pick, fc.boolean(), (first, next, ok) => {
      const live = { ...first, model: "original" };
      const sent = sendingChoice({ live, saving: first, awaitingEcho: [] }, first);
      const queued = answeredChoice({ ...sent, saving: next }, first, ok ? undefined : refused);
      expect(showingChoice(queued)).toEqual(next);
      expect(queued.failed).toBeUndefined();
      const changed = observedChoice(observedChoice(sent, first), live);
      expect(showingChoice(answeredChoice(changed, first))).toEqual(live);
    }),
  );
});
