import { useEffect, useEffectEvent, useState } from "react";
import type { RefObject } from "react";

// agent-default (not a user rule): 2026-12-29 — browsers repeat `dragover` while files are over the page, so without one for this long they have left.
const LEFT_MS = 1000;

const bringsFiles = ({ dataTransfer }: DragEvent): boolean =>
  dataTransfer?.types.includes("Files") ?? false;

/** Gives `take` the files dropped anywhere on the page. While some are over it, the chat around `box` that they are for. */
export function useFileDrop(
  box: RefObject<HTMLElement | null>,
  take: (files: Array<File>) => void,
): Element | null {
  const [chat, setChat] = useState<Element | null>(null);
  const onTake = useEffectEvent(take);
  useEffect(() => {
    const ended = new AbortController();
    const { signal } = ended;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      clearTimeout(timer);
      setChat(null);
    };
    signal.addEventListener("abort", () => clearTimeout(timer));
    window.addEventListener(
      "dragover",
      (event) => {
        if (!bringsFiles(event)) {
          return;
        }
        event.preventDefault();
        if (event.dataTransfer !== null) {
          event.dataTransfer.dropEffect = "copy";
        }
        setChat(box.current?.closest(".chat") ?? null);
        clearTimeout(timer);
        timer = setTimeout(leave, LEFT_MS);
      },
      { signal },
    );
    window.addEventListener(
      "dragleave",
      ({ relatedTarget }) => {
        if (relatedTarget === null) {
          leave();
        }
      },
      { signal },
    );
    window.addEventListener(
      "drop",
      (event) => {
        leave();
        if (!event.defaultPrevented && bringsFiles(event)) {
          event.preventDefault();
          onTake([...(event.dataTransfer?.files ?? [])]);
        }
      },
      { signal },
    );
    return () => ended.abort();
  }, [box]);
  return chat;
}
