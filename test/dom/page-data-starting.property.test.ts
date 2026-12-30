// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../../clients/pi-roam/shared/agent-row.ts";
import {
  beginStart,
  isSpoken,
  rowIdOf,
  useStartedPath,
  useStartWaits,
  useWithStarting,
} from "../../web/starting.ts";
import { fc } from "../property.ts";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
afterAll(() => {
  vi.unstubAllGlobals();
});

const words = fc.string({ unit: "grapheme", maxLength: 12 });

it("shows a start once, ends the wait and resolves every retry address to the same agent", async () => {
  let run = 0;
  await fc.assert(
    fc.asyncProperty(
      words,
      fc.boolean(),
      fc.boolean(),
      fc.integer({ min: 1, max: 4 }),
      async (task, spoken, listFirst, attempts) => {
        const id = `agent-${++run}`;
        const requestId = `new:${id}:1`;
        const row: AgentRow = {
          id,
          requestId,
          task,
          name: "Listed",
          model: "test",
          status: "idle",
          usageCost: 0,
          pendingApprovals: 0,
          createdAt: 1,
          updatedAt: 1,
        };
        const of = { task, model: row.model };
        const first = beginStart(of, spoken);
        first.asked(requestId);
        first.waits("offline", requestId);
        const root = createRoot(document.createElement("div"));
        let listed: Array<AgentRow> = [];
        let visible: ReadonlyArray<AgentRow> | undefined;
        let path: string | undefined;
        let waiting: string | undefined;
        function Page({ temporary }: { temporary: string }) {
          visible = useWithStarting(listed);
          path = useStartedPath(temporary);
          waiting = useStartWaits(visible?.[0]?.id ?? "")?.why;
          return null;
        }
        const render = (temporary: string) =>
          act(async () => root.render(createElement(Page, { temporary })));
        try {
          await render(first.id);
          expect(path).toBeUndefined();
          expect(waiting).toBe("offline");
          if (listFirst) {
            listed = [row];
            await render(first.id);
          } else {
            await act(async () => first.confirm(id));
          }
          expect(visible?.map((one) => one.id)).toEqual([id]);
          expect(waiting).toBeUndefined();
          expect(first.agent()).toBe(id);
          expect(path).toBe(`/a/${id}`);
          expect(isSpoken(id)).toBe(spoken);
          for (let i = 1; i < attempts; i += 1) {
            let retry = first;
            await act(async () => {
              retry = beginStart(of, spoken);
              retry.asked(requestId);
              if (!listFirst) {
                retry.confirm(id);
              }
            });
            await render(retry.id);
            expect(retry.agent()).toBe(id);
            await act(async () => retry.confirm(id));
            expect(path).toBe(`/a/${id}`);
            expect(visible?.map((one) => one.id)).toEqual([id]);
          }
          listed = [row];
          await render(first.id);
          await act(async () => {
            first.confirm(id);
            first.fail();
          });
          expect(visible).toBe(listed);
          expect(rowIdOf(id)).toBe(first.id);
          expect(path).toBe(`/a/${id}`);
        } finally {
          listed = [row];
          await render(first.id);
          await act(async () => root.unmount());
        }
      },
    ),
  );
});
