import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { MouseEvent, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from "react";
import { flushSync } from "react-dom";
import { Cloud } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { useFlight } from "./flight.ts";
import { tickDrag, ticksWhileHeld } from "./haptics.ts";
import type { HeldTicks } from "./haptics.ts";
import { AddToHomeScreen } from "./home-screen.tsx";
import { go, MODELS_PATH, showInstead } from "./hooks.ts";
import {
  ArchivePlaceIcon,
  ClockIcon,
  FocusIcon,
  MenuIcon,
  ThreadsIcon,
  CostIcon,
  ModelsIcon,
  SettingsIcon,
} from "./icons.tsx";
import { PLACE_PATHS, placeAt } from "./places.ts";
import type { Place } from "./places.ts";
import { cancelScreenSlide, letCloudOut, slideScreenIn, takeCloudBack } from "./menu-cloud.ts";
import { elementOf, followSwipes, rowClosed, scrollsBack, SLOP } from "./swipe.ts";
import type { SwipePoint } from "./swipe.ts";

/** Slide-to-select control for the phone menu, shared with the menu buttons and the menu itself. */
export type MenuPicker = {
  readonly openForPick: () => void;
  readonly moveTo: (y: number) => boolean;
  readonly finishAt: (y: number) => boolean;
  readonly clear: () => void;
};

/** Whether the menu is open, for the buttons that open it, and slide-to-select. */
export const MenuContext = createContext<{
  isOpen: boolean;
  picker?: MenuPicker | undefined;
}>({
  isOpen: false,
});

/** How the cloud that opens the menu looks. Kept separate from open state so hidden lists do not re-render on toggle. */
export const MenuMoodContext = createContext<Mood>("glad");

/** How much there is in each place. */
export type MenuCounts = { focus: number; threads: number; scheduled: number };

const LINKS: ReadonlyArray<{ place: Place; name: string; Icon: () => ReactNode }> = [
  { place: "focus", name: "Focus", Icon: FocusIcon },
  { place: "threads", name: "Threads", Icon: ThreadsIcon },
  { place: "scheduled", name: "Scheduled", Icon: ClockIcon },
  { place: "archive", name: "Archive", Icon: ArchivePlaceIcon },
];

const OTHERS = [
  { path: MODELS_PATH, name: "Models", Icon: ModelsIcon },
  { path: "/cost", name: "Cost", Icon: CostIcon },
  { path: "/settings", name: "Settings", Icon: SettingsIcon },
];

const countOf = (counts: MenuCounts, place: Place): number =>
  place === "archive" ? 0 : counts[place];

function PlaceLink({
  path,
  name,
  Icon,
  count = 0,
  isHere,
  onGo,
}: {
  path: string;
  name: string;
  Icon: () => ReactNode;
  count?: number;
  isHere: boolean;
  onGo: (path: string) => void;
}) {
  return (
    <a
      href={path}
      className="place-link"
      aria-current={isHere ? "page" : undefined}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          onGo(path);
        }
      }}
    >
      <Icon />
      {name}
      {count > 0 && (
        <span className="count" data-asks={path === PLACE_PATHS.focus ? "" : undefined}>
          {count}
        </span>
      )}
    </a>
  );
}

/** On a computer, the places besides the list, above it. */
export function PlaceLinks({ counts }: { counts: MenuCounts }) {
  const here = location.pathname;
  return (
    <nav className="place-links" aria-label="Places">
      {LINKS.map(
        ({ place, ...link }) =>
          place !== "threads" && (
            <PlaceLink
              key={place}
              {...link}
              path={PLACE_PATHS[place]}
              count={countOf(counts, place)}
              isHere={here === PLACE_PATHS[place]}
              onGo={go}
            />
          ),
      )}
    </nav>
  );
}

/** On a computer, what is about the whole app, below the list. */
export function AppLinks() {
  const here = location.pathname;
  return (
    <nav className="app-links" aria-label="App">
      {OTHERS.map((link) => (
        <PlaceLink
          key={link.path}
          {...link}
          isHere={here.startsWith(link.path) && (here !== MODELS_PATH || link.path === MODELS_PATH)}
          onGo={go}
        />
      ))}
    </nav>
  );
}

/** On a phone, the menu that lies under the place on screen. */
export function Menu({
  counts,
  place,
  isOpen,
  onClose,
}: {
  counts: MenuCounts;
  place: Place;
  isOpen: boolean;
  onClose: (isAtOnce?: boolean) => void;
}) {
  const { picker } = use(MenuContext);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = nav.current;
    if (element === null || !isOpen || picker === undefined) {
      return undefined;
    }
    let from: SwipePoint | undefined;
    let isSliding = false;
    const ended = new AbortController();
    const { signal } = ended;
    element.addEventListener(
      "touchstart",
      (event) => {
        const touch = event.touches[0];
        if (isSliding) {
          picker.clear();
        }
        isSliding = false;
        from =
          event.touches.length === 1 && touch !== undefined
            ? { x: touch.clientX, y: touch.clientY }
            : undefined;
      },
      { passive: true, signal },
    );
    element.addEventListener(
      "touchmove",
      (event) => {
        const touch = event.touches[0];
        if (from === undefined || touch === undefined) {
          return;
        }
        if (!isSliding) {
          const dx = Math.abs(touch.clientX - from.x);
          const dy = Math.abs(touch.clientY - from.y);
          if (dx < SLOP && dy < SLOP) {
            return;
          }
          if (dx >= dy || element.scrollHeight > element.clientHeight + 1) {
            from = undefined;
            return;
          }
          isSliding = true;
        }
        if (event.cancelable) {
          event.preventDefault();
        }
        picker.moveTo(touch.clientY);
      },
      { passive: false, signal },
    );
    const finish = (event: TouchEvent) => {
      const touch = event.changedTouches[0];
      if (isSliding) {
        if (event.type === "touchend" && touch !== undefined) {
          if (event.cancelable) {
            event.preventDefault();
          }
          picker.finishAt(touch.clientY);
        } else {
          picker.clear();
        }
      }
      from = undefined;
      isSliding = false;
    };
    element.addEventListener("touchend", finish, { passive: false, signal });
    element.addEventListener("touchcancel", finish, { passive: true, signal });
    return () => {
      ended.abort();
      if (isSliding) {
        picker.clear();
      }
    };
  }, [isOpen, picker]);
  return (
    <nav ref={nav} className="place-menu" aria-label="Menu" inert={!isOpen}>
      {LINKS.map(({ place: to, ...link }) => (
        <PlaceLink
          key={to}
          {...link}
          path={PLACE_PATHS[to]}
          count={countOf(counts, to)}
          isHere={to === place}
          onGo={(path) => {
            if (to !== place) {
              showInstead(path);
            }
            onClose();
          }}
        />
      ))}
      <div>
        <AddToHomeScreen isInMenu />
        {OTHERS.map((link) => (
          <PlaceLink
            key={link.path}
            {...link}
            isHere={false}
            onGo={(path) => {
              onClose(true);
              go(path);
            }}
          />
        ))}
      </div>
    </nav>
  );
}

/** Ignores a touch button's late synthetic click when it lands on a newly exposed menu surface instead of the button. */
function useMenuSurfaceClick(onPress: () => void) {
  const pressedAt = useRef(-Infinity);
  return {
    onPointerDown: () => {
      pressedAt.current = performance.now();
    },
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      if (
        performance.now() - menuButtonSettledAt < CLICK_MS &&
        pressedAt.current < menuButtonSettledAt
      ) {
        event.preventDefault();
        return;
      }
      onPress();
    },
  };
}

/** The one cloud while the menu opens: it leaves its place on the screen that moves aside for the top of the menu. */
export function MenuCloud({ needs, onPress }: { needs: number; onPress: () => void }) {
  return (
    <button
      type="button"
      className="menu-cloud"
      aria-hidden="true"
      tabIndex={-1}
      {...useMenuSurfaceClick(onPress)}
    >
      <Cloud mood={use(MenuMoodContext)} />
      {needs > 0 && <i />}
    </button>
  );
}

/** The dimmed edge of the screen while the menu is open, which closes the menu when pressed. */
export function PlaceShade({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      className="place-shade"
      aria-label="Close menu"
      {...useMenuSurfaceClick(onClose)}
    />
  );
}

// agent-default (not a user rule): 2026-12-30 — how long the menu button or an open swipe is held before picking starts.
const HOLD_MS = 260;
// agent-default (not a user rule): 2026-12-30 — how far a mouse or finger slides from the menu button before picking starts.
const BUTTON_SLIDE_PX = 8;
const BUTTON_SLIDE_TOUCH_PX = 20;
// agent-default (not a user rule): 2026-12-30 — how far beside the menu button a finger may lift and still have pressed it.
const NEAR_PX = 16;
// agent-default (not a user rule): 2026-12-30 — how soon after a press the browser's click of it may come.
const CLICK_MS = 500;

let menuButtonSettledAt = -Infinity;

const isNear = (box: DOMRect, x: number, y: number): boolean =>
  x > box.left - NEAR_PX &&
  x < box.right + NEAR_PX &&
  y > box.top - NEAR_PX &&
  y < box.bottom + NEAR_PX;

/** Lets a phone's menu button toggle on a tap, or open and pick a destination in one slide. */
function useMenuButton(onPress: () => void) {
  const { isOpen, picker } = use(MenuContext);
  const button = useRef<HTMLButtonElement>(null);
  const pressing = useRef<AbortController>(undefined);
  const haptics = useRef<HeldTicks>(undefined);
  const settledAt = useRef(-Infinity);
  const handledTouch = useRef(false);

  useEffect(() => () => pressing.current?.abort(), []);
  useEffect(() => {
    const element = button.current;
    if (element === null) {
      return undefined;
    }
    haptics.current = ticksWhileHeld(element);
    const onTouchEnd = (event: TouchEvent) => {
      if (!handledTouch.current) {
        return;
      }
      handledTouch.current = false;
      // Leave iOS's switch tap haptic intact; MenuCloud's click guard handles a late synthetic click there.
      if (elementOf(event.target)?.matches(".tick-held") !== true && event.cancelable) {
        event.preventDefault();
      }
    };
    element.addEventListener("touchend", onTouchEnd, { passive: false });
    return () => {
      element.removeEventListener("touchend", onTouchEnd);
      haptics.current?.stop();
    };
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary || picker === undefined) {
      return;
    }
    handledTouch.current = false;
    const { pointerId, pointerType, clientX: fromX, clientY: fromY } = event;
    const box = event.currentTarget.getBoundingClientRect();
    const wasOpen = isOpen;
    const slidesFrom = pointerType === "mouse" ? BUTTON_SLIDE_PX : BUTTON_SLIDE_TOUCH_PX;
    let isPicking = false;
    let lastY = fromY;
    pressing.current?.abort();
    const ended = new AbortController();
    pressing.current = ended;
    const { signal } = ended;
    const open = (y: number) => {
      if (isPicking) {
        return;
      }
      isPicking = true;
      haptics.current?.tick();
      picker.openForPick();
      if (picker.moveTo(y)) {
        haptics.current?.tick();
      }
    };
    const timer = wasOpen ? undefined : setTimeout(() => open(lastY), HOLD_MS);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      if (isPicking) {
        picker.clear();
      }
    });
    const hear = (
      type: "pointermove" | "pointerup" | "pointercancel",
      heard: (one: PointerEvent) => void,
    ) =>
      window.addEventListener(
        type,
        (one) => {
          if (one.pointerId === pointerId) {
            heard(one);
          }
        },
        { signal },
      );
    hear("pointermove", ({ clientX, clientY }) => {
      lastY = clientY;
      if (wasOpen) {
        return;
      }
      if (!isPicking && Math.hypot(clientX - fromX, clientY - fromY) >= slidesFrom) {
        clearTimeout(timer);
        open(clientY);
        return;
      }
      if (isPicking && picker.moveTo(clientY)) {
        haptics.current?.tick();
      }
    });
    hear("pointerup", ({ clientX, clientY }) => {
      const picked = isPicking;
      isPicking = false;
      ended.abort();
      const now = performance.now();
      settledAt.current = now;
      if (pointerType === "touch") {
        menuButtonSettledAt = now;
        handledTouch.current = true;
      }
      if (picked) {
        if (picker.finishAt(clientY)) {
          haptics.current?.tick();
        }
        return;
      }
      if (isNear(box, clientX, clientY) || pointerType === "mouse") {
        haptics.current?.tick();
        onPress();
      }
    });
    hear("pointercancel", () => {
      handledTouch.current = false;
      ended.abort();
    });
  };

  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (performance.now() - settledAt.current < CLICK_MS) {
      event.preventDefault();
    } else {
      onPress();
    }
  };

  return { button, onPointerDown, onClick };
}

const menuLabel = (needs: number) => (needs === 0 ? "Menu" : `Menu, ${needs} for you`);

/** The button for the menu on a phone: the cloud, with a dot while something needs its owner. */
export function CloudButton({
  needs,
  isShown = true,
  hops = false,
  onPress,
}: {
  needs: number;
  isShown?: boolean;
  hops?: boolean;
  onPress: () => void;
}) {
  const { isOpen } = use(MenuContext);
  const mood = use(MenuMoodContext);
  const { button, onPointerDown, onClick } = useMenuButton(onPress);
  const cloud = useRef<HTMLSpanElement>(null);
  useFlight(cloud, isShown);
  return (
    <button
      ref={button}
      type="button"
      className="cloud-button only-narrow"
      data-menu-button=""
      aria-label={menuLabel(needs)}
      aria-expanded={isOpen}
      onPointerDown={onPointerDown}
      onClick={onClick}
    >
      <span ref={cloud} data-cloud-home="" data-hop={hops ? "" : undefined}>
        <Cloud mood={hops ? "glad" : mood} />
      </span>
      {needs > 0 && <i />}
    </button>
  );
}

/** The bar of a place besides the list and Focus. */
export function PlaceBar({
  title,
  needs,
  isShown,
  hasCloudElsewhere = false,
  onMenu,
}: {
  title: string;
  needs: number;
  isShown: boolean;
  /** Whether the cloud has a place of its own on this screen. */
  hasCloudElsewhere?: boolean;
  onMenu: () => void;
}) {
  return (
    <header className="bar place-bar">
      {hasCloudElsewhere ? (
        <PlainMenuButton needs={needs} onPress={onMenu} />
      ) : (
        <CloudButton needs={needs} isShown={isShown} onPress={onMenu} />
      )}
      <h1 className="shown">{title}</h1>
    </header>
  );
}

/** The same button where the cloud is elsewhere on screen. */
export function PlainMenuButton({ needs = 0, onPress }: { needs?: number; onPress: () => void }) {
  const { button, onPointerDown, onClick } = useMenuButton(onPress);
  return (
    <button
      ref={button}
      type="button"
      className="icon only-narrow"
      data-menu-button=""
      aria-label={menuLabel(needs)}
      aria-expanded={use(MenuContext).isOpen}
      onPointerDown={onPointerDown}
      onClick={onClick}
    >
      <MenuIcon />
      {needs > 0 && <span className="dot" />}
    </button>
  );
}

// agent-default (not a user rule): 2026-12-29 — the share of the menu's width from which a swipe opens or shuts it.
const FAR = 0.35;
// agent-default (not a user rule): 2026-12-29 — how much further a finger's speed carries the screen it lets go of.
const CARRY_MS = 200;
// agent-default (not a user rule): 2026-12-29 — how soon after a press put a row back a swipe is still about that row.
const CLOSED_MS = 400;
// agent-default (not a user rule): 2026-12-30 — how far vertically a finger moves once the menu is revealed before picking starts.
const PICK_SLIDE_PX = 18;
// agent-default (not a user rule): 2026-12-30 — how still a finger stays while holding on a revealed menu to start picking.
const STILL_PX = 12;

const NOT_FROM =
  "input, textarea, [contenteditable='true'], .filters, .slippy, .hold-new, .flyer, .hero, .focus[data-flips-back], [data-menu-button], dialog, [role='dialog']";

/** Which item of the phone menu is level with a finger, however far beside it. */
function menuItemAt(main: HTMLElement | null, y: number): HTMLElement | undefined {
  if (main === null) {
    return undefined;
  }
  return [...main.querySelectorAll<HTMLElement>(":scope > .place-menu .place-link")].find(
    (item) => {
      const { top, bottom } = item.getBoundingClientRect();
      return bottom > top && y >= top && y < bottom;
    },
  );
}

function activateMenuItem(item: HTMLElement, close: (isAtOnce?: boolean) => void): void {
  const path = item.getAttribute("href");
  if (path === null) {
    item.click();
    return;
  }
  if (placeAt(path) !== undefined) {
    if (item.getAttribute("aria-current") !== "page") {
      showInstead(path);
    }
    close();
  } else {
    close(true);
    go(path);
  }
}

/**
 * Lets a swipe to the right push the place on screen aside, which shows the menu under it, as a chat pushed aside shows
 * the place under that. Once revealed, sliding up or down (or holding briefly) highlights an item to enter on release.
 * `isOn` while a place is on top on a phone.
 */
export function useMenu(main: RefObject<HTMLElement | null>, isOn: boolean, place: Place) {
  const [wants, setWants] = useState({ isOpen: false, isAtOnce: false });
  const isOpen = wants.isOpen && isOn;
  if (wants.isOpen && !isOn) {
    setWants({ isOpen: false, isAtOnce: true });
  }
  const latest = useRef(isOpen);
  const over = useRef<HTMLElement>(undefined);
  useEffect(() => {
    latest.current = isOpen;
  }, [isOpen]);
  const close = useCallback((isAtOnce = false) => setWants({ isOpen: false, isAtOnce }), []);
  const mark = useCallback((next: HTMLElement | undefined): boolean => {
    if (next === over.current) {
      return false;
    }
    delete over.current?.dataset["over"];
    if (next !== undefined) {
      next.dataset["over"] = "";
    }
    over.current = next;
    return next !== undefined;
  }, []);
  const picker = useMemo<MenuPicker | undefined>(
    () =>
      isOn
        ? {
            openForPick: () => flushSync(() => setWants({ isOpen: true, isAtOnce: false })),
            moveTo: (y) => mark(menuItemAt(main.current, y)),
            finishAt: (y) => {
              const item = menuItemAt(main.current, y);
              mark(undefined);
              if (item === undefined) {
                return false;
              }
              activateMenuItem(item, close);
              return true;
            },
            clear: () => {
              mark(undefined);
            },
          }
        : undefined,
    [isOn, main, mark, close],
  );
  const previous = useRef({ isOpen, place });
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { isOpen, place };
    if (main.current === null) {
      return;
    }
    if (isOpen) {
      cancelScreenSlide(main.current);
      letCloudOut(main.current);
    } else {
      if (wants.isAtOnce) {
        cancelScreenSlide(main.current);
      } else if (
        before.isOpen &&
        before.place !== place &&
        (before.place === "threads" || place === "threads")
      ) {
        slideScreenIn(main.current);
      }
      void takeCloudBack(main.current);
    }
  }, [main, isOpen, place, wants.isAtOnce]);
  useEffect(() => {
    const element = main.current;
    if (element === null || !isOn || picker === undefined) {
      return undefined;
    }
    type Swipe = {
      screen: HTMLElement;
      target: Element;
      wasOpen: boolean;
      isPicking: boolean;
      revealedAt?: SwipePoint;
      holdFrom?: SwipePoint;
      lastPoint?: SwipePoint;
      holdTimer?: ReturnType<typeof setTimeout>;
    };
    let activeHold: ReturnType<typeof setTimeout> | undefined;
    const clearHold = (swipe?: Swipe) => {
      clearTimeout(swipe?.holdTimer ?? activeHold);
      if (swipe !== undefined) {
        delete swipe.holdTimer;
      }
      activeHold = undefined;
    };
    let width = 1;
    let cloud: HTMLElement | null = null;
    const engagePicking = (swipe: Swipe, y: number) => {
      clearHold(swipe);
      swipe.isPicking = true;
      picker.openForPick();
      delete element.dataset["menuPeek"];
      swipe.screen.style.removeProperty("transition");
      swipe.screen.style.removeProperty("translate");
      cloud?.style.removeProperty("--menu-out");
      cloud = null;
      if (picker.moveTo(y)) {
        tickDrag(swipe.target);
      }
    };
    const stop = followSwipes<Swipe>(element, {
      start: (target) => {
        const wasOpen = latest.current;
        const screen = element.querySelector<HTMLElement>(
          ":scope > .place, :scope:not([data-inside]) > .list",
        );
        const isIn =
          wasOpen || (screen?.contains(target) === true && target.closest(NOT_FROM) === null);
        const isAboutRow = Date.now() - rowClosed.at < CLOSED_MS;
        return screen !== null && isIn && !isAboutRow
          ? { screen, target, wasOpen, isPicking: false }
          : undefined;
      },
      goes: ({ screen, target, wasOpen }, by) =>
        wasOpen ? by < 0 : by > 0 && !scrollsBack(target, screen),
      move: (swipe, by, point) => {
        swipe.lastPoint = point;
        if (swipe.isPicking) {
          if (picker.moveTo(point.y)) {
            tickDrag(swipe.target);
          }
          return;
        }
        if (element.dataset["menuPeek"] === undefined) {
          width = element.querySelector<HTMLElement>(":scope > .place-menu")?.offsetWidth ?? 1;
          cloud = element.querySelector<HTMLElement>(":scope > .menu-cloud");
          cancelScreenSlide(element);
          element.dataset["menuPeek"] = "";
          letCloudOut(element);
          swipe.screen.style.transition = "none";
        }
        const from = swipe.wasOpen ? width : 0;
        const out = Math.min(Math.max(from + by, 0), width);
        swipe.screen.style.translate = `${out}px 0`;
        cloud?.style.setProperty("--menu-out", String(out / width));
        if (!swipe.wasOpen) {
          if (out >= width * FAR) {
            swipe.revealedAt ??= point;
            if (Math.abs(point.y - swipe.revealedAt.y) >= PICK_SLIDE_PX) {
              engagePicking(swipe, point.y);
              return;
            }
            if (
              swipe.holdFrom === undefined ||
              Math.hypot(point.x - swipe.holdFrom.x, point.y - swipe.holdFrom.y) > STILL_PX
            ) {
              swipe.holdFrom = point;
              clearHold(swipe);
              swipe.holdTimer = setTimeout(() => {
                if (!swipe.isPicking) {
                  engagePicking(swipe, swipe.lastPoint?.y ?? point.y);
                }
              }, HOLD_MS);
              activeHold = swipe.holdTimer;
            }
          } else {
            delete swipe.revealedAt;
            delete swipe.holdFrom;
            clearHold(swipe);
          }
        }
      },
      end: (swipe, by, speed, point) => {
        clearHold(swipe);
        if (swipe.isPicking) {
          if (point !== undefined) {
            if (picker.finishAt(point.y)) {
              tickDrag(swipe.target);
            }
          } else {
            picker.clear();
          }
          return;
        }
        const to = by + speed * CARRY_MS;
        delete element.dataset["menuPeek"];
        swipe.screen.style.removeProperty("transition");
        swipe.screen.style.removeProperty("translate");
        cloud?.style.removeProperty("--menu-out");
        cloud = null;
        const opens = swipe.wasOpen ? to > -width * FAR : to > width * FAR;
        setWants({ isOpen: opens, isAtOnce: false });
        if (!opens && !swipe.wasOpen) {
          void takeCloudBack(element);
        }
      },
    });
    return () => {
      stop();
      clearHold();
      picker.clear();
      cancelScreenSlide(element);
      delete element.dataset["menuPeek"];
      element
        .querySelector<HTMLElement>(":scope > .menu-cloud")
        ?.style.removeProperty("--menu-out");
    };
  }, [main, isOn, picker]);
  const toggle = useCallback(
    () => setWants(({ isOpen }) => ({ isOpen: !isOpen, isAtOnce: false })),
    [],
  );
  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, close]);
  return { isOpen, isAtOnce: wants.isAtOnce, toggle, close, picker };
}
