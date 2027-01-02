import process from "node:process";
import { fc } from "../property.ts";
import { DEVICES, IN_SAFARI } from "./devices.ts";
import type { Device } from "./devices.ts";
import { press, SCREENS } from "./screens.ts";
import { lists } from "./layout-data.ts";
import type { Screen } from "./screens.ts";
import { WRITTEN } from "./written.ts";

export type Answers =
  | "typical"
  | "varied"
  | "empty"
  | "one"
  | "offline"
  | "timeout"
  | "denied"
  | "broken"
  | "refused"
  | "signed-out";
export type Example = {
  screen: Screen;
  width: number;
  height: number;
  scheme: "light" | "dark";
  scale: number;
  answers: Answers;
  letters: number;
  keyboard?: string;
  /** Typed once the keyboard is up. */
  draft?: string;
  /** Each field there is gets written in, with the keyboard of this device. */
  writesOn?: Device;
  /** It was turned before anything was written, after which iOS says wrong heights. */
  wasTurned?: true;
  /** Goes through every device of `devices.ts` with the page left open. */
  isTour?: true;
};

const click = (selector: string) => `document.querySelector(${JSON.stringify(selector)}).click()`;
/**
 * With the keyboard down: opened while the message box is written in, a list's search field takes the keyboard over,
 * which the cases that write in it look at.
 */
const clickUnwritten = (selector: string) =>
  `(async () => {
    document.activeElement?.blur();
    while (document.querySelector("[data-written]") !== null) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    ${click(selector)};
  })()`;
const phone: Array<Screen> = [
  {
    name: "Menu",
    path: "/",
    open: click(".list [data-menu-button]"),
    shows: "main[data-menu] .place-menu",
  },
  {
    name: "Search",
    path: "/",
    open: click('.list button[aria-label="Search"]'),
    shows: ".palette input",
  },
  {
    name: "Chat sheet",
    path: "/a/merged",
    open: click('.agent [aria-label="More"]'),
    shows: ".sheet .setup",
  },
  {
    name: "Models, a provider open",
    path: "/settings/models",
    open: click('.models-page .item[aria-label="Anthropic"] > .item-head'),
    shows: ".ways",
  },
  {
    name: "Share on a phone, with a public link",
    path: "/a/works",
    open: press("More", "Share"),
    shows: ".share-thread a",
  },
  {
    name: "Share on a phone, turning the link off",
    path: "/a/works",
    open: press("More", "Share", "Turn off public link"),
    shows: ".share-thread .share-main",
  },
];
const more: Array<Screen> = [
  {
    name: "Shared link in Settings",
    path: "/settings/links",
    open: click("[data-part=links] .item-head"),
    shows: ".share-thread a",
  },
  { name: "Chat with an agent's brief", path: "/a/child", shows: ".from-agent" },
  { name: "Chat with a form", path: "/a/fill", shows: ".questions" },
  { name: "Question with several answers", path: "/a/several", shows: ".options[data-several]" },
  { name: "Pictures to choose several of", path: "/a/several-seen", shows: ".weighed .choose svg" },
  { name: "Chat with choices in a form", path: "/a/waiver", shows: ".chosen-from" },
  { name: "Chat with a sign-in", path: "/a/connect", shows: ".questions" },
  { name: "Chat about a failure", path: "/a/failed" },
  { name: "Chat with recordings", path: "/a/films", shows: "video" },
  { name: "Chat with before and after", path: "/a/merged" },
  { name: "Files sent by an agent", path: "/a/parish/changes", shows: ".files .sent" },
  { name: "File reader", path: "/a/parish/file/sent-notes", shows: ".file-page" },
  { name: "Code reader", path: "/a/parish/file/sent-search", shows: ".file-text > [data-line]" },
  { name: "Patch reader", path: "/a/parish/file/sent-patch", shows: '[data-kind="add"]' },
  { name: "Preview", path: "/a/pull/portal/5173", shows: ".portal iframe" },
  { name: "Hundreds of agents", path: "/a/century/agents", shows: ".started-row" },
  {
    name: "Model picker",
    path: "/new",
    open: clickUnwritten('.setup button[aria-label="Model"]'),
    shows: ".picker",
  },
  {
    name: "Project picker",
    path: "/new",
    open: clickUnwritten(".setup button:has(.gist)"),
    shows: ".picker",
  },
];

/** What opens over a wide page. */
const over: Array<Screen> = [
  {
    name: "More menu",
    path: "/a/merged",
    open: click('.agent [aria-label="More"]'),
    shows: ".menu:popover-open",
  },
  { name: "Plan", path: "/a/merged", open: click("button.ring"), shows: ".plan" },
  {
    name: "Figures",
    path: "/a/merged",
    open: click("button.figures"),
    shows: '[class*="popover-module_popup"]',
  },
  {
    name: "Thinking",
    path: "/a/merged",
    open: click(".footer .level"),
    shows: '[class*="dropdown-module_popup"]',
  },
  {
    name: "Share",
    path: "/a/merged",
    open: press("More", "Share…"),
    shows: ".share-thread .share-main",
  },
  {
    name: "Share, with a public link",
    path: "/a/works",
    open: press("More", "Share…"),
    shows: ".share-thread a",
  },
  {
    name: "Share, about to delete the link",
    path: "/a/works",
    open: press("More", "Share…", "Turn off public link"),
    shows: ".share-thread .share-main",
  },
  {
    name: "Share with the workspace",
    path: "/a/merged",
    open: press("More", "Share…", "Workspace"),
    shows: "dialog[open] .choice",
  },
  { name: "Later", path: "/focus", open: press("Later"), shows: "dialog[open]" },
  {
    name: "Search over the page",
    path: "/",
    open: click(".search.only-wide"),
    shows: ".palette input",
  },
];

// agent-default (not a user rule): 2026-12-30 — one extra size per screen, favouring the edges of the three layouts.
const sample = fc.record({
  width: fc.oneof(fc.constantFrom(859, 860, 1199, 1200), fc.integer({ min: 320, max: 1600 })),
  height: fc.oneof(fc.constantFrom(499, 500), fc.integer({ min: 320, max: 1000 })),
  scheme: fc.constantFrom("light", "dark"),
  letters: fc.integer({ min: 48, max: 160 }),
});

const REPLY: Screen = {
  name: "Reply in Focus",
  path: "/focus",
  open: click(".focus-card:not([inert]) .reply-line"),
  shows: '.reply-box [role="textbox"]',
};
const LONG_DRAFT = "The second one reads better on a phone, as its title does not wrap. ".repeat(6);

// agent-default (not a user rule): 2027-01-01 — phones upright and on their side, and the menus and dialogs of a wide page.
const WRITES_ON = new Set([
  "iPhone",
  "iPhone on its side",
  "Duo folded",
  "Duo folded on its side",
  "iPad mini on its side",
]);

const WRITTEN_IN = new Set(["/new", "/a/asks", "/a/works"]);

export async function examples(): Promise<Array<Example>> {
  const all: Array<Example> = [];
  const screens: Array<Screen> = [
    ...SCREENS,
    ...more,
    ...phone,
    {
      name: "Folded group",
      path: "/",
      open: click('.group[data-section="working"] h2 button'),
      shows: '.group[data-section="working"] .marks > .sign',
    },
  ];
  const generated = (
    await fc.sample(sample, {
      numRuns: screens.length,
      seed: Number(process.env["PROPERTY_SEED"] ?? 20_261_230),
    })
  ).values();
  for (const screen of screens) {
    const next = generated.next();
    if (next.done) {
      throw new Error("No layout drawn");
    }
    const { width, height, scheme, letters } = next.value;
    const wideOnly = screen.open !== undefined && SCREENS.includes(screen);
    const phoneOnly = phone.includes(screen);
    const narrow: Example = {
      screen,
      width: 320,
      height: 568,
      scheme: "dark",
      scale: 1,
      answers: "varied",
      letters,
    };
    const large: Example = {
      ...narrow,
      width: 402,
      height: 874,
      scale: 1.3,
      scheme: "light",
      answers: "typical",
    };
    const wide: Example = { ...narrow, width: 1600, height: 900, scheme: "light" };
    if (!wideOnly) {
      all.push(narrow, large);
    }
    if (!phoneOnly) {
      all.push(wide);
    }
    all.push({
      ...narrow,
      width: wideOnly ? Math.max(860, width) : phoneOnly ? Math.min(859, width) : width,
      height: wideOnly ? Math.max(500, height) : height,
      scheme,
      scale: 1.25,
    });
    if (screen.path === "/settings/secrets") {
      all.push({ ...narrow, scale: 1.25 });
    }
    if (screen.path === "/settings/platform" || screen.path === "/settings/secrets") {
      all.push({ ...narrow, width: 1200, height: 320, scale: 1.25 });
    }
    if (screen.path === "/a/works/changes") {
      all.push({ ...narrow, height: 627, scale: 1.25, letters: 240 });
    }
    if (screen.path === "/focus") {
      all.push({ ...narrow, width: 390, height: 320, scale: 1.25 });
    }
    const [first] = DEVICES;
    if (first === undefined) {
      throw new Error("No devices");
    }
    all.push({
      ...narrow,
      ...(wideOnly ? { width: 1376, height: 1000 } : { width: first.width, height: first.height }),
      answers: "typical",
      isTour: true,
    });
    if (WRITTEN_IN.has(screen.path) && screen.open === undefined) {
      all.push({
        ...narrow,
        width: first.width,
        height: first.height,
        answers: "typical",
        keyboard: '.field [contenteditable="true"]',
        isTour: true,
      });
    }
    if (screen.open !== undefined) {
      continue;
    }
    if (lists.has(screen.path)) {
      all.push({ ...narrow, answers: "empty" }, { ...large, answers: "one" });
    }
    if (["/new", "/a/works/agents", "/a/asks", "/a/choice", "/a/works"].includes(screen.path)) {
      all.push({
        ...large,
        answers: "varied",
        width: 375,
        height: 740,
        keyboard: screen.path.endsWith("agents")
          ? 'input[type="search"]'
          : '.field [contenteditable="true"]',
      });
    }
    if (screen.path === "/") {
      for (const answers of [
        "offline",
        "timeout",
        "denied",
        "broken",
        "refused",
        "signed-out",
      ] as const) {
        all.push({ ...narrow, answers });
      }
    } else if (
      ["/settings", "/cost", "/settings/models", "/a/works/changes"].includes(screen.path)
    ) {
      all.push({ ...narrow, answers: "refused" });
    }
  }
  for (const screen of over) {
    all.push({
      screen,
      width: 1440,
      height: 900,
      scheme: "light",
      scale: 1,
      answers: "typical",
      letters: 60,
    });
  }
  for (const draft of [undefined, LONG_DRAFT]) {
    const reply = {
      screen: REPLY,
      width: 402,
      height: 812,
      scheme: "light",
      scale: 1,
      answers: "typical",
      letters: 48,
      keyboard: '.reply-box [role="textbox"]',
      ...(draft !== undefined && { draft }),
    } as const;
    all.push(
      { ...reply, isTour: true },
      { ...reply, width: 320, height: 568 },
      // Two panes in the lowest window that has them.
      { ...reply, width: 860, height: 500 },
      { ...reply, width: 951, height: 589 },
    );
  }
  for (const screen of WRITTEN) {
    for (const [writesOn, wasTurned] of [
      ...DEVICES.filter(({ name }) => WRITES_ON.has(name)).map((one) => [one, false] as const),
      ...DEVICES.map((one) => [one, true] as const),
      ...IN_SAFARI.map((one) => [one, true] as const),
    ]) {
      const { width, height } = writesOn;
      if (
        screen.on === undefined ||
        screen.on === (width < 860 || height < 500 ? "phone" : "wide")
      ) {
        all.push({
          screen,
          width,
          height,
          scheme: "dark",
          scale: 1,
          answers: "typical",
          letters: 60,
          writesOn,
          ...(wasTurned && { wasTurned }),
        });
      }
    }
  }
  return all;
}
