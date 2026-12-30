import { checkControls } from "./layout-controls.ts";
import { checkRows } from "./layout-rows.ts";
import { checkText } from "./layout-text.ts";
import { checkContrast } from "./layout-contrast.ts";
import type { Example } from "./layout-cases.ts";
import { answer } from "./layout-data.ts";
import { checkNames } from "./layout-names.ts";

let one: Example;
let pending = 0;
let answered = 0;

function start(example: Example) {
  one = example;
  localStorage.setItem("appearance", one.scheme);
  if (one.answers === "signed-out") {
    sessionStorage.setItem("signed-in-at", String(Date.now()));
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
const TIMEOUT = 8000;
const moves = (effect: AnimationEffect | null): effect is KeyframeEffect =>
  effect !== null && "target" in effect;
const has = (selector: string) =>
  [...document.querySelectorAll(selector)].some((node) =>
    node.checkVisibility({ visibilityProperty: true }),
  );
async function ready(expected?: string) {
  const since = performance.now();
  while (performance.now() - since < TIMEOUT) {
    const mounted = document.querySelector("#root main, #root .sign-in .notice") !== null;
    const waiting = [
      ...document.querySelectorAll(
        "#opening:not([data-off]), .rows[data-sizing], .chat > .bar[data-pending], .part-cover, .report-cover, .list-cover, .what-cover",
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
            ".focus-card, .sheet, .place, .list, .picker, dialog, [role=dialog]",
          ),
      );
    if (expected?.includes(".live-page") && !has(expected)) {
      document.querySelector(".made > .live-page")?.scrollIntoView({ block: "center" });
    }
    if (
      mounted &&
      !waiting &&
      (one.screen.path !== "/focus" || has(".focus-card, .all-clear")) &&
      (expected === undefined || has(expected)) &&
      !entering &&
      pending === 0 &&
      performance.now() - Math.max(answered, since) > QUIET
    ) {
      await document.fonts.ready;
      return;
    }
    await new Promise((done) => {
      setTimeout(done, 40);
    });
  }
  throw new Error(
    `Waiting for ${expected ?? "the app"} (${pending} unanswered): ${document.body.innerText.slice(0, 80)}`,
  );
}

const lists = new Map([
  ["/", { rows: ".list a[data-agent]", empty: /no agents/i }],
  ["/scheduled", { rows: ".day .slot-head", empty: /nothing scheduled/i }],
  ["/focus", { rows: ".focus-card", empty: /all clear/i }],
  ["/archive", { rows: ".archived-link", empty: /nothing is archived/i }],
  ["/a/works/agents", { rows: ".started-row", empty: /none at the moment/i }],
  ["/a/works/changes", { rows: ".files details.file", empty: /no files/i }],
  [
    "/settings",
    { rows: ".settings [data-part=projects] .item:not([data-add])", empty: /starting an agent/i },
  ],
]);

const count = (selector: string) =>
  [...document.querySelectorAll(selector)].filter((node) =>
    node.checkVisibility({ visibilityProperty: true }),
  ).length;

function checkExamples({ screen, answers, width }: Example, found: Array<string>) {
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
    width >= 860 &&
    document.querySelector(".ring > span")?.textContent !== "100"
  ) {
    found.push("Missing three-digit usage ring");
  }
}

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
  if (keyboard && (window.visualViewport?.height ?? innerHeight) >= innerHeight) {
    found.push("Keyboard never opened");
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
    ...checkContrast(),
    ...checkNames(),
    ...checkControls(),
  );
  return found;
}

Object.assign(window, { layout: { start, ready, check } });
