// @vitest-environment jsdom
import { act as reactAct, createElement, createRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Composer } from "@earendil-works/elanor-react";
import type { ComposerActions } from "@earendil-works/elanor-react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { toSend } from "../../web/draft.ts";
import type { Message, MessageChip } from "../../web/draft.ts";
import { Suggestions } from "../../web/suggestions.tsx";

vi.hoisted(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  if (typeof Element.prototype.getAnimations !== "function") {
    Element.prototype.getAnimations = () => [];
  }
  if (typeof Range.prototype.getBoundingClientRect !== "function") {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
  if (typeof Range.prototype.getClientRects !== "function") {
    Range.prototype.getClientRects = () => document.createElement("div").getClientRects();
  }
});

const act = (work: () => void | Promise<void>) =>
  reactAct(async () => {
    await work();
  });

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

it("clears stale files on reopen and when a subsequent listFiles() call fails", async () => {
  const first = Promise.withResolvers<Array<string>>();
  const second = Promise.withResolvers<Array<string>>();
  const listFiles = vi
    .fn<() => Promise<Array<string>>>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);

  const actionsRef = createRef<ComposerActions<MessageChip> | null>();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  function Harness() {
    const [value, setValue] = useState<Message>([]);
    return createElement(
      Composer.Root<MessageChip>,
      {
        value,
        onValueChange: setValue,
        toText: (v) => toSend(v).text,
        renderChip: () => null,
        actionsRef,
      },
      createElement(
        Composer.InputGroup,
        null,
        createElement(Suggestions, { listFiles, commands: [], actionsRef }),
        createElement(Composer.Prompt, { "aria-label": "Prompt" }),
      ),
    );
  }

  const typePrompt = async (text: string) => {
    const textbox = host.querySelector<HTMLElement>('[role="textbox"]');
    if (textbox === null) {
      throw new Error("textbox missing");
    }
    await act(() => {
      textbox.focus();
      textbox.textContent = text;
      const range = document.createRange();
      range.selectNodeContents(textbox);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      textbox.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
    });
  };

  try {
    await act(() => root.render(createElement(Harness)));
    await typePrompt("@");
    expect(document.body.textContent).toContain("Opening the agent's machine…");

    // First load succeeds.
    await act(async () => {
      first.resolve(["src/app.ts", "README.md"]);
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain("src/app.ts");

    // Close `@` suggestions.
    await typePrompt("hello");
    expect(document.body.textContent).not.toContain("src/app.ts");

    // Reopen `@`: must NOT show stale `src/app.ts` while second load is in flight.
    await typePrompt("@");
    expect(document.body.textContent).not.toContain("src/app.ts");
    expect(document.body.textContent).toContain("Opening the agent's machine…");

    // Second load fails: must show the error, not stale files.
    await act(async () => {
      second.reject(new Error("Sandbox unavailable"));
      await Promise.resolve();
    });
    expect(document.body.textContent).not.toContain("src/app.ts");
    expect(document.body.textContent).toContain("Sandbox unavailable");
  } finally {
    await act(() => root.unmount());
  }
});
