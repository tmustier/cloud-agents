import { actions, extract, registerCustomAction } from "@antithesishq/bombadil/browser";
import type { ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil/actions";
import { ONE_PANE } from "../../web/panes.ts";
import { keyboardTop } from "./keyboard-top.ts";
import { SCREENS } from "./screens.ts";

export const OVERLAY = "dialog[open], [role=dialog], [role=alertdialog]";

/** What the trace can distinguish. A chat with three dialogs still has just one address. */
export const visit = extract(({ document, window }) => {
  const { pathname, hash } = window.location;
  const path = pathname + hash;
  const visible = (selector: string) =>
    [...document.querySelectorAll(selector)].some((one) =>
      one.checkVisibility({ visibilityProperty: true }),
    );
  const screens = SCREENS.filter(
    (one) => one.path === path && (one.shows === undefined || visible(one.shows)),
  ).map((one) => one.name);
  const states = [
    window.matchMedia(ONE_PANE).matches ? "phone" : "wide",
    ...(visible(OVERLAY) ? ["dialog"] : []),
    ...(visible("main[data-menu]") ? ["menu"] : []),
    ...(visible(".row[data-open]:not([inert] *)") ? ["swiped row"] : []),
    ...(keyboardTop(window) < window.innerHeight ? ["keyboard"] : []),
    ...([...document.querySelectorAll(".field [contenteditable=true]")].some(
      (field) => field.checkVisibility() && field.textContent.trim() !== "",
    )
      ? ["writing"]
      : []),
  ];
  return { path, states, screens };
});

/** A message opens its chat; for the other links, walk into that entry as in test:loads. */
const follow = registerCustomAction("FollowLink", async (_document, window, path: string) => {
  if (/^\/a\/[\w-]+$/.test(path)) {
    window.navigator.serviceWorker.dispatchEvent(
      new MessageEvent("message", { data: { open: path } }),
    );
  } else {
    window.history.pushState({ inside: true, from: window.location.pathname }, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
});

const paths = new Set(SCREENS.map((one) => one.path));
const needsContent = new Set(
  SCREENS.filter((one) => one.shows !== undefined && one.open === undefined).map((one) => one.path),
);
const seen = new Set<string>();

/** Steer towards the links outside the first listful of rows, then let ordinary presses take over. */
export const links: ActionGenerator<ActionTemplate> = actions(() => {
  const { path, states, screens } = visit.current;
  if (screens.length > 0 || !needsContent.has(path)) {
    seen.add(path);
  }
  if (states.includes("dialog") || states.includes("menu")) {
    return [];
  }
  return [...paths].flatMap((one) => (one === path || seen.has(one) ? [] : [follow(one)]));
});
