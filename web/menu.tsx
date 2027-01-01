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
import type { PointerEvent as ReactPointerEvent, ReactNode, RefObject } from "react";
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
  SearchIcon,
  ThreadsIcon,
  CostIcon,
  ModelsIcon,
  SettingsIcon,
} from "./icons.tsx";
import { openSearch } from "./palette.tsx";
import { PLACE_PATHS, placeAt } from "./places.ts";
import type { Place } from "./places.ts";
import {
  cancelScreenSlide,
  catchScreen,
  letCloudOut,
  lookAt,
  puffUp,
  putCloudBack,
  setBeside,
  slideScreenIn,
  takeCloudBack,
} from "./menu-cloud.ts";
import { followPress, isNear } from "./press.ts";
import type { Press } from "./press.ts";
import { followSwipes, rowClosed, scrollsBack, SLOP, spendClick } from "./swipe.ts";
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
    let from: Pick<SwipePoint, "x" | "y"> | undefined;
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
      <button
        type="button"
        className="place-link"
        onClick={() => {
          onClose(true);
          openSearch();
        }}
      >
        <SearchIcon />
        Search
      </button>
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

/**
 * The one cloud while the menu opens: it leaves its place on the screen that moves aside for the top of the menu. Its dot
 * goes to Focus and becomes the count there.
 */
export function MenuCloud({ needs, onPress }: { needs: number; onPress: () => void }) {
  return (
    <>
      <button
        type="button"
        className="menu-cloud"
        aria-hidden="true"
        tabIndex={-1}
        onClick={onPress}
      >
        <Cloud mood={use(MenuMoodContext)} />
      </button>
      {needs > 0 && <i className="menu-dot" aria-hidden="true" />}
    </>
  );
}

/** The dimmed edge of the screen while the menu is open, which closes the menu when pressed. */
export function PlaceShade({ onClose }: { onClose: () => void }) {
  return <button type="button" className="place-shade" aria-label="Close menu" onClick={onClose} />;
}

// agent-default (not a user rule): 2026-12-30 — how long the menu button or an open swipe is held before picking starts.
const HOLD_MS = 260;
// agent-default (not a user rule): 2026-12-30 — how far a mouse or finger slides from the menu button before picking starts.
const BUTTON_SLIDE_PX = 8;
const BUTTON_SLIDE_TOUCH_PX = 20;

/** Lets a phone's menu button toggle on a tap, or open and pick a destination in one slide. */
function useMenuButton(onPress: () => void) {
  const { isOpen, picker } = use(MenuContext);
  const button = useRef<HTMLButtonElement>(null);
  const pressing = useRef<{ press: Press; isPicking: boolean }>(undefined);
  const haptics = useRef<HeldTicks>(undefined);

  useEffect(() => () => pressing.current?.press.end(), []);
  useEffect(() => {
    if (button.current === null) {
      return undefined;
    }
    haptics.current = ticksWhileHeld(button.current);
    return haptics.current.stop;
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary || picker === undefined) {
      return;
    }
    const { pointerType, clientX: fromX, clientY: fromY } = event;
    const box = event.currentTarget.getBoundingClientRect();
    const wasOpen = isOpen;
    const slidesFrom = pointerType === "mouse" ? BUTTON_SLIDE_PX : BUTTON_SLIDE_TOUCH_PX;
    let hasSlid = false;
    let lastY = fromY;
    pressing.current?.press.end();
    const open = (y: number) => {
      current.isPicking = true;
      haptics.current?.tick();
      picker.openForPick();
      if (picker.moveTo(y)) {
        haptics.current?.tick();
      }
    };
    const press = followPress(event.nativeEvent, {
      holdMs: wasOpen ? undefined : HOLD_MS,
      held: () => open(lastY),
      moved: ({ x, y }) => {
        lastY = y;
        if (wasOpen) {
          return;
        }
        hasSlid ||= Math.hypot(x - fromX, y - fromY) >= slidesFrom;
        if (!current.isPicking && hasSlid) {
          press.noHold();
          open(y);
          return;
        }
        if (current.isPicking && picker.moveTo(y)) {
          haptics.current?.tick();
        }
      },
      lifted: ({ x, y, isHeld }) => {
        spendClick();
        if (!current.isPicking) {
          if (isNear(box, x, y) || pointerType === "mouse") {
            haptics.current?.tick();
            onPress();
          }
        } else if (!isHeld && !hasSlid) {
          // A tap, whose menu is open already.
          picker.clear();
        } else if (picker.finishAt(y)) {
          haptics.current?.tick();
        }
      },
      dropped: () => {
        if (current.isPicking) {
          picker.clear();
        }
      },
    });
    const current = { press, isPicking: false };
    pressing.current = current;
  };
  const onClick = () => {
    const last = pressing.current;
    if (last?.press.takeClick() === true && last.isPicking) {
      picker?.clear();
      return;
    }
    onPress();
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
 * the place under that. The place stays under the finger until it lets go. Once the menu is revealed, sliding up or down
 * (or holding briefly) also highlights an item to enter on release, and pulling back lets go of it.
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
  const mark = useCallback(
    (next: HTMLElement | undefined): boolean => {
      if (next === over.current) {
        return false;
      }
      delete over.current?.dataset["over"];
      if (next !== undefined) {
        next.dataset["over"] = "";
      }
      over.current = next;
      lookAt(main.current, next);
      return next !== undefined;
    },
    [main],
  );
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
  const pickedAt = useRef<number>(undefined);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { isOpen, place };
    const slidesFrom = pickedAt.current;
    pickedAt.current = undefined;
    if (main.current === null) {
      return;
    }
    if (isOpen) {
      catchScreen(main.current);
      letCloudOut(main.current);
      if (!before.isOpen) {
        puffUp(main.current);
      } else if (before.place !== place) {
        setBeside(main.current);
      }
    } else {
      if (wants.isAtOnce) {
        cancelScreenSlide(main.current);
      } else if (
        (before.isOpen || slidesFrom !== undefined) &&
        before.place !== place &&
        (before.place === "threads" || place === "threads")
      ) {
        slideScreenIn(main.current, slidesFrom);
      }
      if (isOn) {
        void takeCloudBack(main.current);
      } else {
        putCloudBack(main.current);
      }
    }
  }, [main, isOn, isOpen, place, wants.isAtOnce]);
  useEffect(() => {
    const element = main.current;
    if (element === null || !isOn || picker === undefined) {
      return undefined;
    }
    type Swipe = {
      screen: HTMLElement;
      target: Element;
      wasOpen: boolean;
      /** Where the screen was as the finger took hold of it, which may be on its way. */
      from: number;
      isPicking: boolean;
      /** Whether the finger went up or down along the menu, rather than rested there. */
      hasSlid: boolean;
      /** How far the place was moved aside last. */
      out: number;
      /** From where it counts whether the finger goes along the menu or still across it. */
      turnedAt?: SwipePoint;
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
    let menu: HTMLElement | null = null;
    let cloud: HTMLElement | null = null;
    let dot: HTMLElement | null = null;
    let sliding: HTMLElement | undefined;
    const endPeek = () => {
      delete element.dataset["menuPeek"];
      sliding?.style.removeProperty("transition");
      sliding?.style.removeProperty("translate");
      sliding = undefined;
      for (const one of [menu, cloud, dot]) {
        one?.style.removeProperty("--menu-out");
      }
      menu = null;
      cloud = null;
      dot = null;
    };
    const pick = (swipe: Swipe, y: number) => {
      clearHold(swipe);
      swipe.isPicking = true;
      if (picker.moveTo(y)) {
        tickDrag(swipe.target);
      }
    };
    const stopPicking = (swipe: Swipe) => {
      clearHold(swipe);
      swipe.isPicking = false;
      swipe.hasSlid = false;
      delete swipe.turnedAt;
      delete swipe.holdFrom;
      picker.clear();
    };
    const followAlong = (swipe: Swipe, point: SwipePoint) => {
      swipe.turnedAt ??= point;
      const along = Math.abs(point.y - swipe.turnedAt.y);
      const across = Math.abs(point.x - swipe.turnedAt.x);
      if (swipe.isPicking) {
        swipe.hasSlid ||= along >= PICK_SLIDE_PX;
        if (picker.moveTo(point.y)) {
          tickDrag(swipe.target);
        }
        return;
      }
      if (along >= PICK_SLIDE_PX && along > across) {
        swipe.hasSlid = true;
        pick(swipe, point.y);
        return;
      }
      if (across >= PICK_SLIDE_PX) {
        swipe.turnedAt = point;
      }
      if (
        swipe.holdFrom === undefined ||
        Math.hypot(point.x - swipe.holdFrom.x, point.y - swipe.holdFrom.y) > STILL_PX
      ) {
        swipe.holdFrom = point;
        clearHold(swipe);
        swipe.holdTimer = setTimeout(() => pick(swipe, swipe.lastPoint?.y ?? point.y), HOLD_MS);
        activeHold = swipe.holdTimer;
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
        return screen !== null && isIn && !rowClosed.byPress
          ? { screen, target, wasOpen, isPicking: false, hasSlid: false, from: 0, out: 0 }
          : undefined;
      },
      rests: (swipe, by) => {
        if (!swipe.isPicking) {
          return false;
        }
        if (element.dataset["menuPeek"] !== undefined) {
          picker.openForPick();
          endPeek();
          swipe.from = width - by;
        }
        return true;
      },
      goes: ({ screen, target, wasOpen }, by) =>
        wasOpen ? by < 0 : by > 0 && !scrollsBack(target, screen),
      move: (swipe, by, point) => {
        swipe.lastPoint = point;
        if (element.dataset["menuPeek"] === undefined) {
          menu = element.querySelector<HTMLElement>(":scope > .place-menu");
          width = menu?.offsetWidth ?? 1;
          cloud = element.querySelector<HTMLElement>(":scope > .menu-cloud");
          dot = element.querySelector<HTMLElement>(":scope > .menu-dot");
          catchScreen(element);
          if (!swipe.isPicking) {
            swipe.from =
              swipe.screen.getBoundingClientRect().left -
              element.getBoundingClientRect().left -
              swipe.screen.offsetLeft;
          }
          element.dataset["menuPeek"] = "";
          letCloudOut(element);
          sliding = swipe.screen;
          sliding.style.transition = "none";
        }
        swipe.out = Math.min(Math.max(swipe.from + by, 0), width);
        swipe.screen.style.translate = `${swipe.out}px 0`;
        for (const one of [menu, cloud, dot]) {
          one?.style.setProperty("--menu-out", String(swipe.out / width));
        }
        if (swipe.wasOpen) {
          return;
        }
        if (swipe.out >= width * FAR) {
          followAlong(swipe, point);
        } else {
          stopPicking(swipe);
        }
      },
      end: (swipe, by, speed, point) => {
        clearHold(swipe);
        const lands = swipe.from + by + speed * CARRY_MS;
        const opens =
          point === undefined
            ? latest.current || swipe.isPicking
            : lands > width * (swipe.wasOpen ? 1 - FAR : FAR);
        // Told late of a lift, the page took the finger to rest: it only opened the menu.
        const rested = (point?.at ?? 0) - (swipe.holdFrom?.at ?? 0);
        const picks =
          swipe.isPicking && opens && point !== undefined && (swipe.hasSlid || rested >= HOLD_MS);
        endPeek();
        if (picks) {
          const item = menuItemAt(element, point.y);
          if (item !== undefined && item.getAttribute("aria-current") === null) {
            pickedAt.current = swipe.out;
          }
          if (picker.finishAt(point.y)) {
            tickDrag(swipe.target);
            void takeCloudBack(element);
            return;
          }
        }
        picker.clear();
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
      endPeek();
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
