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
import { crossTo, endCrossing } from "./crossing.ts";
import type { Crossing } from "./crossing.ts";
import { useFlight } from "./flight.ts";
import { tickDrag, ticksWhileHeld } from "./haptics.ts";
import type { HeldTicks } from "./haptics.ts";
import { AddToHomeScreen } from "./home-screen.tsx";
import { go, MODELS_PATH, showInstead, usePath } from "./hooks.ts";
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
  catchScreen,
  goOnWithMenu,
  letCloudOut,
  lookAt,
  puffUp,
  putCloudBack,
  takeCloudBack,
} from "./menu-cloud.ts";
import { followPress, isNear } from "./press.ts";
import type { Press } from "./press.ts";
import { followSwipes, rowClosed, scrollsBack, SLOP, spendClick } from "./swipe.ts";
import type { SwipePoint } from "./swipe.ts";

export type MenuPicker = {
  readonly openForPick: () => void;
  readonly moveTo: (y: number) => boolean;
  readonly finishAt: (y: number) => boolean;
  readonly clear: () => void;
};

export const MenuContext = createContext<{
  isOpen: boolean;
  picker?: MenuPicker | undefined;
}>({
  isOpen: false,
});

export const MenuMoodContext = createContext<Mood>("glad");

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

const SWITCH = [
  { place: "focus", name: "Focus", Icon: FocusIcon },
  { place: "threads", name: "Threads", Icon: ThreadsIcon },
] as const;

const pressPlace = (to: Crossing) => {
  if (placeAt(location.pathname) !== to) {
    crossTo(to);
  }
};

// Of two quick presses side by side, iOS can click what the first one pressed for the second, click late or not at all.
const followSwitch = (event: ReactPointerEvent<HTMLElement>, to: Crossing) => {
  if (event.button !== 0 || !event.isPrimary || event.pointerType === "mouse") {
    return;
  }
  const { clientX: fromX, clientY: fromY } = event;
  const box = event.currentTarget.getBoundingClientRect();
  const press = followPress(event.nativeEvent, {
    moved: ({ x, y }) => {
      if (Math.hypot(x - fromX, y - fromY) >= SLOP) {
        press.end();
      }
    },
    lifted: ({ x, y }) => {
      if (isNear(box, x, y)) {
        spendClick();
        pressPlace(to);
      }
    },
  });
};

export function PlaceSwitch({ place, needs }: { place: Crossing; needs: number }) {
  return (
    <nav className="place-switch" aria-label="Focus and Threads">
      <i />
      {SWITCH.map(({ place: to, name, Icon }) => (
        <a
          key={to}
          href={PLACE_PATHS[to]}
          data-to={to}
          aria-label={
            to === "focus" && place !== "focus" && needs > 0 ? `${name}, ${needs} for you` : name
          }
          aria-current={to === place ? "page" : undefined}
          onPointerDown={(event) => followSwitch(event, to)}
          onClick={(event) => {
            if (!event.metaKey && !event.ctrlKey) {
              event.preventDefault();
              pressPlace(to);
            }
          }}
        >
          <Icon />
          {to === "focus" && needs > 0 && <span className="count">{needs}</span>}
        </a>
      ))}
    </nav>
  );
}

export function PlaceLinks({ counts }: { counts: MenuCounts }) {
  const here = usePath();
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

export function AppLinks() {
  const here = usePath();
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

export function PlaceShade({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  return (
    <button
      type="button"
      className="place-shade"
      aria-label="Close menu"
      inert={!isOpen}
      onClick={onClose}
    />
  );
}

// agent-default (not a user rule): 2026-12-30 — how long the menu button or an open swipe is held before picking starts.
const HOLD_MS = 260;
// agent-default (not a user rule): 2026-12-30 — how far a mouse or finger slides from the menu button before picking starts.
const BUTTON_SLIDE_PX = 8;
const BUTTON_SLIDE_TOUCH_PX = 20;

/** A loaded place brings its own menu button in place of the one that the finger landed on. */
const hasMenuButton = (screen: Element | null): boolean =>
  screen?.isConnected === true &&
  !screen.hasAttribute("data-under") &&
  screen.querySelector("[data-menu-button]") !== null;

function useMenuButton(onPress: () => void) {
  const { isOpen, picker } = use(MenuContext);
  const button = useRef<HTMLButtonElement>(null);
  const pressing = useRef<{ press: Press; isPicking: boolean; screen: Element | null }>(undefined);
  const haptics = useRef<HeldTicks>(undefined);

  useEffect(
    () => () => {
      const last = pressing.current;
      if (last !== undefined && !hasMenuButton(last.screen)) {
        last.press.end();
      }
    },
    [],
  );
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
    const screen = event.currentTarget.closest(".list, .place");
    const current = { press, isPicking: false, screen };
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
            openForPick: () => {
              endCrossing();
              flushSync(() => setWants({ isOpen: true, isAtOnce: false }));
            },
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
    const isOut = before.isOpen || main.current.dataset["cloudOut"] !== undefined;
    const isBeside = isOn && isOut && before.place !== place;
    if (isBeside) {
      goOnWithMenu(main.current);
    }
    if (isOpen) {
      if (!isBeside) {
        catchScreen(main.current);
      }
      const way = letCloudOut(main.current);
      if (!before.isOpen) {
        puffUp(main.current, way);
      }
    } else {
      if (isOn) {
        void takeCloudBack(main.current);
      } else {
        putCloudBack(main.current);
      }
    }
  }, [main, isOn, isOpen, place]);
  useEffect(() => {
    const element = main.current;
    if (element === null || !isOn || picker === undefined) {
      return undefined;
    }
    type Swipe = {
      screen: HTMLElement;
      target: Element;
      wasOpen: boolean;
      from: number;
      isPicking: boolean;
      hasSlid: boolean;
      out: number;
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
    let count: HTMLElement | null = null;
    let cloud: HTMLElement | null = null;
    let look: HTMLElement | null = null;
    let dot: HTMLElement | null = null;
    let sliding: HTMLElement | undefined;
    let peekingRow: HTMLElement | null = null;
    const endPeek = () => {
      delete element.dataset["menuPeek"];
      delete peekingRow?.dataset["menuPeek"];
      peekingRow = null;
      sliding?.style.removeProperty("transition");
      sliding?.style.removeProperty("translate");
      sliding = undefined;
      for (const one of [count, cloud, look, dot]) {
        one?.style.removeProperty("--menu-out");
      }
      menu = null;
      count = null;
      cloud = null;
      look = null;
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
          ":scope > .place:not([data-under]), :scope:not([data-inside]) > .list",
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
          endCrossing();
          menu = element.querySelector<HTMLElement>(":scope > .place-menu");
          width = menu?.offsetWidth ?? 1;
          count = menu?.querySelector<HTMLElement>(".count[data-asks]") ?? null;
          cloud = element.querySelector<HTMLElement>(":scope > .menu-cloud");
          look = cloud?.querySelector<HTMLElement>(".look") ?? null;
          dot = element.querySelector<HTMLElement>(":scope > .menu-dot");
          catchScreen(element);
          if (!swipe.isPicking) {
            swipe.from =
              swipe.screen.getBoundingClientRect().left -
              element.getBoundingClientRect().left -
              swipe.screen.offsetLeft;
          }
          element.dataset["menuPeek"] = "";
          peekingRow = swipe.target.closest<HTMLElement>(".row");
          if (peekingRow !== null) {
            peekingRow.dataset["menuPeek"] = "";
          }
          letCloudOut(element);
          sliding = swipe.screen;
          sliding.style.transition = "none";
        }
        swipe.out = Math.min(Math.max(swipe.from + by, 0), width);
        swipe.screen.style.translate = `${swipe.out}px 0`;
        const share = String(swipe.out / width);
        for (const one of [count, cloud, look, dot]) {
          one?.style.setProperty("--menu-out", share);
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
            : swipe.wasOpen
              ? lands >= Math.min(width * (1 - FAR), swipe.from)
              : lands > width * FAR;
        // When pointerup arrives late, the finger counts as having rested, so the swipe only opens the menu.
        const rested = (point?.at ?? 0) - (swipe.holdFrom?.at ?? 0);
        const picks =
          swipe.isPicking && opens && point !== undefined && (swipe.hasSlid || rested >= HOLD_MS);
        endPeek();
        if (picks) {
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
      endPeek();
    };
  }, [main, isOn, picker]);
  const toggle = useCallback(() => {
    endCrossing();
    setWants(({ isOpen }) => ({ isOpen: !isOpen, isAtOnce: false }));
  }, []);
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
