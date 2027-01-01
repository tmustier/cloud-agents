import { useEffect, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import type { Message } from "./draft.ts";

function sizeOf(message: Message): number {
  let total = 0;
  for (const part of message) {
    total += typeof part === "string" ? part.length : part.label.length + 4;
  }
  return total;
}

/** Marks the message box `data-roomy` while its text doesn't fit on one line beside the buttons. */
export function useRoomy(
  field: RefObject<HTMLElement | null>,
  message: Message,
  stops: boolean,
  voice: boolean,
): void {
  const previousSize = useRef(sizeOf(message));
  useLayoutEffect(() => {
    const size = sizeOf(message);
    const shrank = size < previousSize.current;
    previousSize.current = size;
    const element = field.current;
    if (element !== null && element.hasAttribute("data-roomy") && (size === 0 || shrank)) {
      fit(element);
    }
  }, [field, message]);
  useLayoutEffect(() => fit(field.current), [field, stops, voice]);
  useEffect(() => {
    const element = field.current;
    const prompt = element?.querySelector('[role="textbox"]');
    if (!element || !prompt) {
      return undefined;
    }
    const resized = new ResizeObserver(() => fit(element));
    resized.observe(element);
    resized.observe(prompt);
    return () => resized.disconnect();
  }, [field]);
}

function fit(field: HTMLElement | null): void {
  const prompt = field?.querySelector('[role="textbox"]');
  if (!field || !prompt) {
    return;
  }
  const { lineHeight, paddingBlockStart, paddingBlockEnd, paddingInlineStart, paddingInlineEnd } =
    getComputedStyle(prompt);
  const lines =
    (prompt.clientHeight - px(paddingBlockStart) - px(paddingBlockEnd)) / px(lineHeight);
  if (lines >= 1.5) {
    field.toggleAttribute("data-roomy", true);
    return;
  }
  if (!field.hasAttribute("data-roomy")) {
    return;
  }
  const written = document.createRange();
  written.selectNodeContents(prompt);
  const beside = [...field.querySelectorAll<HTMLElement>(":scope > button")]
    .filter((button) => button.offsetWidth > 0)
    .reduce(
      (left, button) => left - button.offsetWidth - px(getComputedStyle(field).columnGap),
      prompt.clientWidth - px(paddingInlineStart) - px(paddingInlineEnd),
    );
  field.toggleAttribute("data-roomy", written.getBoundingClientRect().width > beside);
}

const px = (length: string) => Number.parseFloat(length) || 0;
