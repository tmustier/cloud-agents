// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Approval } from "../../web/api.ts";
import { fc } from "../property.ts";

const screen = vi.hoisted(() => {
  const now = { isNarrow: true };
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query.includes("reduced-motion") || (query.includes("width") && now.isNarrow);
    },
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return now;
});
import { api } from "../../web/api.ts";
import { ApprovalCard } from "../../web/approvals.tsx";
import { HeldPresses } from "../../web/held.tsx";

Object.assign(HTMLElement.prototype, { showPopover() {}, hidePopover() {} });

afterEach(() => {
  vi.restoreAllMocks();
});

const write = (field: HTMLTextAreaElement, text: string) => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

const text = fc.constantFrom("Tea", "🍵", "a & b", "שלום", "two\nlines");
const step = fc.oneof(
  fc.record({ does: fc.constant("note" as const), text: fc.oneof(text, fc.constant("")) }),
  fc.record({ does: fc.constant("edit" as const), text }),
  fc.constant({ does: "discard" as const }),
  fc.constant({ does: "open" as const }),
  fc.constant({ does: "shut" as const }),
);

it("An approval has the same ways to answer on its card and on the whole screen, after any edits and notes", async () => {
  const decide = vi.spyOn(api, "decide").mockResolvedValue(undefined);
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.array(step, { maxLength: 10 }),
      async (isNarrow, isMail, isLong, steps) => {
        screen.isNarrow = isNarrow;
        decide.mockClear();
        const body = isLong ? "A line\n".repeat(60) : "Hello";
        const approval: Approval = {
          agentId: "agent",
          taskId: "task",
          key: crypto.randomUUID(),
          tool: isMail ? "gmail__send_message" : "notes__create_page",
          arguments: isMail
            ? { to: ["venue@example.com"], subject: "Saturday", body }
            : { title: "Saturday", body },
          ...(isMail && { draft: { mail: "gmail", isOwnSend: true } }),
          until: Date.now() + 60_000,
        };
        const box = document.createElement("div");
        document.body.append(box);
        const root = createRoot(box);
        const find = (selector: string) => box.querySelector<HTMLElement>(selector);
        const button = (label: string) =>
          [...box.querySelectorAll("button")].find((one) => one.textContent.startsWith(label));
        const field = () => box.querySelector<HTMLTextAreaElement>(".to-change");
        const subject = () =>
          [...box.querySelectorAll("label")]
            .find((one) => one.textContent.startsWith("Subject"))
            ?.querySelector("textarea");
        let note = "";
        let isEdited = false;
        const check = () => {
          const shown = ["Send back", "Don’t", "Discard edits"].filter((one) => button(one));
          const hasYes = [...box.querySelectorAll("button")].some((one) =>
            /^(?:Send|Approve)(?! back)/.test(one.textContent),
          );
          const isNoted = !isEdited && note !== "";
          expect({ shown, hasYes, note: field()?.value }).toEqual({
            shown: [isEdited ? "Discard edits" : isNoted ? "Send back" : "Don’t"],
            hasYes: !isNoted,
            note: isEdited ? undefined : note,
          });
          if (find("[data-full]") !== null) {
            const scrolls = find(".approval-rest");
            expect(
              [field(), button(shown[0] ?? "")].filter((one) => scrolls?.contains(one ?? null)),
            ).toEqual([]);
          }
        };
        try {
          await act(async () =>
            root.render(
              createElement(
                HeldPresses,
                null,
                createElement(ApprovalCard, { approval, asker: undefined, isFirst: true }),
              ),
            ),
          );
          check();
          for (const one of steps) {
            await act(async () => {
              if (one.does === "note") {
                const to = field();
                if (to !== null) {
                  write(to, one.text);
                  note = one.text;
                }
              } else if (one.does === "edit") {
                const to = subject();
                if (to) {
                  write(to, one.text);
                  isEdited = true;
                }
              } else if (one.does === "discard") {
                button("Discard edits")?.click();
                isEdited = false;
              } else if (one.does === "open") {
                (
                  find(".letter-preview") ??
                  find("[aria-label='Full screen']") ??
                  button("Read all of it")
                )?.click();
              } else {
                find("[aria-label='Back to the small card']")?.click();
              }
            });
            check();
          }
          if (!isEdited && note !== "") {
            await act(async () => button("Send back")?.click());
            expect(decide.mock.calls).toEqual([[approval, false, { reason: note.trim() }]]);
          }
        } finally {
          await act(async () => root.unmount());
          box.remove();
        }
      },
    ),
  );
});
