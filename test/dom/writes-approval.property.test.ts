// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Approval } from "../../web/api.ts";
import { fc } from "../property.ts";

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion"),
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
import { api } from "../../web/api.ts";
import { ApprovalCard, ApprovalCards } from "../../web/approvals.tsx";
import { callOf } from "../../web/call-key.ts";
import { HeldPresses, useHeld } from "../../web/held.tsx";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function View({ approval, focus }: { approval: Approval; focus: boolean }) {
  const { sent, presses } = useHeld();
  const key = callOf(approval);
  if (focus) {
    return sent.has(key) || presses.has(key)
      ? null
      : createElement(ApprovalCard, { approval, asker: undefined, isFirst: true, leaves: true });
  }
  return createElement(ApprovalCards, {
    approvals: { waiting: sent.has(key) ? [] : [approval], problem: undefined },
  });
}

it("Undo and a failed approval return the edited email and retry sends exactly those edits", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const decide = vi.spyOn(api, "decide");
  const word = fc.constantFrom("Tea", "🍵", "é", "a & b", "שלום");
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.nat(),
      word,
      word,
      async (focus, undo, own, id, subject, body) => {
        const approval: Approval = {
          agentId: "agent",
          taskId: "task",
          key: "mail",
          tool: "gmail__send_message",
          arguments: { to: ["venue@example.com"], subject: "Saturday", body: "Hello" },
          draft: { mail: "gmail", isOwnSend: own },
          until: Date.now() + 60_000,
        };
        const box = document.createElement("div");
        document.body.append(box);
        const root = createRoot(box);
        const to = `guest${id}@example.org`;
        const click = (label: string) => {
          const button = [...box.querySelectorAll("button")].find((one) =>
            one.textContent.trim().startsWith(label),
          );
          if (!button) {
            throw new Error(`Missing ${label}`);
          }
          button.click();
        };
        const fields = () => [
          ...box.querySelectorAll<HTMLTextAreaElement>(".letter-line textarea"),
        ];
        const text = () => box.querySelector(".letter[contenteditable]");
        const send = () => click(own ? "Send" : "Approve edits");
        const pending = Promise.withResolvers<void>();
        decide.mockReset().mockReturnValue(pending.promise);
        try {
          await act(async () =>
            root.render(createElement(HeldPresses, null, createElement(View, { approval, focus }))),
          );
          expect(fields().map((field) => field.value)).toEqual(["venue@example.com", "Saturday"]);
          for (const [i, field] of fields().entries()) {
            await act(async () => {
              Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
                field,
                i === 0 ? to : subject,
              );
              field.dispatchEvent(new Event("input", { bubbles: true }));
            });
          }
          await act(async () => {
            const editor = text();
            if (!editor) {
              throw new Error("Missing editor");
            }
            editor.replaceChildren(body);
            editor.dispatchEvent(new Event("input", { bubbles: true }));
            send();
          });
          expect(text()).toBeNull();
          expect(decide).not.toHaveBeenCalled();
          const dispatch = async () => {
            await act(async () => {
              vi.advanceTimersByTime(10_000);
            });
            expect(decide).toHaveBeenLastCalledWith(approval, true, {
              edit: { to: [to], subject, body },
            });
            expect(text()).toBeNull();
          };
          if (undo) {
            await act(async () => click("Undo"));
          } else {
            await dispatch();
            await act(async () => pending.reject(new Error("Refused")));
            expect(box.querySelector("[role=alert]")?.textContent).toContain("Refused");
          }
          expect(fields().map((field) => field.value)).toEqual([to, subject]);
          expect(text()?.textContent).toBe(body);
          decide.mockResolvedValue(undefined);
          await act(async () => send());
          await dispatch();
          expect(decide).toHaveBeenCalledTimes(undo ? 1 : 2);
        } finally {
          pending.resolve();
          await act(async () => root.unmount());
          box.remove();
        }
      },
    ),
  );
});
