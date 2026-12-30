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
  if (element?.matches(".desktop .screen *, .terminal *") === true) {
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

/** Whether a letter alone is a shortcut: only while no field would take it. */
export const mayPress = (focus: Focus): boolean => focus === "page";

/** What single keys do, by the name of the command: those that Superhuman and Linear share, where they have one. */
export const SINGLE: ReadonlyMap<string, string> = new Map([
  ["next", "j"],
  ["previous", "k"],
  ["reply", "r"],
  ["send-answers", "Enter"],
  ["approve", "y"],
  ["refuse", "d"],
  ["archive", "e"],
  ["pin", "p"],
  ["later", "h"],
  ["unread", "u"],
  ["undo", "z"],
  ["changes", "c"],
  ["new", "n"],
  ["focus", "f"],
  ["keys", "?"],
  ...Array.from({ length: 9 }, (_, index): [string, string] => [
    `answer-${index + 1}`,
    String(index + 1),
  ]),
]);

/** The command among `names` that a press of one key alone is for. */
export function singleKeyOf(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">,
  names: ReadonlyArray<string>,
): string | undefined {
  return event.metaKey || event.ctrlKey || event.altKey
    ? undefined
    : names.find((name) => SINGLE.get(name) === event.key);
}
