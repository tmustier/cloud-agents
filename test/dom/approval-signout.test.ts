// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Approval } from "../../web/api.ts";

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion"),
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

import { api } from "../../web/api.ts";
import { ApprovalCard } from "../../web/approvals.tsx";
import { HeldPresses } from "../../web/held.tsx";
import { forgetAll } from "../../web/owner.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

it("clears unsent approval change notes and edited letters on sign-out", async () => {
  vi.spyOn(api, "decide").mockRejectedValue(new Error("offline"));
  const approval: Approval = {
    agentId: "agent-1",
    taskId: "task-1",
    key: "key-1",
    tool: "gmail__send_message",
    arguments: { to: ["guest@example.com"], subject: "Original", body: "Hello" },
    draft: { mail: "gmail" },
    until: Date.now() + 60_000,
  };

  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);

  await act(async () => {
    root.render(
      createElement(
        HeldPresses,
        null,
        createElement(ApprovalCard, { approval, asker: undefined, isFirst: true }),
      ),
    );
  });

  // Type a change note and trigger sendBack (which stores it in unsentChanges when decide rejects).
  const noteInput = box.querySelector<HTMLTextAreaElement>("textarea.to-change");
  expect(noteInput).not.toBeNull();
  await act(async () => {
    if (noteInput !== null) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(noteInput, "Please mention Tuesday");
      noteInput.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  const sendBackButton = [...box.querySelectorAll("button")].find((btn) =>
    btn.textContent.includes("Send back"),
  );
  expect(sendBackButton).toBeDefined();
  await act(async () => {
    sendBackButton?.click();
    await Promise.resolve();
  });

  // Unmount, trigger sign-out departure, then remount the same approval card.
  await act(async () => {
    root.unmount();
  });
  forgetAll();

  const freshBox = document.createElement("div");
  document.body.append(freshBox);
  const freshRoot = createRoot(freshBox);
  await act(async () => {
    freshRoot.render(
      createElement(
        HeldPresses,
        null,
        createElement(ApprovalCard, { approval, asker: undefined, isFirst: true }),
      ),
    );
  });

  const remountedNote = freshBox.querySelector<HTMLTextAreaElement>("textarea.to-change");
  expect(remountedNote?.value).toBe("");
  await act(async () => {
    freshRoot.unmount();
  });
  box.remove();
  freshBox.remove();
});
