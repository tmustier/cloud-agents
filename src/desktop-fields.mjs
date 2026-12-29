import { once } from "node:events";
import process from "node:process";
import { setTimeout } from "node:timers/promises";

// agent-default (not a user rule): 2026-12-29 — pick up scrolling, new tabs and form changes in the sandbox.
const REFRESH_MS = 200;
process.title = "desktop-fields";
const CHROME = "http://127.0.0.1:9222";
const EMPTY = { width: 1, height: 1, rects: [] };

// Chrome's Wayland output has scale 1. Page zoom changes devicePixelRatio and the inner dimensions in CSS pixels,
// but not the outer window or the screen. For a smaller window Wayland hides its actual position: screenX/Y
// can be where Chrome asked for the window rather than where the compositor put it.
const MEASURE = `(() => {
  if (document.hidden || !document.hasFocus() || screenX || screenY ||
      screen.width !== outerWidth || screen.height !== outerHeight) return null;
  const rects = [];
  const text = new Set(["text", "email", "password", "tel", "url", "number", "search"]);
  const scan = (root, x, y, clip) => {
    for (const node of root.querySelectorAll("*")) {
      if (node.shadowRoot) scan(node.shadowRoot, x, y, clip);
      const frame = node.localName === "iframe" || node.localName === "frame";
      const field = node.localName === "label" ? node.control : node;
      if (!field || (!frame && !(field.localName === "input" && text.has(field.type)) && field.localName !== "textarea" &&
          !(field.hasAttribute("contenteditable") && field.isContentEditable))) continue;
      if (field.matches(":disabled, [readonly]") || field.inputMode === "none" ||
          !node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
          (field !== node && !field.checkVisibility({ visibilityProperty: true }))) continue;
      const box = node.getBoundingClientRect();
      const left = Math.max(clip.left, x + box.left);
      const top = Math.max(clip.top, y + box.top);
      const right = Math.min(clip.right, x + box.right);
      const bottom = Math.min(clip.bottom, y + box.bottom);
      if (right <= left || bottom <= top) continue;
      const hit = root.elementFromPoint((left + right) / 2 - x, (top + bottom) / 2 - y);
      if (!node.contains(hit)) continue;
      if (frame) {
        if (node.contentDocument) scan(node.contentDocument, x + box.left + node.clientLeft, y + box.top + node.clientTop,
          { left, top, right, bottom });
      } else {
        rects.push([screenX + left * devicePixelRatio, screenY + outerHeight + (top - innerHeight) * devicePixelRatio,
          (right - left) * devicePixelRatio, (bottom - top) * devicePixelRatio]);
      }
    }
  };
  scan(document, 0, 0, { left: 0, top: 0, right: innerWidth, bottom: innerHeight });
  return { width: screen.width, height: screen.height, rects };
})()`;

async function openPage(id, signal) {
  const socket = new WebSocket(`ws://127.0.0.1:9222/devtools/page/${encodeURIComponent(id)}`);
  let last = 0;
  const send = async (method, params, timeout) => {
    const next = ++last;
    socket.send(JSON.stringify({ id: next, method, params }));
    for (;;) {
      const [event] = await once(socket, "message", { signal: timeout });
      const answer = JSON.parse(event.data);
      if (answer.id === next) {
        if (answer.error) {
          throw new Error("Chrome changed page");
        }
        return answer.result;
      }
    }
  };
  try {
    await once(socket, "open", { signal });
    const { frameTree } = await send("Page.getFrameTree", {}, signal);
    const { executionContextId } = await send(
      "Page.createIsolatedWorld",
      {
        frameId: frameTree.frame.id,
        worldName: "desktop-fields",
      },
      signal,
    );
    return {
      id,
      close: () => socket.close(),
      measure: async (timeout) => {
        const { result } = await send(
          "Runtime.evaluate",
          {
            expression: MEASURE,
            contextId: executionContextId,
            returnByValue: true,
          },
          timeout,
        );
        return result.value ?? EMPTY;
      },
    };
  } catch (error) {
    socket.close();
    throw error;
  }
}

let previous;
let page;
for (;;) {
  let geometry = EMPTY;
  try {
    // agent-default (not a user rule): 2026-12-29 — forget stale boxes if Chrome stops answering.
    const signal = AbortSignal.timeout(1000);
    // Chrome lists the front tab first, even when another tab emulates focus for automation.
    const targets = await (await fetch(`${CHROME}/json/list`, { signal })).json();
    const id = targets.find((target) => target.type === "page")?.id;
    if (id !== page?.id) {
      page?.close();
      page = id ? await openPage(id, signal) : undefined;
    }
    if (page) {
      geometry = await page.measure(signal);
    }
  } catch {
    // A navigation destroys the isolated world. The desktop can also outlive Chrome.
    page?.close();
    page = undefined;
  }
  const line = JSON.stringify({ type: "desktop-fields", ...geometry });
  if (line !== previous) {
    if (!process.stdout.write(`${line}\n`)) {
      await once(process.stdout, "drain");
    }
    previous = line;
  }
  await setTimeout(REFRESH_MS);
}
