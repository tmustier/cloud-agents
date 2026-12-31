import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { AgentNode } from "../clients/pi-roam/shared/agent-tree.ts";
import { note } from "./note.ts";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { elementOf, SLOP, spendClick } from "./swipe.ts";
import { whenRested } from "./rest-timer.ts";
import { Stillness } from "./still.ts";

// agent-default (not a user rule): 2026-12-31 — how long a finger rests on a pinned row before it picks it up, as iOS has it for its lists.
export const PICK_UP_MS = 400;
// agent-default (not a user rule): 2026-12-31 — how far a mouse moves a pinned row before it is dragged rather than clicked.
const MOUSE_PX = 4;
// agent-default (not a user rule): 2026-12-31 — how long a dropped row takes to settle into its place.
const SETTLE_MS = 180;
// agent-default (not a user rule): 2026-12-31 — how long Android vibrates as a row is picked up.
const PICK_UP_VIBRATE_MS = 10;

/** The link of the row a press on `target` would pick up, among the rows of `list`. */
function linkOf(list: HTMLElement, target: Element): HTMLElement | undefined {
  const item = target.closest("li");
  if (item?.parentElement !== list || target.closest(".behind, button") !== null) {
    return undefined;
  }
  const link = item.querySelector<HTMLElement>(":scope > .row > a[data-agent]");
  return link?.contains(target) === true ? link : undefined;
}

/** Whether a finger on `target` is on a row that it can pick up, which leaves it no time to swipe after that. */
export const picksUp = (target: Element): boolean => {
  const list = target.closest<HTMLElement>("[data-reorder]");
  return list !== null && list.children.length > 1 && linkOf(list, target) !== undefined;
};

/** The ids in `order` with the one at `from` put at `to`. */
function moved(order: ReadonlyArray<string>, from: number, to: number): Array<string> {
  const next = order.toSpliced(from, 1);
  const id = order[from];
  return id === undefined ? next : next.toSpliced(to, 0, id);
}

/**
 * Lets the rows of a list be put in another order: a finger rests on one to pick it up, a mouse drags it straight away,
 * and the others make room where it goes. They show in the new order at once, and in the one `save` makes from then on.
 */
export function useRowOrder(
  nodes: ReadonlyArray<AgentNode>,
  isOn: boolean,
  save: (order: ReadonlyArray<string>) => Promise<void>,
) {
  const [list, setList] = useState<HTMLUListElement | null>(null);
  const [put, setPut] = useState<{ order: ReadonlyArray<string>; saved: boolean }>();
  const [problem, setProblem] = useState<Problem>();
  const [savedWith, setSavedWith] = useState<ReadonlyArray<AgentNode>>();
  if (put?.saved === true && savedWith !== nodes) {
    setPut(undefined);
    setSavedWith(undefined);
  }
  const shown = useMemo(() => {
    if (put === undefined) {
      return nodes;
    }
    const place = new Map(put.order.map((id, index) => [id, index]));
    return nodes.toSorted((a, b) => (place.get(a.agent.id) ?? -1) - (place.get(b.agent.id) ?? -1));
  }, [nodes, put]);
  const order = useMemo(() => shown.map(({ agent }) => agent.id), [shown]);
  const latest = useRef({ order, save, nodes });
  useLayoutEffect(() => {
    latest.current = { order, save, nodes };
  }, [order, save, nodes]);

  const drop = useCallback((next: ReadonlyArray<string>) => {
    flushSync(() => {
      setProblem(undefined);
      setPut({ order: next, saved: false });
    });
    latest.current.save(next).then(
      () => {
        setSavedWith(latest.current.nodes);
        setPut((current) => (current?.order === next ? { order: next, saved: true } : current));
      },
      (error: unknown) => {
        setPut((current) => (current?.order === next ? undefined : current));
        setProblem(problemOf(error));
      },
    );
  }, []);
  useEffect(() => {
    if (list === null || !isOn) {
      return undefined;
    }
    const scroller = list.closest<HTMLElement>(".scroll");
    let press: AbortController | undefined;
    let isMousePress = false;
    const pressed = (event: PointerEvent) => {
      press?.abort();
      const target = elementOf(event.target);
      const link = target === null ? undefined : linkOf(list, target);
      if (
        event.button !== 0 ||
        !event.isPrimary ||
        link === undefined ||
        list.children.length < 2
      ) {
        return;
      }
      const over = new AbortController();
      press = over;
      const heard = { signal: over.signal };
      const { pointerId, pointerType, clientX: fromX, clientY: fromY } = event;
      const isMouse = pointerType === "mouse";
      isMousePress = isMouse;
      const items = [...list.querySelectorAll<HTMLElement>(":scope > li")];
      const dragged = link.closest("li");
      const from = dragged === null ? -1 : items.indexOf(dragged);
      const still = new Stillness();
      let boxes: Array<{ top: number; height: number }> = [];
      let fromScroll = 0;
      let to = from;
      let isLifted = false;
      let lastY = fromY;

      const scrolled = () => (scroller?.scrollTop ?? 0) - fromScroll;
      const lift = () => {
        if (dragged === null || from === -1) {
          return;
        }
        isLifted = true;
        fromScroll = scroller?.scrollTop ?? 0;
        boxes = items.map((item) => {
          const { top, height } = item.getBoundingClientRect();
          return { top, height };
        });
        list.dataset["reordering"] = "";
        dragged.dataset["lifted"] = "";
        if (!isMouse) {
          still.moved(() => finish("calledOff"));
          if ("vibrate" in navigator) {
            navigator.vibrate(PICK_UP_VIBRATE_MS);
          }
        }
      };
      const place = (y: number) => {
        const box = boxes[from];
        const first = boxes[0];
        const last = boxes.at(-1);
        if (dragged === null || box === undefined || first === undefined || last === undefined) {
          return;
        }
        if (items.some((item, index) => list.children.item(index) !== item)) {
          finish("calledOff");
          return;
        }
        const by = Math.min(
          Math.max(y - fromY + scrolled(), first.top - box.top),
          last.top + last.height - box.top - box.height,
        );
        dragged.style.translate = `0 ${by}px`;
        const middle = box.top + box.height / 2 + by;
        to = boxes.filter((other, index) =>
          index < from
            ? other.top + other.height / 2 < middle
            : index > from && other.top + other.height / 2 <= middle,
        ).length;
        items.forEach((item, index) => {
          if (index === from) {
            return;
          }
          const shift =
            index > from && index <= to
              ? -box.height
              : index < from && index >= to
                ? box.height
                : 0;
          item.style.translate = shift === 0 ? "" : `0 ${shift}px`;
        });
      };
      const putBack = () => {
        for (const item of items) {
          item.style.translate = "";
        }
        delete list.dataset["reordering"];
        if (dragged !== null) {
          delete dragged.dataset["lifted"];
        }
      };
      const finish = (how: "dropped" | "calledOff" | "lost") => {
        stopResting?.();
        still.over();
        over.abort();
        if (!isLifted || dragged === null) {
          return;
        }
        // The click that comes after a lost lift is the next press's, or a tap's that was heard late.
        if (how !== "lost") {
          spendClick();
        }
        if (how !== "dropped" || to === from) {
          dragged.dataset["settling"] = "";
          putBack();
          dragged.addEventListener("transitionend", () => delete dragged.dataset["settling"], {
            once: true,
          });
          return;
        }
        const before = dragged.getBoundingClientRect().top;
        drop(moved(latest.current.order, from, to));
        putBack();
        const after = dragged.getBoundingClientRect().top;
        dragged.animate([{ translate: `0 ${before - after}px` }, { translate: "0 0" }], {
          duration: SETTLE_MS,
          easing: "cubic-bezier(0.2, 0, 0, 1)",
          fill: "backwards",
        });
      };
      const stopResting = isMouse ? undefined : whenRested(PICK_UP_MS, lift);

      window.addEventListener(
        "pointermove",
        (moving) => {
          if (moving.pointerId !== pointerId) {
            return;
          }
          lastY = moving.clientY;
          if (!isLifted) {
            const away = Math.hypot(moving.clientX - fromX, moving.clientY - fromY);
            if (!isMouse && away >= SLOP) {
              finish("calledOff");
            } else if (isMouse && away >= MOUSE_PX) {
              lift();
            }
            if (!isLifted) {
              return;
            }
          }
          moving.preventDefault();
          if (!isMouse) {
            still.moved(() => finish("calledOff"));
          }
          place(moving.clientY);
        },
        heard,
      );
      window.addEventListener(
        "touchmove",
        (touched) => {
          if (isLifted && touched.cancelable) {
            touched.preventDefault();
          }
        },
        { passive: false, signal: over.signal },
      );
      window.addEventListener(
        "pointerup",
        (lifted) => {
          if (lifted.pointerId === pointerId) {
            finish("dropped");
          }
        },
        heard,
      );
      window.addEventListener(
        "pointercancel",
        (cancelled) => {
          if (cancelled.pointerId === pointerId) {
            finish("calledOff");
          }
        },
        heard,
      );
      // iOS at times says nothing of a lift; the next press tells of it.
      window.addEventListener(
        "pointerdown",
        (next) => {
          if (next !== event && next.isPrimary) {
            note("lost lift", { by: "press" });
            finish("lost");
          }
        },
        { capture: true, signal: over.signal },
      );
      window.addEventListener(
        "click",
        () => {
          note("lost lift", { by: "click" });
          finish("lost");
        },
        { capture: true, signal: over.signal },
      );
      window.addEventListener(
        "keydown",
        (key) => {
          if (key.key === "Escape" && isLifted) {
            key.preventDefault();
            key.stopPropagation();
            finish("calledOff");
          }
        },
        { capture: true, signal: over.signal },
      );
      scroller?.addEventListener(
        "scroll",
        () => {
          if (isLifted) {
            place(lastY);
          }
        },
        heard,
      );
      window.addEventListener("blur", () => finish("calledOff"), heard);
    };
    const dragStart = (event: DragEvent) => {
      const target = elementOf(event.target);
      if (target !== null && linkOf(list, target) !== undefined) {
        event.preventDefault();
      }
    };
    // Android shows a menu for the link under a resting finger.
    const menu = (event: Event) => {
      if (press !== undefined && !press.signal.aborted && !isMousePress) {
        event.preventDefault();
      }
    };
    list.addEventListener("pointerdown", pressed);
    list.addEventListener("dragstart", dragStart);
    list.addEventListener("contextmenu", menu);
    return () => {
      press?.abort();
      list.removeEventListener("pointerdown", pressed);
      list.removeEventListener("dragstart", dragStart);
      list.removeEventListener("contextmenu", menu);
    };
  }, [list, isOn, drop]);

  return { nodes: shown, ref: setList, problem };
}
