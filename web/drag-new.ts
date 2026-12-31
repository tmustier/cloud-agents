import { useCallback, useEffect, useRef } from "react";
import type { MouseEvent, PointerEvent as ReactPointerEvent, RefObject } from "react";
import { go } from "./hooks.ts";
import { ONE_PANE } from "./panes.ts";
import { spendClick } from "./swipe.ts";
import { Stillness } from "./still.ts";

/** Explicit gesture phase for `useDragNew`. */
export type DragNewPhase = "idle" | "pending" | "dragging";

// agent-default (not a user rule): 2026-12-27 — how far the + moves before it is dragged rather than pressed.
const DRAG_PX = 8;
// agent-default (not a user rule): 2026-12-28 — a thumb slides further than a mouse while it presses.
const DRAG_TOUCH_PX = 28;
// agent-default (not a user rule): 2026-12-28 — how far beside the + a finger may lift and still have pressed it.
const NEAR_PX = 16;
// agent-default (not a user rule): 2026-12-27 — how near the list's top or bottom a dragged + scrolls it, and how far each frame.
const EDGE_PX = 56;
const EDGE_STEP_PX = 10;

/** Whether a point is on `box`, or near enough to be meant for it. */
const isAt = (box: DOMRect, x: number, y: number): boolean =>
  x > box.left - NEAR_PX &&
  x < box.right + NEAR_PX &&
  y > box.top - NEAR_PX &&
  y < box.bottom + NEAR_PX;

/** What a dragged + is over: the nearest element that names, in `data-new`, where a new agent there starts. */
function dropAt(x: number, y: number): HTMLElement | undefined {
  for (const element of document.elementsFromPoint(x, y)) {
    const found = element.closest<HTMLElement>("[data-new]");
    if (found !== null) {
      return found;
    }
  }
  return undefined;
}

/**
 * Lets a + be dragged, with a mouse or a finger, onto a group of the list whose element names in `data-new` where a
 * new agent there starts. A press runs `onPress`, also when the finger slid a little.
 */
export function useDragNew(scroller: RefObject<HTMLElement | null>, onPress: () => void) {
  const spent = useRef(false);
  const session = useRef<{ phase: DragNewPhase; cancel: () => void }>({
    phase: "idle",
    cancel: () => {},
  });

  useEffect(() => () => session.current.cancel(), []);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || !event.isPrimary) {
        return;
      }
      session.current.cancel();
      spent.current = false;
      const button = event.currentTarget;
      const { pointerId, pointerType, clientX: fromX, clientY: fromY } = event;
      const from = button.getBoundingClientRect();
      const dragsFrom = pointerType === "mouse" ? DRAG_PX : DRAG_TOUCH_PX;
      const ended = new AbortController();
      const { signal } = ended;
      let phase: DragNewPhase = "pending";
      let at = { x: fromX, y: fromY };
      let hasLeftEdges = false;
      let over: HTMLElement | undefined;
      let frame = 0;

      const mark = (next: HTMLElement | undefined) => {
        if (next !== over) {
          over?.removeAttribute("data-drop");
          next?.setAttribute("data-drop", "");
          over = next;
        }
      };
      const still = new Stillness();
      const putBack = () => {
        cancelAnimationFrame(frame);
        frame = 0;
        mark(undefined);
        button.style.translate = "";
      };
      const edgeScroll = () => {
        if (phase !== "dragging") {
          frame = 0;
          return;
        }
        const list = scroller.current;
        if (list !== null) {
          const { top, bottom } = list.getBoundingClientRect();
          const isNearTop = at.y < top + EDGE_PX;
          const isNearBottom = at.y > bottom - EDGE_PX;
          // The + starts at an edge of the list; it scrolls only once it has been away from them.
          hasLeftEdges ||= !isNearTop && !isNearBottom;
          const by = !hasLeftEdges
            ? 0
            : isNearTop
              ? -EDGE_STEP_PX
              : isNearBottom
                ? EDGE_STEP_PX
                : 0;
          if (by !== 0) {
            const before = list.scrollTop;
            list.scrollBy(0, by);
            if (list.scrollTop !== before && pointerType !== "mouse") {
              // A finger that rests at an edge has the list go by.
              still.moved(putBack);
            }
            mark(dropAt(at.x, at.y));
          }
        }
        frame = requestAnimationFrame(edgeScroll);
      };
      const finish = (drops: boolean) => {
        if (phase === "idle") {
          return;
        }
        const wasDragging = phase === "dragging";
        phase = "idle";
        session.current = { phase: "idle", cancel: () => {} };
        ended.abort();
        still.over();
        cancelAnimationFrame(frame);
        frame = 0;
        const address = drops && wasDragging ? dropAt(at.x, at.y)?.dataset["new"] : undefined;
        mark(undefined);
        button.style.translate = "";
        delete button.dataset["dragging"];
        delete document.documentElement.dataset["draggingNew"];
        spent.current = wasDragging || pointerType !== "mouse";
        if (!drops) {
          return;
        }
        if (spent.current) {
          spendClick();
        }
        if (address !== undefined) {
          go(address);
        } else if (spent.current && isAt(from, at.x, at.y)) {
          // A browser makes no click of a touch that slid, so a finger's press is told by where it lifts.
          onPress();
        }
      };
      const move = (moved: PointerEvent) => {
        if (moved.pointerId !== pointerId || phase === "idle") {
          return;
        }
        at = { x: moved.clientX, y: moved.clientY };
        if (phase === "pending") {
          if (Math.hypot(at.x - fromX, at.y - fromY) < dragsFrom) {
            return;
          }
          phase = "dragging";
          session.current.phase = "dragging";
          button.dataset["dragging"] = "";
          document.documentElement.dataset["draggingNew"] = "";
        }
        if (frame === 0) {
          frame = requestAnimationFrame(edgeScroll);
        }
        if (pointerType !== "mouse") {
          still.moved(putBack);
        }
        moved.preventDefault();
        button.style.translate = `${at.x - fromX}px ${at.y - fromY}px`;
        mark(dropAt(at.x, at.y));
      };
      const up = (released: PointerEvent) => {
        if (released.pointerId === pointerId) {
          at = { x: released.clientX, y: released.clientY };
          finish(true);
        }
      };
      /** The first finger of a new touch says that this one has left, though iOS may not have. */
      const another = (pressed: PointerEvent) => {
        if (pressed !== event.nativeEvent && pressed.isPrimary) {
          finish(false);
        }
      };
      const cancel = (cancelled: PointerEvent) => {
        if (cancelled.pointerId === pointerId) {
          finish(false);
        }
      };
      const key = (pressed: KeyboardEvent) => {
        if (pressed.key === "Escape" && phase === "dragging") {
          pressed.preventDefault();
          pressed.stopPropagation();
          finish(false);
        }
      };
      const abort = () => finish(false);
      session.current = { phase: "pending", cancel: abort };
      const layout = window.matchMedia(ONE_PANE);
      layout.addEventListener("change", abort, { signal });
      window.addEventListener("pointerdown", another, { signal });
      window.addEventListener("pointermove", move, { signal });
      window.addEventListener("pointerup", up, { signal });
      window.addEventListener("pointercancel", cancel, { signal });
      window.addEventListener("blur", abort, { signal });
      window.addEventListener("keydown", key, { capture: true, signal });
    },
    [scroller, onPress],
  );

  const onClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (spent.current && event.detail !== 0) {
        event.preventDefault();
        return;
      }
      onPress();
    },
    [onPress],
  );

  return { onPointerDown, onClick };
}
