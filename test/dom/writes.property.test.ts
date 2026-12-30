// @vitest-environment jsdom
import { act as reactAct, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../../clients/pi-roam/shared/agent-row.ts";
import { fc } from "../property.ts";

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
import { api } from "../../web/api.ts";
import { HeldPresses, HOLD_MS } from "../../web/held.tsx";
import { Questions } from "../../web/questions.tsx";
import { Act, SaveForm } from "../../web/settings-part.tsx";

const act = (work: () => void | Promise<void>) =>
  reactAct(async () => {
    await work();
  });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup() {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const click = (label: string) => {
    const button = [...box.querySelectorAll("button")].find((one) =>
      one.textContent?.trim().startsWith(label),
    );
    if (!button) {
      throw new Error(`No ${label} button`);
    }
    button.click();
  };
  return {
    box,
    root,
    click,
    close: () =>
      act(() => {
        root.unmount();
        box.remove();
      }),
  };
}

it("one pending form write excludes every other submit and beside action until it answers", async () => {
  const methods = fc.constantFrom("Remove", "Save", "enter");
  await fc.assert(
    fc.asyncProperty(methods, fc.array(methods), fc.boolean(), async (first, more, refused) => {
      const { box, root, click, close } = setup();
      const entered = (how: string) => {
        if (how === "enter") {
          box.querySelector("form")?.requestSubmit();
        } else {
          click(how);
        }
      };
      const pending = Promise.withResolvers<void>();
      const calls: Array<string> = [];
      const send = (name: string) => () => {
        calls.push(name);
        return pending.promise;
      };
      try {
        const fields = {
          isReady: true,
          save: send("Save"),
          beside: createElement(Act, { label: "Remove", run: send("Remove") }),
          children: null,
        };
        await act(() => root.render(createElement(SaveForm, fields)));
        await act(() => entered(first));
        await act(() => {
          for (const how of more) {
            entered(how);
          }
        });
        expect(calls).toEqual([first === "Remove" ? "Remove" : "Save"]);
        await act(async () => {
          if (refused) {
            pending.reject(new Error("Out of date"));
          } else {
            pending.resolve();
          }
          await Promise.resolve();
        });
        expect(box.querySelector("[role=alert] > p")?.textContent?.trim()).toBe(
          refused ? "Out of date" : undefined,
        );
        await act(() => entered(first === "Remove" ? "Save" : "Remove"));
        expect(calls).toHaveLength(2);
      } finally {
        pending.resolve();
        await close();
      }
    }),
  );
});

const asking: AgentRow = {
  id: "a",
  name: "A",
  task: "Sign in",
  model: "example",
  status: "idle",
  pendingApprovals: 0,
  createdAt: 1,
  updatedAt: 1,
  usageCost: 0,
};

it("a secret survives taking Skip back and refusing it, but not a completed answer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(api, "allSecrets").mockResolvedValue([]);
  const skip = vi.spyOn(api, "skip");
  const gave = vi.spyOn(api, "give").mockResolvedValue(undefined);
  const answer = vi.spyOn(api, "answer").mockResolvedValue(undefined);
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.boolean(), { minLength: 1 }),
      fc.boolean(),
      async (refusals, fill) => {
        const { box, root, click, close } = setup();
        const stale = Promise.withResolvers<void>();
        const onAnswered = vi.fn(() => stale.promise);
        gave.mockClear();
        answer.mockClear();
        const ask = {
          id: "one",
          question: "Ready?",
          options: [],
          ...(fill
            ? {
                fill: {
                  site: "example.org",
                  fields: [{ label: "Password", kind: "password" as const }],
                },
              }
            : { secret: { name: "EXAMPLE", use: { kind: "env" as const } } }),
        };
        try {
          await act(() =>
            root.render(
              createElement(
                HeldPresses,
                null,
                createElement(Questions, { agent: { ...asking, asks: [ask] }, onAnswered }),
              ),
            ),
          );
          const input = () => box.querySelector<HTMLInputElement>("input[type=password]");
          const field = input();
          if (!field) {
            throw new Error("Missing field");
          }
          await act(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
              field,
              "sample",
            );
            field.dispatchEvent(new Event("input", { bubbles: true }));
          });
          for (const refused of refusals) {
            const pending = Promise.withResolvers<void>();
            skip.mockImplementation(() => pending.promise);
            await act(() => click("Skip"));
            if (refused) {
              await act(() => {
                vi.advanceTimersByTime(HOLD_MS);
              });
              expect(box.querySelector("[role=status]")?.textContent).toContain("Sending");
              await act(async () => {
                pending.reject(new Error("Could not skip"));
                await Promise.resolve();
              });
              expect(box.querySelector("[role=alert]")?.textContent).toContain("Could not skip");
            } else {
              await act(() => click("Undo"));
            }
            expect(input()?.value).toBe("sample");
          }
          if (fill) {
            await act(() => click("Fill it in"));
            expect(gave).toHaveBeenCalledOnce();
            expect(answer).toHaveBeenCalledOnce();
          } else {
            skip.mockResolvedValue(undefined);
            await act(() => click("Skip"));
            await act(() => {
              vi.advanceTimersByTime(HOLD_MS);
            });
          }
          expect(onAnswered).toHaveBeenCalledOnce();
          expect(input()).toBeNull();
          expect(box.querySelector("[role=status]")).toBeNull();
        } finally {
          stale.resolve();
          await close();
        }
      },
    ),
  );
});
