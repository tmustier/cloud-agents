import { CallIcon } from "@earendil-works/elanor-icons-react/call";
import { ScreenshotIcon } from "@earendil-works/elanor-icons-react/screenshot";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import { handOver } from "./handed.ts";
import { ticks, ticksWhileHeld } from "./haptics.ts";
import type { HeldTicks } from "./haptics.ts";
import { go, newIn } from "./hooks.ts";
import { NewIcon } from "./icons.tsx";
import { storedPlaces } from "./kept.ts";
import { liveCall } from "./live-call.ts";

// agent-default (not a user rule): 2026-12-28 — how long the + is held before the projects show.
const HOLD_MS = 260;
// agent-default (not a user rule): 2026-12-28 — how far a mouse or a thumb slides from the + before they show without the wait.
const SLIDE_PX = 8;
const SLIDE_TOUCH_PX = 28;
// agent-default (not a user rule): 2026-12-28 — how far beside the + a finger may lift and still have pressed it.
const NEAR_PX = 16;
// agent-default (not a user rule): 2026-12-28 — how soon after a press the click that a browser makes of it may come.
const CLICK_MS = 500;
// agent-default (not a user rule): 2026-12-28 — a browser may count a touch as a press only once its last event is over.
const COUNTED_MS = 50;

type Project = { readonly id: string | undefined; readonly name: string };

/** What a new agent starts with: words, a screenshot or a call. */
type Way = "words" | "screenshot" | "call";
type Pick = { readonly place: Project; readonly way: Way };

const WAYS = [
  { way: "screenshot", title: "Start with a screenshot", icon: <ScreenshotIcon /> },
  { way: "call", title: "Start with a call", icon: <CallIcon /> },
] as const;

/** Where a new agent can start, from the thumb up: in none, `recent`, then the other projects this device knows. */
function placesFrom(recent: ReadonlyArray<Project>): Array<Project> {
  const listed = recent.filter(({ id }) => id !== undefined);
  const others = (storedPlaces()?.projects ?? []).filter(
    (project) => !listed.some(({ id }) => id === project.id),
  );
  return [{ id: undefined, name: "No project" }, ...listed, ...others];
}

const isNear = (box: DOMRect, x: number, y: number): boolean =>
  x > box.left - NEAR_PX &&
  x < box.right + NEAR_PX &&
  y > box.top - NEAR_PX &&
  y < box.bottom + NEAR_PX;

/** What a finger at `x`, `y` has reached: the row it is level with, and in it the way it is on or beside. */
function reachedAt(
  menu: HTMLElement | null,
  plus: DOMRect,
  x: number,
  y: number,
): { row: number; way: Way } | undefined {
  const rows = [...(menu?.children ?? [])];
  const row = rows.findIndex((item) => {
    const { top, bottom } = item.getBoundingClientRect();
    return y >= top && y < bottom;
  });
  if (row === -1 || (row === 0 && x > plus.left)) {
    return undefined;
  }
  // The ways stand from the name out to the left.
  const way = WAYS.findLast(({ way: one }) => {
    const button = rows[row]?.querySelector(`[data-way="${one}"]`);
    return button !== null && button !== undefined && x < button.getBoundingClientRect().right;
  });
  return { row, way: way?.way ?? "words" };
}

/**
 * A phone's +. A press runs `onPress`. Held, or slid from, it shows the projects above it, to slide to one and let go,
 * or on to the left to start there with a screenshot or a call. Let go on the + itself, they stay for a press.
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
  const [over, setOver] = useState<Pick>();
  const [stays, setStays] = useState(false);
  const pictures = useRef<HTMLInputElement>(null);
  const picturesFor = useRef<Project>(undefined);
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

  const open = (): ReadonlyArray<Project> => {
    const next = placesFrom(recent);
    haptics.current?.tick();
    // The finger may lift before React would show them by itself.
    flushSync(() => setPlaces(next));
    return next;
  };
  const close = useCallback(() => {
    pressing.current?.abort();
    setPlaces(undefined);
    setOver(undefined);
    setStays(false);
  }, []);
  const askPictures = (place: Project, { x, y }: { x: number; y: number }) => {
    const input = pictures.current;
    if (input === null) {
      return;
    }
    picturesFor.current = place;
    // iOS shows its menu of where pictures come from beside the field.
    input.style.left = `${x}px`;
    input.style.top = `${y}px`;
    if (navigator.userActivation?.isActive === false) {
      setOver({ place, way: "screenshot" });
      setStays(true);
      return;
    }
    close();
    input.click();
  };
  const start = ({ place, way }: Pick, at: { x: number; y: number }) => {
    if (way === "screenshot") {
      setTimeout(() => askPictures(place, at), COUNTED_MS);
      return;
    }
    close();
    if (way === "call") {
      liveCall.startIn(`/new ${place.id ?? "none"}`);
    }
    go(newIn(place.id), false, way !== "call");
  };

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const key = (pressed: KeyboardEvent) => {
      const rows = [...(menu.current?.children ?? [])].map((row) => [
        ...row.querySelectorAll("button"),
      ]);
      const row = rows.findIndex((buttons) => buttons.some((one) => one.matches(":focus")));
      const column = rows[row]?.findIndex((one) => one.matches(":focus")) ?? 0;
      const focus = (toRow: number, toColumn: number) => rows[toRow]?.[toColumn]?.focus();
      if (pressed.key === "Escape") {
        close();
        plus.current?.focus();
      } else if (pressed.key === "ArrowUp") {
        focus(row + 1, column);
      } else if (pressed.key === "ArrowDown") {
        focus(row - 1, column);
      } else if (pressed.key === "ArrowLeft") {
        focus(row, column + 1);
      } else if (pressed.key === "ArrowRight") {
        focus(row, column - 1);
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
    let reached: Pick | undefined;
    setStays(false);
    setOver(undefined);
    const pickAt = (x: number, y: number): Pick | undefined => {
      const found = reachedAt(menu.current, box, x, y);
      const place = found === undefined ? undefined : shown?.[found.row];
      return found === undefined || place === undefined ? undefined : { place, way: found.way };
    };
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
      const next = pickAt(clientX, clientY);
      if (next?.place === reached?.place && next?.way === reached?.way) {
        return;
      }
      if (next !== undefined) {
        haptics.current?.tick();
      }
      reached = next;
      setOver(next);
    };
    const up = ({ clientX, clientY }: PointerEvent) => {
      ended.abort();
      settledAt.current = performance.now();
      const isOnPlus = isNear(box, clientX, clientY);
      const pick = pickAt(clientX, clientY);
      if (pick !== undefined) {
        start(pick, { x: clientX, y: clientY });
      } else if (!isOnPlus) {
        close();
      } else if (shown === undefined || places !== undefined) {
        haptics.current?.tick();
        // A browser makes no click of a touch that slid, so a press is told by where it lifts.
        (shown === undefined ? onPress : close)();
      } else {
        setStays(true);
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

  const where = over?.place.id === undefined ? "In no project" : `In ${over.place.name}`;
  const near = over?.place ?? places?.[0];
  const title = WAYS.find(({ way }) => way === over?.way)?.title ?? "New agent";
  return (
    <div className="hold-new only-narrow" data-open={isOpen ? "" : undefined}>
      <div className="veil" aria-hidden="true" onClick={close} />
      <input
        ref={pictures}
        type="file"
        accept="image/*"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={({ currentTarget }) => {
          const files = [...(currentTarget.files ?? [])];
          currentTarget.value = "";
          if (files.length > 0) {
            close();
            handOver(files);
            go(newIn(picturesFor.current?.id));
          }
        }}
      />
      {places !== undefined && (
        <>
          <p className="picked" aria-live="polite">
            <b>{title}</b>
            <span>
              {over === undefined
                ? "Up for a project, left for a screenshot or a call"
                : stays
                  ? `${where}. Tap it to pick one.`
                  : where}
            </span>
          </p>
          <ul ref={menu} role="menu" aria-label="New agent in" data-stays={stays ? "" : undefined}>
            {places.map((place) => {
              const isOver = (way: Way) =>
                over?.place === place && over.way === way ? "" : undefined;
              const pick = (way: Way) => (event: MouseEvent<HTMLButtonElement>) => {
                const { left, top } = event.currentTarget.getBoundingClientRect();
                start({ place, way }, { x: left, y: top });
              };
              return (
                <li
                  key={place.id ?? "none"}
                  role="none"
                  data-near={place === near ? "" : undefined}
                >
                  <button
                    ref={ticks}
                    type="button"
                    role="menuitem"
                    data-over={isOver("words")}
                    onClick={pick("words")}
                  >
                    {place.name}
                  </button>
                  {WAYS.map(({ way, title: label, icon }) => (
                    <button
                      key={way}
                      ref={ticks}
                      type="button"
                      role="menuitem"
                      data-way={way}
                      aria-label={`${label}, ${place.id === undefined ? "in no project" : `in ${place.name}`}`}
                      data-over={isOver(way)}
                      onClick={pick(way)}
                    >
                      {icon}
                    </button>
                  ))}
                </li>
              );
            })}
          </ul>
        </>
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
          if (pressing.current?.signal.aborted !== false && !isOpen) {
            open();
            setStays(true);
            menu.current?.querySelector("button")?.focus();
          }
        }}
      >
        <NewIcon />
      </button>
    </div>
  );
}
