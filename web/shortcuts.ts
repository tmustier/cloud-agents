export type Keys = { key: string; mod?: true; ctrl?: true; alt?: true; shift?: true };

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

const NAMES = new Map([
  ["ArrowUp", "↑"],
  ["ArrowDown", "↓"],
  ["Enter", "⏎"],
]);

/** The keys as this machine names them, such as ⌘ and K. */
export function keyNames({ key, mod, ctrl, alt, shift }: Keys): Array<string> {
  const held = [
    ctrl === true || (mod === true && !isMac) ? (isMac ? "⌃" : "Ctrl") : undefined,
    alt === true ? (isMac ? "⌥" : "Alt") : undefined,
    shift === true ? (isMac ? "⇧" : "Shift") : undefined,
    mod === true && isMac ? "⌘" : undefined,
  ].filter((name) => name !== undefined);
  return [...held, NAMES.get(key) ?? key.toUpperCase()];
}

/**
 * What has the keyboard: an agent's own machine, anything while a dialog is open, the message box with or without
 * something in it, any other field, or none of these.
 */
export type Focus = "desktop" | "dialog" | "message" | "empty message" | "field" | "page";

export function focusOf(page: Document): Focus {
  const element = page.activeElement;
  if (element?.matches(".desktop .screen *") === true) {
    return "desktop";
  }
  if (page.querySelector('dialog[open], [role="dialog"]') !== null) {
    return "dialog";
  }
  if (element?.matches('input, textarea, select, [contenteditable="true"]') !== true) {
    return "page";
  }
  if (element.closest(".box") === null) {
    return "field";
  }
  return /[^\s\u200B\uFEFF]/.test(element.textContent) ? "message" : "empty message";
}

/** The palette opens while writing too, as it changes nothing by itself. */
export const maySearch = (focus: Focus): boolean => focus !== "desktop" && focus !== "dialog";

/** Whether a shortcut may start, archive or leave an agent. */
export const mayAct = (focus: Focus): boolean => focus === "page" || focus === "empty message";

export function isPressed(event: KeyboardEvent, { key, mod, ctrl, alt, shift }: Keys): boolean {
  return (
    event.key.toLowerCase() === key.toLowerCase() &&
    event.metaKey === (mod === true && isMac) &&
    event.ctrlKey === (ctrl === true || (mod === true && !isMac)) &&
    event.altKey === (alt === true) &&
    event.shiftKey === (shift === true)
  );
}
