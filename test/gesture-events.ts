import { vi } from "vite-plus/test";

/** The document in Node is the one stubbed here, not the Worker's HTMLRewriter. */
declare const document: {
  createElement(name: "button"): EventTarget & HTMLButtonElement;
  createElement(name: string): EventTarget & HTMLElement;
};

export function gestureDocument() {
  const doc = Object.assign(new EventTarget(), { createElement: () => new EventTarget() });
  vi.stubGlobal("document", doc);
  return document;
}
