import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode, RefObject } from "react";
import { Cloud } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { useFlight } from "./flight.ts";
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
import { PLACE_PATHS } from "./places.ts";
import type { Place } from "./places.ts";
import { letCloudOut, takeCloudBack } from "./menu-cloud.ts";
import { followSwipes, rowClosed, scrollsBack } from "./swipe.ts";

/** Whether the menu is open, for the buttons that open it, and how the cloud that does looks. */
export const MenuContext = createContext<{ isOpen: boolean; mood: Mood }>({
  isOpen: false,
  mood: "glad",
});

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
  return (
    <nav className="place-menu" aria-label="Menu" inert={!isOpen}>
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

/** The one cloud while the menu opens: it leaves its place on the screen that moves aside for the top of the menu. */
export function MenuCloud({ needs, onPress }: { needs: number; onPress: () => void }) {
  return (
    <button type="button" className="menu-cloud" aria-hidden="true" tabIndex={-1} onClick={onPress}>
      <Cloud mood={use(MenuContext).mood} />
      {needs > 0 && <i />}
    </button>
  );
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
  const { isOpen, mood } = use(MenuContext);
  const cloud = useRef<HTMLSpanElement>(null);
  useFlight(cloud, isShown);
  return (
    <button
      type="button"
      className="cloud-button only-narrow"
      aria-label={menuLabel(needs)}
      aria-expanded={isOpen}
      onClick={onPress}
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
  return (
    <button
      type="button"
      className="icon only-narrow"
      aria-label={menuLabel(needs)}
      aria-expanded={use(MenuContext).isOpen}
      onClick={onPress}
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

const NOT_FROM =
  "input, textarea, [contenteditable='true'], .filters, .slippy, .hold-new, .flyer, .focus[data-flips-back], dialog, [role='dialog']";

/**
 * Lets a swipe to the right push the place on screen aside, which shows the menu under it, as a chat pushed aside shows
 * the place under that. `isOn` while a place is on top on a phone.
 */
export function useMenu(main: RefObject<HTMLElement | null>, isOn: boolean) {
  const [wants, setWants] = useState({ isOpen: false, isAtOnce: false });
  const isOpen = wants.isOpen && isOn;
  if (wants.isOpen && !isOn) {
    setWants({ isOpen: false, isAtOnce: true });
  }
  const latest = useRef(isOpen);
  useEffect(() => {
    latest.current = isOpen;
  }, [isOpen]);
  useLayoutEffect(() => {
    if (main.current === null) {
      return;
    }
    if (isOpen) {
      letCloudOut(main.current);
    } else {
      void takeCloudBack(main.current);
    }
  }, [main, isOpen]);
  useEffect(() => {
    const element = main.current;
    if (element === null || !isOn) {
      return undefined;
    }
    const width = () =>
      element.querySelector<HTMLElement>(":scope > .place-menu")?.offsetWidth ?? 1;
    const stop = followSwipes<{ screen: HTMLElement; target: Element }>(element, {
      start: (target) => {
        const screen = element.querySelector<HTMLElement>(
          ":scope > .place, :scope:not([data-inside]) > .list",
        );
        const isIn =
          latest.current ||
          (screen?.contains(target) === true && target.closest(NOT_FROM) === null);
        const isAboutRow = Date.now() - rowClosed.at < CLOSED_MS;
        return screen !== null && isIn && !isAboutRow ? { screen, target } : undefined;
      },
      goes: ({ screen, target }, by) =>
        latest.current ? by < 0 : by > 0 && !scrollsBack(target, screen),
      move: ({ screen }, by) => {
        element.dataset["menuPeek"] = "";
        letCloudOut(element);
        const from = latest.current ? width() : 0;
        const out = Math.min(Math.max(from + by, 0), width());
        screen.style.transition = "none";
        screen.style.translate = `${out}px 0`;
        element.style.setProperty("--menu-out", String(out / width()));
      },
      end: ({ screen }, by, speed) => {
        const to = by + speed * CARRY_MS;
        delete element.dataset["menuPeek"];
        screen.style.removeProperty("transition");
        screen.style.removeProperty("translate");
        element.style.removeProperty("--menu-out");
        const opens = latest.current ? to > -width() * FAR : to > width() * FAR;
        setWants({ isOpen: opens, isAtOnce: false });
        if (!opens && !latest.current) {
          void takeCloudBack(element);
        }
      },
    });
    return () => {
      stop();
      delete element.dataset["menuPeek"];
      element.style.removeProperty("--menu-out");
    };
  }, [main, isOn]);
  const toggle = useCallback(
    () => setWants(({ isOpen }) => ({ isOpen: !isOpen, isAtOnce: false })),
    [],
  );
  const close = useCallback((isAtOnce = false) => setWants({ isOpen: false, isAtOnce }), []);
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
  return { isOpen, isAtOnce: wants.isAtOnce, toggle, close };
}
