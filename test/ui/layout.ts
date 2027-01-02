import { TWO_PANES } from "../../web/panes.ts";
import { checkControls } from "./layout-controls.ts";
import { checkMiddle } from "./layout-middle.ts";
import { checkRows } from "./layout-rows.ts";
import { checkText } from "./layout-text.ts";
import { checkContrast } from "./layout-contrast.ts";
import type { Example } from "./layout-cases.ts";
import { answer, lists } from "./layout-data.ts";
import { cutOffBox, scrolledAway } from "./cut-off-box.ts";
import { besideWhatIsOpen, leaves } from "./layout-beside.ts";
import { checkCorners } from "./layout-corners.ts";
import { checkInsets } from "./layout-insets.ts";
import type { Device } from "./devices.ts";
import { keyboardTop } from "./keyboard-top.ts";
import { checkNames } from "./layout-names.ts";
import {
  aimAt,
  checkNotWritten,
  checkWritten,
  hearFrames,
  isWriting,
  writable,
} from "./layout-writing.ts";

let one: Example;
let pending = 0;
let answered = 0;

/** The app on a Home Screen, where notifications are still off, has a line more to show than a page in Safari. */
function openFromHomeScreen() {
  const ask = window.matchMedia.bind(window);
  window.matchMedia = (query) =>
    query === "(display-mode: standalone)" ? ask("(width >= 0px)") : ask(query);
  Object.defineProperty(Notification, "permission", { get: () => "default" });
}

/** Chrome lays out the lines of code below the screen only as they come near, and guesses their height until then. */
function layAllLinesOut() {
  const style = document.createElement("style");
  style.textContent = ".file-text > [data-line] { content-visibility: visible !important; }";
  document.head.append(style);
}

function start(example: Example) {
  one = example;
  document.addEventListener("DOMContentLoaded", layAllLinesOut);
  hearFrames();
  localStorage.setItem("appearance", one.scheme);
  if (one.answers === "signed-out") {
    sessionStorage.setItem("signed-in-at", String(Date.now()));
  }
  if (one.writesOn !== undefined) {
    sessionStorage.setItem("keyboard/turned", "1");
  }
  if (one.isTour) {
    openFromHomeScreen();
  }
  if (one.answers === "offline") {
    Object.defineProperty(navigator, "onLine", { value: false });
  }
  if (one.scale !== 1) {
    document.addEventListener("DOMContentLoaded", () => {
      const root = document.documentElement;
      for (const part of ["title", "head", "body", "dense", "label"]) {
        const token = `--text-${part}`;
        const size = Number.parseFloat(getComputedStyle(root).getPropertyValue(token));
        root.style.setProperty(token, `${size * one.scale}px`);
      }
    });
  }
  const real = window.fetch;
  window.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "object" && "url" in input ? input.url : String(input),
      location.href,
    );
    const read = () => real(input, init);
    // Every page shares one preview, which would open the reply of one on the card of the next.
    if (url.pathname.startsWith("/api/drafts/") && init?.method === "POST") {
      return Response.json({ count: 1 });
    }
    if (!url.pathname.startsWith("/api/") || (init?.method ?? "GET") !== "GET") {
      return read();
    }
    pending++;
    try {
      return await answer(url.pathname.slice(5), read, one);
    } finally {
      pending--;
      answered = performance.now();
    }
  };
}

// agent-default (not a user rule): 2026-12-30 — let the last answer paint before measuring. A stalled preview fails rather than leaving the test running.
const QUIET = 250;
// agent-default (not a user rule): 2027-01-02 — eight seconds of polling, excluding time Chrome spends descheduled on a busy runner.
const POLL_MS = 40;
const POLLS = 8000 / POLL_MS;
const moves = (effect: AnimationEffect | null): effect is KeyframeEffect =>
  effect !== null && "target" in effect;
const has = (selector: string) =>
  [...document.querySelectorAll(selector)].some((node) =>
    node.checkVisibility({ visibilityProperty: true }),
  );
async function ready(expected?: string) {
  let calmSince: number | undefined;
  for (let poll = 0; poll < POLLS; poll++) {
    const mounted = document.querySelector("#root main, #root .sign-in .notice") !== null;
    const waiting = [
      ...document.querySelectorAll(
        "#opening:not([data-off]), .rows[data-sizing], .chat > .bar[data-pending], .part-cover, .report-cover, .list-cover, .what-cover, .loading",
      ),
    ].some((node) => node.checkVisibility({ visibilityProperty: true }));
    const entering = document
      .getAnimations()
      .some(
        (item) =>
          item.playState === "running" &&
          item.effect?.getComputedTiming().iterations !== Infinity &&
          moves(item.effect) &&
          item.effect.target?.matches(
            ".deck, .focus-card, .sheet, .place, .list, .list .group *, .picker, dialog, [role=dialog]",
          ),
      );
    if (expected?.includes(".live-page") && !has(expected)) {
      document.querySelector(".made > .live-page")?.scrollIntoView({ block: "center" });
    }
    const calm =
      mounted &&
      !waiting &&
      (one.screen.path !== "/focus" || has(".focus-card, .all-clear")) &&
      (expected === undefined || has(expected)) &&
      !entering &&
      pending === 0;
    calmSince = calm ? (calmSince ?? performance.now()) : undefined;
    if (calmSince !== undefined && performance.now() - Math.max(answered, calmSince) > QUIET) {
      await document.fonts.ready;
      return;
    }
    await new Promise((done) => {
      setTimeout(done, POLL_MS);
    });
  }
  throw new Error(
    `Waiting for ${expected ?? "the app"} (${pending} unanswered): ${document.body.innerText.slice(0, 80)}`,
  );
}

const count = (selector: string) =>
  [...document.querySelectorAll(selector)].filter((node) =>
    node.checkVisibility({ visibilityProperty: true }),
  ).length;

function checkExamples({ screen, answers }: Example, found: Array<string>) {
  const list = lists.get(screen.path);
  if (list && (answers === "empty" || answers === "one")) {
    const n = count(list.rows);
    if (n !== (answers === "empty" ? 0 : 1)) {
      found.push(`Expected ${answers}, saw ${n} rows`);
    }
    if (answers === "empty" && !list.empty.test(document.body.innerText)) {
      found.push("Missing empty message");
    }
  }
  if (answers !== "varied" || screen.open !== undefined) {
    return;
  }
  if (screen.path === "/" && !has(".list .group .row a[data-agent]")) {
    found.push("The list of threads did not open");
  }
  if (screen.path === "/a/century/agents" && count(".started-row") < 200) {
    found.push("Expected hundreds of agents");
  }
  if (
    screen.path === "/a/asks" &&
    (count(".questions .option") < 5 ||
      !document.querySelector(".questions")?.textContent.includes("unbroken"))
  ) {
    found.push("The long question with five options did not open");
  }
  if (screen.path === "/a/forecast") {
    const ratios = new Set(
      [...document.querySelectorAll<HTMLImageElement>(".views img")].map(
        (el) => el.naturalWidth / el.naturalHeight,
      ),
    );
    if (!ratios.has(20) || !ratios.has(1 / 20)) {
      found.push("The tall and wide pictures didn't load");
    }
  }
  if (
    screen.path === "/a/asks" &&
    matchMedia(TWO_PANES).matches &&
    document.querySelector(".ring > span")?.textContent !== "100"
  ) {
    found.push("Missing three-digit usage ring");
  }
}

/** A reply lies over the end of its card until it is sent or a press beside it closes it. */
const controls = () =>
  one.screen.path === "/focus" && one.keyboard !== undefined ? [] : checkControls();

function check() {
  const { answers, keyboard } = one;
  const found: Array<string> = [];
  const root = document.documentElement;
  if (root.dataset["colorScheme"] !== one.scheme) {
    found.push("Wrong colour scheme");
  }
  if (one.scale > 1 && !(Number.parseFloat(root.style.getPropertyValue("--text-body")) > 16)) {
    found.push("Text size didn't change");
  }
  if (keyboard && keyboardTop() >= innerHeight) {
    found.push("Keyboard never opened");
  }
  const cutOff = keyboard ? (cutOffBox() ?? scrolledAway()) : null;
  if (cutOff !== null) {
    found.push(`Cut off: ${cutOff}`);
  }
  checkExamples(one, found);
  if (
    !["typical", "one", "empty", "varied"].includes(answers) &&
    ![...document.querySelectorAll('[role="alert"]')].some(
      (node) => node.checkVisibility({ visibilityProperty: true }) && node.textContent.trim(),
    )
  ) {
    found.push("Missing error message");
  }
  if (document.body.innerText.trim() === "") {
    found.push("Nothing to read");
  }
  found.push(
    ...checkText(),
    ...checkRows(),
    ...checkMiddle(),
    ...checkContrast(),
    ...checkNames(),
    ...checkCorners(),
    ...controls(),
  );
  return found;
}

/** What is written in stands between the top of the page and the keyboard, all of it that a line needs. */
function checkWriting(): Array<string> {
  const field = document.activeElement;
  const left = keyboardTop();
  if (field === null || field === document.body || left >= innerHeight) {
    return ["Keyboard never opened"];
  }
  const cutOff = cutOffBox() ?? scrolledAway();
  if (cutOff !== null) {
    return [`Cut off: ${cutOff}`];
  }
  const { top, bottom } = (field.closest(".field") ?? field).getBoundingClientRect();
  return top >= 0 && bottom <= left
    ? []
    : [
        `Writes from ${Math.round(top)} to ${Math.round(bottom)}, with ${left} px above the keyboard`,
      ];
}

// agent-default (not a user rule): 2026-12-31 — two lines.
const LEAST_OF_A_QUESTION = 40;
// agent-default (not a user rule): 2027-01-01 — the part of a phone on its side that shows what a card says, or all of it. It was a third, of which pictures seen before took most.
const MOST_OF_A_PHONE = 0.5;

/** On a phone on its side the offer of notifications left a card nothing but its head and Reply. */
function checkFocus(): Array<string> {
  const words = document.querySelector(".focus-card:not([inert]) > .what");
  if (words === null || !words.checkVisibility()) {
    return [];
  }
  const card = words.closest(".focus-card")?.getBoundingClientRect();
  const { top, bottom } = words.getBoundingClientRect();
  const height = Math.min(bottom, card?.bottom ?? bottom) - Math.max(top, card?.top ?? top);
  const least =
    innerHeight < 500
      ? Math.min(innerHeight * MOST_OF_A_PHONE, words.scrollHeight)
      : LEAST_OF_A_QUESTION;
  return height >= least ? [] : [`The card shows ${Math.round(height)} px of its question`];
}

/** What holds for a screen on any device, however it got there. */
function checkOn(device: Device): Array<string> {
  if (innerWidth !== device.width || innerHeight !== device.height) {
    return [`The page is ${innerWidth}×${innerHeight}`];
  }
  return [
    ...(one.keyboard === undefined ? [] : checkWriting()),
    ...(one.keyboard === undefined ? checkFocus() : []),
    ...checkInsets(device.insets),
    ...checkText(),
    ...checkRows(),
    ...checkMiddle(),
    ...controls(),
  ];
}

Object.assign(window, {
  layout: {
    start,
    ready,
    check,
    checkOn,
    aimAt,
    checkNotWritten,
    checkWritten: async () => [...(await checkWritten()), ...checkCorners()],
    isWriting,
    countWritable: () => writable().length,
    besideWhatIsOpen,
    leaves,
  },
});
