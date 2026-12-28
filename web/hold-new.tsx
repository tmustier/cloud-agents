import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import { ticks, ticksWhileHeld } from "./haptics.ts";
import type { HeldTicks } from "./haptics.ts";
import { go, newIn } from "./hooks.ts";
import { NewIcon } from "./icons.tsx";
import { storedPlaces } from "./kept.ts";

// agent-default (not a user rule): 2026-12-28 — how long the + is held before the projects show.
const HOLD_MS = 260;
// agent-default (not a user rule): 2026-12-28 — how far a mouse or a thumb slides from the + before they show without the wait.
const SLIDE_PX = 8;
const SLIDE_TOUCH_PX = 28;
// agent-default (not a user rule): 2026-12-28 — how far beside the + a finger may lift and still have pressed it.
const NEAR_PX = 16;
// agent-default (not a user rule): 2026-12-28 — how soon after a press the click that a browser makes of it may come.
const CLICK_MS = 500;

type Project = { readonly id: string | undefined; readonly name: string };

/** Where a new agent can start, from the thumb up: `recent`, the other projects this device knows, then none. */
function placesFrom(recent: ReadonlyArray<Project>): Array<Project> {
  const listed = recent.filter(({ id }) => id !== undefined);
  const others = (storedPlaces()?.projects ?? []).filter(
    (project) => !listed.some(({ id }) => id === project.id),
  );
  const projects = [...listed, ...others];
  return projects.length === 0 ? [] : [...projects, { id: undefined, name: "No project" }];
}

const isNear = (box: DOMRect, x: number, y: number): boolean =>
  x > box.left - NEAR_PX &&
  x < box.right + NEAR_PX &&
  y > box.top - NEAR_PX &&
  y < box.bottom + NEAR_PX;

/** Which of `menu`'s items is level with a finger, however far beside it. */
function indexAt(menu: HTMLElement | null, y: number): number | undefined {
  const found = [...(menu?.children ?? [])].findIndex((item) => {
    const { top, bottom } = item.getBoundingClientRect();
    return y >= top && y < bottom;
  });
  return found === -1 ? undefined : found;
}

/**
 * A phone's +. A press runs `onPress`. Held, or slid from, it shows the projects above it, to slide to one and let go;
 * let go on the + itself, they stay for a press.
 */
export function HoldNew({
  label,
  recent,
  onPress,
}: {
  label: string;
  /** The projects in the list, the one asked in last first. */
  recent: ReadonlyArray<Project>;
  onPress: () => void;
}) {
  const [places, setPlaces] = useState<ReadonlyArray<Project>>();
  const [over, setOver] = useState<number>();
  const plus = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const pressing = useRef<AbortController>(undefined);
  const settledAt = useRef(-Infinity);
  const isOpen = places !== undefined;

  const haptics = useRef<HeldTicks>(undefined);

  useEffect(() => () => pressing.current?.abort(), []);
  useEffect(() => {
    if (plus.current === null) {
      return undefined;
    }
    haptics.current = ticksWhileHeld(plus.current);
    return haptics.current.stop;
  }, []);

  const open = (): ReadonlyArray<Project> | undefined => {
    const next = placesFrom(recent);
    if (next.length === 0) {
      return undefined;
    }
    haptics.current?.tick();
    // The finger may lift before React would show them by itself.
    flushSync(() => setPlaces(next));
    return next;
  };
  const close = useCallback(() => {
    pressing.current?.abort();
    setPlaces(undefined);
    setOver(undefined);
  }, []);
  const start = ({ id }: Project) => {
    close();
    go(newIn(id));
  };

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const key = (pressed: KeyboardEvent) => {
      const items = [...(menu.current?.querySelectorAll("button") ?? [])];
      const at = items.findIndex((item) => item.matches(":focus"));
      if (pressed.key === "Escape") {
        close();
        plus.current?.focus();
      } else if (pressed.key === "ArrowUp") {
        items[Math.min(at + 1, items.length - 1)]?.focus();
      } else if (pressed.key === "ArrowDown") {
        items[Math.max(at - 1, 0)]?.focus();
      } else {
        return;
      }
      pressed.preventDefault();
      pressed.stopPropagation();
    };
    window.addEventListener("keydown", key, { capture: true });
    return () => window.removeEventListener("keydown", key, { capture: true });
  }, [isOpen, close]);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) {
      return;
    }
    const { pointerId, pointerType, clientX: fromX, clientY: fromY } = event;
    const box = event.currentTarget.getBoundingClientRect();
    const slidesFrom = pointerType === "mouse" ? SLIDE_PX : SLIDE_TOUCH_PX;
    let shown = places;
    let reached: number | undefined;
    pressing.current?.abort();
    const ended = new AbortController();
    pressing.current = ended;
    const { signal } = ended;
    const timer = setTimeout(() => {
      shown ??= open();
    }, HOLD_MS);
    signal.addEventListener("abort", () => clearTimeout(timer));

    const hear = (type: "pointermove" | "pointerup" | "pointercancel", heard: typeof move) =>
      window.addEventListener(
        type,
        (one) => {
          if (one.pointerId === pointerId) {
            heard(one);
          }
        },
        { signal },
      );
    const move = ({ clientX, clientY }: PointerEvent) => {
      if (Math.hypot(clientX - fromX, clientY - fromY) >= slidesFrom) {
        shown ??= open();
      }
      const next = indexAt(menu.current, clientY);
      if (next !== undefined && next !== reached) {
        haptics.current?.tick();
      }
      reached = next;
      setOver(next);
    };
    const up = ({ clientX, clientY }: PointerEvent) => {
      ended.abort();
      settledAt.current = performance.now();
      const isOnPlus = isNear(box, clientX, clientY);
      const place = shown?.[indexAt(menu.current, clientY) ?? -1];
      if (place !== undefined) {
        start(place);
      } else if (!isOnPlus) {
        close();
      } else if (shown === undefined || places !== undefined) {
        haptics.current?.tick();
        // A browser makes no click of a touch that slid, so a press is told by where it lifts.
        (shown === undefined ? onPress : close)();
      }
    };
    hear("pointermove", move);
    hear("pointerup", up);
    hear("pointercancel", close);
  };

  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (performance.now() - settledAt.current < CLICK_MS) {
      event.preventDefault();
    } else if (isOpen) {
      close();
    } else {
      onPress();
    }
  };

  return (
    <div className="hold-new only-narrow" data-open={isOpen ? "" : undefined}>
      <div className="veil" aria-hidden="true" onClick={close} />
      {places !== undefined && (
        <ul ref={menu} role="menu" aria-label="New agent in">
          {places.map((place, index) => (
            <li key={place.id ?? "none"} role="none">
              <button
                ref={ticks}
                type="button"
                role="menuitem"
                data-over={over === index ? "" : undefined}
                onClick={() => start(place)}
              >
                {place.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        ref={plus}
        type="button"
        className="new"
        aria-label={isOpen ? "Close" : label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onPointerDown={onPointerDown}
        onClick={onClick}
        onContextMenu={(event) => {
          event.preventDefault();
          // A keyboard's menu key, or a right click; a long touch makes one too, while it is held.
          if (pressing.current?.signal.aborted !== false && !isOpen && open() !== undefined) {
            menu.current?.querySelector("button")?.focus();
          }
        }}
      >
        <NewIcon />
      </button>
    </div>
  );
}
