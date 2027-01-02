// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { FastMarkdown } from "../../web/fast-markdown.tsx";
import { preloadFastRender } from "../../web/fast-render.ts";

const CODE = "```sh\nnpm test\n";
const writeText = vi.fn<(text: string) => Promise<void>>();

beforeAll(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    async () => new Response(readFileSync("web/fast-render/fast_render.wasm")),
  );
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  await preloadFastRender();
});
afterAll(() => {
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
});

let close: (() => Promise<void>) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  writeText.mockReset().mockResolvedValue();
});
afterEach(async () => {
  await close?.();
  document.body.replaceChildren();
  vi.useRealTimers();
});

async function answer() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  close = () => act(async () => root.unmount());
  const show = (text: string, writing: boolean) =>
    act(async () => root.render(createElement(FastMarkdown, { text, writing, mode: "answer" })));
  const button = () => {
    const found = host.querySelector<HTMLButtonElement>("button[data-copy-state]");
    if (found === null) {
      throw new Error("No Copy button");
    }
    return found;
  };
  const press = async () => {
    button().click();
    await vi.advanceTimersByTimeAsync(300);
  };
  return { show, button, press };
}

const announced = () => document.querySelector("[aria-live]")?.textContent;

it("says that code was copied, and is ready again after a while", async () => {
  const { show, button, press } = await answer();
  await show(`${CODE}\`\`\``, false);
  await press();
  expect(writeText).toHaveBeenCalledWith("npm test");
  expect(announced()).toBe("Copied.");
  expect(button().dataset["copyState"]).toBe("copied");
  expect(button().title).toBe("Copied.");
  await vi.advanceTimersByTimeAsync(2000);
  expect(button().dataset["copyState"]).toBe("idle");
  expect(button().title).toBe("Copy");
});

it("says that code could not be copied, until the next press", async () => {
  const { show, button, press } = await answer();
  await show(`${CODE}\`\`\``, false);
  writeText.mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"));
  await press();
  expect(announced()).toContain("Could not copy");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(button().dataset["copyState"]).toBe("error");
  await press();
  expect(button().dataset["copyState"]).toBe("copied");
});

it("keeps showing that code was copied while the answer goes on", async () => {
  const { show, button, press } = await answer();
  await show(CODE, true);
  await press();
  await show(`${CODE}npm run check\n`, true);
  expect(button().dataset["elanorCopyValue"]).toContain("npm run check");
  expect(button().dataset["copyState"]).toBe("copied");
  expect(button().title).toBe("Copied.");
  await vi.advanceTimersByTimeAsync(2000);
  expect(button().dataset["copyState"]).toBe("idle");
});
