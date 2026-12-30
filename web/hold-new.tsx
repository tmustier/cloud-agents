import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import { ticks, ticksWhileHeld } from "./haptics.ts";
import type { HeldTicks } from "./haptics.ts";
import { go, newIn } from "./hooks.ts";
import { NewIcon } from "./icons.tsx";
import { answers } from "./answers.ts";
import type { Models } from "./api.ts";
import { usePullToTalk } from "./pull-to-talk.tsx";
import type { Pull } from "./pull-to-talk.tsx";

// agent-default (not a user rule): 2026-12-28 — how long the + is held before the projects show.
const HOLD_MS = 260;
// agent-default (not a user rule): 2026-12-28 — how far a mouse or a thumb slides from the + before they show without the wait.
const SLIDE_PX = 8;
const SLIDE_TOUCH_PX = 28;
// agent-default (not a user rule): 2026-12-28 — how far beside the + a finger may lift and still have pressed it.
const NEAR_PX = 16;
// agent-default (not a user rule): 2026-12-28 — how soon after a press the click that a browser makes of it may come.
const CLICK_MS = 500;
// agent-default (not a user rule): 2026-12-29 — how much further to the left than up a pull goes.
const SIDEWAYS = 1.2;
// agent-default (not a user rule): 2026-12-29 — the same once the projects show, when a slide to one of them also goes left.
const LEVEL_PX = 24;
const PAST_PX = 72;

type Project = { readonly id: string | undefined; readonly name: string };

const NO_PROJECT: Project = { id: undefined, name: "No project" };
const ANY_PROJECT = { id: undefined, name: "Choose for me", isAny: true };

/** Where a new agent can start, from the thumb up: `recent`, the other projects this device knows, then none. */
function placesFrom(recent: ReadonlyArray<Project>): Array<Project> {
  const listed = recent.filter(({ id }) => id !== undefined);
  const others = (answers.projects.known().value ?? []).filter(
    (project) => !listed.some(({ id }) => id === project.id),
  );
  const projects = [...listed, ...others];
  return projects.length === 0 ? [] : [...projects, NO_PROJECT];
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
 * A phone's +. A press runs `onPress`. Held, or slid up from, it shows the projects above it, to slide to one and let
 * go; let go on the + itself, they stay for a press. Pulled to the left, it listens to what a new agent is to do.
 */
export function HoldNew({
  label,
  recent,
  project,
  models,
  onPress,
  onSaid,
  onStarted,
}: {
  label: string;
  /** The projects in the list, the one asked in last first. */
  recent: ReadonlyArray<Project>;
  /** The project that the list is showing, where it shows one alone. */
  project: Project | undefined;
  models: Models | undefined;
  onPress: () => void;
  /** Where the list isn't on screen: runs once what was said is on its way. */
  onSaid?: () => void;
  onStarted: () => Promise<void>;
}) {
  const [places, setPlaces] = useState<ReadonlyArray<Project>>();
  const [over, setOver] = useState<number>();
  const plus = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const pressing = useRef<AbortController>(undefined);
  const settledAt = useRef(-Infinity);
  const isOpen = places !== undefined;

  const haptics = useRef<HeldTicks>(undefined);
  const { begin, view } = usePullToTalk({
    project: project ?? ANY_PROJECT,
    models,
    tick: () => haptics.current?.tick(),
    onSaid,
    onStarted,
  });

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
    let pull: Pull | undefined;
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
      const left = fromX - clientX;
      const raised = fromY - clientY;
      const pulls =
        shown === undefined
          ? left >= slidesFrom && left > Math.abs(raised) * SIDEWAYS
          : left >= PAST_PX && Math.abs(raised) <= LEVEL_PX;
      if (pull === undefined && pulls) {
        clearTimeout(timer);
        setPlaces(undefined);
        setOver(undefined);
        pull = begin();
      }
      if (pull !== undefined) {
        pull.to(left);
        return;
      }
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
      if (pull !== undefined) {
        pull.release();
        return;
      }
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
    hear("pointercancel", () => {
      close();
      pull?.interrupt();
    });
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
      {view}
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
