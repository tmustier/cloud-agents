import { openInChrome } from "../chrome.ts";
import type { ChromePage } from "../chrome.ts";
import { fc } from "../property.ts";

const PORTRAIT = { width: 402, height: 812 };
const SIDEWAYS = { width: 874, height: 402 };
const BOX = `document.querySelector('main .chat:not(.focus) .box [role=textbox]')`;
const stops = ["turn", "resume", "release", "offline", "history", "reload"];
const walk = fc.record({
  steps: fc.shuffledSubarray(stops, { minLength: stops.length }),
  start: fc.constantFrom("/new", "/a/patches"),
  chat: fc.constantFrom("asks", "works", "theirs-read", "merged"),
  words: fc.constantFrom("A café 🦦", "Which train?", "רכבת 11", "café No. 2"),
  // Heights that a phone actually reported in place of 416 after turning back.
  stale: fc.constantFrom(-62, 744),
});

const PHONE = `(() => {
  let away = false;
  let online = true;
  Object.defineProperties(document, {
    visibilityState: { get: () => away ? 'hidden' : 'visible' },
    hidden: { get: () => away },
  });
  Object.defineProperty(navigator, 'onLine', { get: () => online });
  window.away = hidden => {
    away = hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  window.online = on => {
    online = on;
    dispatchEvent(new Event(on ? 'online' : 'offline'));
  };
  window.room = detail => dispatchEvent(new CustomEvent('report-room', { detail }));
  window.missed = 0;
  window.saved = 0;
  const ask = window.fetch;
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input, location.href);
    const saving = pathname.startsWith('/api/drafts/') && init?.method === 'POST';
    if (!online) {
      if (saving) window.missed++;
      throw new TypeError('Failed to fetch');
    }
    if (window.newer && pathname === '/') {
      window.sawRelease = true;
      return new Response('<script src="/assets/new-build.js"></script>');
    }
    const response = await ask(input, init);
    if (saving && response.ok) window.saved++;
    return response;
  };
})()`;

async function until(page: ChromePage, condition: string): Promise<void> {
  // agent-default (not a user rule): 2026-12-30 — do not wait indefinitely for a broken page or a missing draft.
  const { value } = await page.run(`(async () => {
    const end = performance.now() + 5000;
    while (!(${condition})) {
      if (performance.now() >= end) return { path: location.pathname, words: ${BOX}?.textContent, field: ${BOX}?.getBoundingClientRect().toJSON(), room: keyboardTop(), missed, saved };
      await new Promise(requestAnimationFrame);
    }
    return true;
  })()`);
  if (value !== true) {
    throw new Error(`Waiting for ${condition}, saw ${JSON.stringify(value)}`);
  }
}

async function focus(page: ChromePage) {
  await until(
    page,
    `${BOX}?.checkVisibility() && !document.documentElement.hasAttribute('data-nav')`,
  );
  await page.run(`{
    const box = ${BOX};
    box.focus({ preventScroll: true });
    const end = document.createRange();
    end.selectNodeContents(box);
    end.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(end);
  }`);
  await until(page, `${BOX} === document.activeElement && keyboardTop() < innerHeight`);
}

/** Judge the box against the glass, not the viewport size WebKit sometimes invents. */
async function aboveKeyboard(page: ChromePage, left: number) {
  await until(
    page,
    `(() => {
    const box = ${BOX};
    if (!box || document.activeElement !== box) return false;
    const { top, height, bottom } = box.getBoundingClientRect();
    return height > 0 && top >= -1 && bottom <= ${left} + 1;
  })()`,
  );
}

/** iOS lays out for its keyboard and tells of the scroll this made before the page hears how high it now is. */
export async function writeAtTheEnd(url: string): Promise<string> {
  const page = await openInChrome(
    `${url}/a/notes`,
    SIDEWAYS,
    "window.missed = window.saved = 0",
    false,
  );
  try {
    const isAtEnd = `(({ scrollTop, clientHeight, scrollHeight }) => scrollTop > 0 && scrollHeight - clientHeight - scrollTop < 2)(document.querySelector('.agent > .chat > .scroll'))`;
    await until(page, `document.querySelector('.agent > .chat > .scroll .answer') && ${isAtEnd}`);
    // The page measures the keyboard by itself too, and can put its height back before the next frame.
    for (const isBackAtOnce of [true, false]) {
      await page.run(`{
        const scroll = document.querySelector('.agent > .chat > .scroll');
        const { style } = document.documentElement;
        style.setProperty('--page-height', '108px');
        scroll.scrollTop = 0;
        scroll.dispatchEvent(new Event('scroll'));
        if (${isBackAtOnce}) style.removeProperty('--page-height');
      }`);
      await page.run("new Promise((done) => setTimeout(done, 300))");
      await until(page, isAtEnd);
    }
    return "a chat on its side stays at its end as the keyboard comes";
  } finally {
    await page.close();
  }
}

/** An answer that came while the phone was away is read from what was asked, not from its end. */
export async function returnToAnswer(url: string): Promise<string> {
  const page = await openInChrome(
    `${url}/a/long`,
    { width: 402, height: 874 },
    "window.missed = window.saved = 0",
    false,
  );
  const deliver = (text?: string) =>
    page.run(
      `fetch("/api/agents/long/bit", { method: "POST", body: ${JSON.stringify(JSON.stringify({ text }))} }).then(({ ok }) => ok)`,
    );
  const look = (state: "hidden" | "visible") =>
    page.run(`{
      Object.defineProperty(document, "visibilityState", { value: "${state}", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }`);
  const scroll = `document.querySelector(".agent > .chat > .scroll")`;
  const isAtStart = `(() => {
    const view = ${scroll};
    const top = view.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(view).scrollPaddingTop);
    const asked = [...view.querySelectorAll(".rows > .said")].at(-1);
    const answer = [...view.querySelectorAll(".rows > .spoken")].at(-1);
    const below = asked.getBoundingClientRect().top - top;
    return asked.innerText.startsWith("Go on") && answer.innerText.includes("The last line") &&
      below >= 0 && below < 40 && answer.getBoundingClientRect().top < view.getBoundingClientRect().bottom - 200;
  })()`;
  const isAtEnd = `Math.abs(${scroll}.scrollHeight - ${scroll}.clientHeight - ${scroll}.scrollTop) < 2`;
  try {
    await until(
      page,
      `document.querySelector(".rows:not([data-cover]) #m600-0")?.checkVisibility()`,
    );
    await deliver("Looking into it.");
    await until(page, `document.querySelector("#mlive-0") !== null && ${isAtEnd}`);
    await look("hidden");
    await deliver(`${"\n\nAnother line of the answer.".repeat(60)}\n\nThe last line`);
    await deliver();
    await look("visible");
    await until(page, isAtStart);
    // Its end is a press away, and stays when a reader went there.
    await until(page, `document.querySelector(".to-end[data-visible]") !== null`);
    await page.run(`document.querySelector(".to-end[data-visible]").click()`);
    await until(page, isAtEnd);
    await look("hidden");
    await look("visible");
    await page.run("new Promise((done) => setTimeout(done, 300))");
    await until(page, isAtEnd);
    const reopen = async (afterMinutes: number) => {
      await page.run(`document.querySelector('.chat button[aria-label^="All threads"]').click()`);
      const link = `document.querySelector('.list a[data-agent="long"]')`;
      await until(page, `document.querySelector(".chat") === null && ${link} !== null`);
      await page.run(
        `{ const now = Date.now; Date.now = () => now() + ${afterMinutes} * 60_000; ${link}.click(); }`,
      );
    };
    await reopen(1);
    await until(page, isAtEnd);
    await reopen(11);
    await until(page, isAtStart);
    return "an answer that came meanwhile opens under what was asked";
  } finally {
    await page.close();
  }
}

const MORE = `document.querySelector('.agent [aria-label=More]')`;
/** The server never says that it is done, so that the button stays busy for all of the walk. */
const COMPACTS = `{
  window.missed = window.saved = 0;
  const ask = window.fetch;
  window.fetch = (input, init) =>
    new URL(input instanceof Request ? input.url : input, location.href).pathname.endsWith('/compact')
      ? new Promise(() => {})
      : ask(input, init);
}`;

/** On its side, a phone hides the bar above its keyboard, and with it the cloud of a button that waits. */
export async function turnWhileCompacting(url: string): Promise<string> {
  const page = await openInChrome(`${url}/a/merged`, PORTRAIT, COMPACTS, false);
  const loops = `${MORE}.getAnimations({ subtree: true }).filter((one) => one.playState === 'running').length`;
  const compact = `[...document.querySelectorAll('.sheet button')].find((one) => one.textContent === 'Compact')`;
  try {
    await until(page, `${MORE}?.checkVisibility()`);
    await page.run(`${MORE}.click()`);
    await until(page, `${compact}?.checkVisibility()`);
    await page.run(`${compact}.click()`);
    await until(page, `document.querySelector('.sheet') === null && ${loops} > 0`);
    await focus(page);
    await page.resize(SIDEWAYS);
    await until(
      page,
      `keyboardTop() === 110 && !${MORE}.checkVisibility({ visibilityProperty: true })`,
    );
    await until(page, `${loops} === 0`);
    await page.resize(PORTRAIT);
    await until(page, `${MORE}.checkVisibility({ visibilityProperty: true }) && ${loops} > 0`);
    return "the cloud of a busy button rests while a phone on its side hides it";
  } finally {
    await page.close();
  }
}

const FOLDED = { width: 466, height: 657 };
const OPEN = { width: 951, height: 648 };

/** In every frame, as the explorer can look at any of them. */
export async function foldWhileWriting(url: string): Promise<string> {
  const page = await openInChrome(
    `${url}/a/asks`,
    PORTRAIT,
    "window.missed = window.saved = 0",
    false,
  );
  const height = `document.documentElement.style.getPropertyValue("--page-height")`;
  try {
    await until(page, `${BOX}?.checkVisibility()`);
    for (const misreport of ["bar", "screen", "other side", "nonsense"]) {
      await page.resize(SIDEWAYS);
      await until(page, `innerWidth === 874 && sessionStorage.getItem("keyboard/turned") !== null`);
      await page.resize(PORTRAIT);
      await focus(page);
      await until(page, "keyboardTop() === 416");
      await page.run(`{
        dispatchEvent(new CustomEvent("misreport", { detail: ${JSON.stringify(misreport)} }));
        window.sunk = [];
        const look = () => {
          const { bottom } = ${BOX}.getBoundingClientRect();
          if (bottom > keyboardTop()) {
            sunk.push(Math.round(bottom) + " of " + keyboardTop() + ", a page of " + innerHeight);
          }
          window.looking = requestAnimationFrame(look);
        };
        look();
      }`);
      await page.resize(FOLDED);
      await until(page, "innerHeight === 657");
      await page.run("new Promise((done) => setTimeout(done, 300))");
      const { value } = await page.run(
        `cancelAnimationFrame(looking); dispatchEvent(new CustomEvent("misreport")); sunk`,
      );
      if (!Array.isArray(value) || value.length > 0) {
        throw new Error(`The box under the keyboard, iOS says ${misreport}: ${String(value)}`);
      }
    }

    await page.resize(OPEN);
    await page.run(`dispatchEvent(new Event("lose-focus"))`);
    await until(page, `keyboardTop() === innerHeight && ${height} === ""`);
    await page.resize(FOLDED);
    await page.run(`dispatchEvent(new CustomEvent("report-room", { detail: -33554432 }))`);
    await until(page, `innerHeight === 657 && ${height} === ""`);
    await page.run("new Promise((done) => setTimeout(done, 300))");
    await until(page, `${height} === ""`);
    await page.run(`dispatchEvent(new Event("regain-focus"))`);
    await aboveKeyboard(page, 337);
    return "a folding iPhone keeps the box above its keyboard, and the page whole once that has gone";
  } finally {
    await page.close();
  }
}

/** A call, whose microphone is awaited and whose sound the browser blocks, has its bar above the box that is written in. */
export async function callWhileWriting(url: string): Promise<string> {
  const page = await openInChrome(
    `${url}/a/asks`,
    SIDEWAYS,
    `window.missed = window.saved = 0;
     Object.defineProperty(AudioContext.prototype, "state", { get: () => "suspended" });
     navigator.mediaDevices.getUserMedia = () => new Promise(() => {});`,
    false,
  );
  try {
    await focus(page);
    await page.run(`document.querySelector('.box [aria-label^="Start voice mode"]').click()`);
    await until(page, `document.querySelectorAll(".box .voice").length === 2`);
    await focus(page);
    const { value: left } = await page.run("keyboardTop()");
    await aboveKeyboard(page, Number(left));
    await until(
      page,
      `[...document.querySelectorAll(".box button")].filter((one) => one.checkVisibility()).every((one) => {
        const { top, bottom } = one.getBoundingClientRect();
        return top >= 0 && bottom <= ${Number(left)};
      })`,
    );
    return "a call leaves the box and its own buttons above the keyboard of an iPhone on its side";
  } finally {
    await page.close();
  }
}

/** A short walk away from an unsent message, in an order printed with every failure. */
export async function returnToDraft(url: string, seed: number): Promise<string> {
  const [one] = await fc.sample(walk, { seed, numRuns: 1 });
  if (one === undefined) {
    throw new Error("No draft walk");
  }
  const { start, chat, steps, stale } = one;
  let words = one.words;
  const page = await openInChrome(url + start, PORTRAIT, PHONE, false);
  const check = () =>
    until(
      page,
      `location.pathname === "${start}" && ${BOX}?.textContent === ${JSON.stringify(words)}`,
    );
  const done: Array<string> = [];
  try {
    await focus(page);
    await page.type(words);
    await check();
    await aboveKeyboard(page, 416);
    await until(page, `localStorage.getItem('keyboard/402x812') === '396'`);
    for (const step of steps) {
      done.push(step);
      await focus(page);
      if (step === "turn") {
        await page.resize(SIDEWAYS);
        await until(page, "keyboardTop() === 110");
        await aboveKeyboard(page, 110);
        await page.resize(PORTRAIT);
        await until(page, "keyboardTop() === 416");
        await page.run(`room(${stale})`);
        await aboveKeyboard(page, 416);
        await page.run("room(null)");
      } else if (step === "resume") {
        await page.run("away(true); room(innerHeight); away(false)");
        await aboveKeyboard(page, 416);
        await page.run("room(null)");
      } else if (step === "release") {
        await page.run("away(true); window.newer = true; away(false)");
        await until(page, "window.sawRelease === true");
        await page.run("window.newer = false");
        await aboveKeyboard(page, 416);
      } else if (step === "offline") {
        await page.run("online(false)");
        await page.type(" offline");
        words += " offline";
        await until(page, "missed > 0");
        await page.run("window.saved = 0; online(true)");
        await until(page, "saved > 0");
      } else if (step === "history") {
        await page.run(
          `navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {data:{open:'/a/${chat}'}}))`,
        );
        for (const direction of ["back", "forward", "back"]) {
          await until(
            page,
            `!document.documentElement.hasAttribute('data-nav') && location.pathname === '${direction === "back" ? `/a/${chat}` : start}'`,
          );
          await page.run(`history.${direction}()`);
          if (direction === "back") {
            await check();
          }
        }
      } else {
        await page.reload();
      }
      await check();
    }
    return `${start}: draft and keyboard through ${steps.join(", ")} (reported ${stale} px)`;
  } catch (error) {
    throw new Error(`${start} after ${done.join(", ")}: ${String(error)}`, { cause: error });
  } finally {
    await page.close();
  }
}
