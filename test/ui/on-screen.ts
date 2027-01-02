import { THREE_PANES, TWO_PANES } from "../../web/panes.ts";
import { pageAt } from "../../src/page-route.ts";
import { OVERLAY } from "./explore.ts";

const visible = (one: Element) => one.checkVisibility({ visibilityProperty: true });
const isHere = (document: Document, selector: string) =>
  [...document.querySelectorAll(selector)].some(visible);

const keepsFiles = (window: Window) =>
  window.matchMedia(THREE_PANES).matches && window.localStorage.getItem("beside") !== null;

/** An address names a place, something over it, or a panel replacing or beside a specific chat. */
export function wrongScreen(document: Document, window: Window): string | null {
  const { pathname } = document.location;
  const page = pageAt(pathname);
  const main = document.querySelector("main");
  if (page === undefined || main === null) {
    return null;
  }
  const has = (selector: string) =>
    isHere(document, selector)
      ? null
      : `${pathname} expected ${selector}, saw ${main.outerHTML.slice(0, 90)}`;
  if (page.place !== undefined) {
    return has(
      `main[data-place="${page.place}"]:not([data-over]) > .${page.place === "threads" ? "list" : "place"}`,
    );
  }
  if (page.id === undefined) {
    const label = { new: "New thread", models: "Models", settings: "Settings", cost: "Cost" };
    if (
      page.screen === "new" ||
      page.screen === "models" ||
      page.screen === "settings" ||
      page.screen === "cost"
    ) {
      return has(`main[data-over] > .chat[aria-label="${label[page.screen]}"]`);
    }
    return null;
  }
  const selected = main.querySelector<HTMLAnchorElement>(
    '.list a[data-agent][aria-current="page"]',
  );
  if (selected !== null && visible(selected) && selected.dataset["agent"] !== page.id) {
    return `${pathname}: list still on ${selected.pathname}`;
  }
  const panel =
    page.file !== undefined
      ? "file-page"
      : page.portal !== undefined
        ? "portal"
        : page.view === "agents"
          ? "started-page"
          : page.view === "terminal"
            ? "shell-page"
            : page.view;
  if (panel !== undefined) {
    return has(`main > .agent > .beside-slot .${panel}`);
  }
  const chat = main.querySelector(":scope > .agent > .chat");
  if (chat === null) {
    const opening = main.querySelector(":scope > .chat")?.ariaLabel;
    return opening === "Agent" || opening === "Starting agent…" || opening === document.title
      ? has("main[data-over] > .chat")
      : `${pathname}: expected a chat, saw ${opening ?? "no screen"}`;
  }
  if (chat.ariaLabel !== "Agent" && chat.ariaLabel !== document.title) {
    return `${pathname}: title ${document.title}, chat ${chat.ariaLabel}`;
  }
  // Files opened in a wide window stay beside whichever chat shows next, until they are closed.
  const beside = main.querySelector(":scope > .agent[data-beside] > .beside-slot > .changes");
  return beside !== null && keepsFiles(window)
    ? has("main > .agent[data-beside] > .chat")
    : has("main > .agent:not([data-beside]) > .chat");
}

/** On wide screens the list stays within reach. On a phone the bar leads back, or opens the menu. */
export function noWayOut(document: Document, window: Window): string | null {
  const main = document.querySelector("main");
  const isWritingOnItsSide =
    window.matchMedia("(height < 500px)").matches &&
    document.documentElement.style.getPropertyValue("--page-height") !== "";
  const isWritingOnACard =
    document.activeElement?.matches(
      ".focus-card :is(input, textarea, [contenteditable='true'])",
    ) === true;
  if (
    main === null ||
    isWritingOnItsSide ||
    isWritingOnACard ||
    isHere(
      document,
      `${OVERLAY}, [role=menu], [role=listbox], :popover-open, .sheet, [data-menu], .palette`,
    )
  ) {
    return null;
  }
  const exits = window.matchMedia(TWO_PANES).matches
    ? ".list .bar button, .list .bar a"
    : main.hasAttribute("data-over")
      ? '.bar button:is([aria-label^="All threads"], [aria-label="Back"])'
      : "[data-menu-button]";
  for (const one of main.querySelectorAll(exits)) {
    const { x, y, width, height } = one.getBoundingClientRect();
    if (
      !one.matches(":disabled") &&
      one.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    ) {
      return null;
    }
  }
  return `${document.location.pathname} has no reachable ${exits}`;
}

/** Modal popups can own another menu or picker in a separate portal, but never a hidden input behind them. */
export function strandedFocus(document: Document): string | null {
  const focused = document.activeElement;
  if (
    focused === null ||
    focused === document.body ||
    focused.matches(".keyboard-hold") ||
    !isHere(document, OVERLAY)
  ) {
    return null;
  }
  return focused.closest("[inert], [aria-hidden=true]") === null && visible(focused)
    ? null
    : `${document.location.pathname}: focus behind dialog on ${focused.outerHTML.slice(0, 140)}`;
}
