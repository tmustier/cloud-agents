import type { ChromePage } from "../chrome.ts";
import { openInChrome } from "../chrome.ts";
import { fc } from "../property.ts";
import { watchDotFlights } from "./dot-flight.ts";
import { SCREENS } from "./screens.ts";

const dialogs = SCREENS.flatMap(({ name, path, open, shows, isInPage }) =>
  open === undefined || shows === undefined || isInPage ? [] : [{ name, path, open, shows }],
);
const trip = fc.record({
  // agent-default (not a user rule): 2026-12-30 — start partway down a phone's schedule, return with room for two panes.
  from: fc.integer({ min: 10, max: 90 }),
  height: fc.integer({ min: 600, max: 820 }),
  wide: fc.integer({ min: 1200, max: 1500 }),
  order: fc.shuffledSubarray(dialogs, { minLength: dialogs.length }),
});

/** Walk both ways through the entry opened by a notification. Widen the chat and try its dialogs in any order. */
export async function backToSchedule(url: string, seed: number): Promise<string> {
  const [sample] = await fc.sample(trip, { seed, numRuns: 1 });
  if (!sample) {
    throw new Error("No history walk");
  }
  const { from, height, wide, order } = sample;
  const page = await openInChrome(`${url}/scheduled`, { width: 402, height }, "", false);
  const until = waitFor(page);
  const schedule = `document.querySelector('.place .scheduled')?.parentElement`;
  const chat = `location.pathname === '/a/merged' && document.querySelector('.agent .chat')`;
  try {
    await until(pageReady(schedule));
    const { value: top } = await page.run(`(() => {
      const view = ${schedule};
      view.scrollTop = (view.scrollHeight - view.clientHeight) * ${from} / 100;
      return view.scrollTop;
    })()`);
    if (typeof top !== "number" || top <= 0) {
      throw new Error("The sample schedule did not scroll");
    }
    await page.run(
      `navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {data:{open:'/a/merged'}}))`,
    );
    for (const goBack of [
      `document.querySelector('.agent .bar button[aria-label^="All threads"]').click()`,
      "history.back()",
    ]) {
      await until(chat);
      await page.run(goBack);
      await until(pageReady(schedule));
      const { value } = await page.run(`${schedule}.scrollTop`);
      if (typeof value !== "number" || Math.abs(value - top) > 1) {
        throw new Error(`Scheduled at ${String(value)}px, expected ${top}px after ${goBack}`);
      }
      await page.run("history.forward()");
    }
    await until(chat);
    await page.resize({ width: wide, height });
    await until(`document.querySelector('.list .bar')?.checkVisibility()`);
    for (const { name, path, open, shows } of order) {
      await page.run(open);
      const selector = JSON.stringify(shows);
      const { value } = await page.run(`(() => {
        const dialog = document.querySelector(${selector});
        if (!dialog?.contains(document.activeElement)) return 'focus on ' + document.activeElement?.outerHTML.slice(0,120);
        const close = [...dialog.querySelectorAll('button')].find(one => ['Cancel','Close'].includes(one.textContent.trim()));
        if (!close) return 'no close button';
        const {x,y,width,height} = close.getBoundingClientRect();
        if (!close.contains(document.elementFromPoint(x + width/2, y + height/2))) return 'close is covered';
        close.click();
        return location.pathname;
      })()`);
      if (value !== path) {
        throw new Error(`${name}: ${String(value)}`);
      }
      await until(`!document.querySelector(${selector}) && ${chat}`);
    }
    return `Back and Forward at ${top}px, ${order.length} dialogs at ${wide}px`;
  } finally {
    await page.close();
  }
}

const pageReady = (schedule: string) =>
  `location.pathname === '/scheduled' && ${schedule}?.checkVisibility()`;

function waitFor(page: ChromePage) {
  return async (what: string) => {
    // agent-default (not a user rule): 2026-12-30 — allow for lazy modules and the slide into the new screen.
    const { value } = await page.run(`(async () => {
      const end = performance.now() + 5000;
      while (document.documentElement?.hasAttribute('data-nav') || !(${what})) {
        if (performance.now() >= end) return location.pathname + ': ' + document.title;
        await new Promise(requestAnimationFrame);
      }
      return true;
    })()`);
    if (value !== true) {
      throw new Error(`Still waiting for ${what} on ${String(value)}`);
    }
  };
}

export async function swipeWhileLoading(url: string): Promise<string> {
  const page = await openInChrome(
    `${url}/archive`,
    { width: 402, height: 812 },
    `Object.defineProperty(navigator.serviceWorker, "controller", {value: null})`,
    false,
  );
  const until = waitFor(page);
  try {
    await until(`document.querySelector('.archived-link')`);
    const release = await page.holdScripts();
    await page.run(`document.querySelector('.archived-link').click()`);
    await until(`document.querySelector('main > .chat .cover')`);
    await page.enableTouch();
    await page.touch("touchStart", 210, 30);
    await page.touch("touchMove", 260, 30);
    await until(`document.querySelector('main[data-peek="place"]')`);
    await release();
    await until(`document.querySelector('main > .agent')`);
    await page.touch("touchEnd");
    await until(`document.querySelector('main:not([data-peek]) > .agent')`);
    await page.run(
      `history.pushState(null, '', '/a/century-6'); dispatchEvent(new PopStateEvent('popstate'))`,
    );
    const desktopTab = `[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Desktop')`;
    await until(desktopTab);
    const releaseDesktop = await page.holdScripts();
    await page.run(`${desktopTab}.click()`);
    await until(`document.querySelector('section.desktop .pad')`);
    await page.touch("touchStart", 100, 480);
    await page.touch("touchMove", 160, 480);
    await until(`document.querySelector('main[data-peek]')`);
    await releaseDesktop();
    await until(`document.querySelector('section.desktop canvas')`);
    await page.touch("touchEnd");
    await until(`document.querySelector('main:not([data-peek]) > .agent')?.style.translate === ''`);
    return "Swipes let go when a loading screen or child panel is replaced under the finger";
  } finally {
    await page.close();
  }
}

/** A link in a chat adds an entry for the view it opens. Its tabs lead back to the chat, which then has two in a row. */
export async function leaveAfterViews(url: string): Promise<string> {
  const back = `document.querySelector('.agent .bar button[aria-label^="All threads"]')`;
  const isChat = `location.pathname === '/a/parish' && document.querySelector('.agent .chat #view-shown-desktop')`;
  for (const under of ["/scheduled", "/a/parish"]) {
    const place = under === "/scheduled" ? under : "/";
    for (const how of ["button", "swipe"]) {
      const page = await openInChrome(`${url}${under}`, { width: 402, height: 812 }, "", false);
      const until = waitFor(page);
      try {
        if (under === "/scheduled") {
          await until(`document.querySelector('.place .scheduled')`);
          await page.run(
            `navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {data:{open:'/a/parish'}}))`,
          );
        }
        await until(isChat);
        await page.run(`document.querySelector('[aria-label="Open the desktop"]').click()`);
        await until(`location.pathname === '/a/parish/desktop' && ${back}`);
        await page.run(
          `[...document.querySelectorAll('.agent .bar button')].find(one => one.textContent.trim() === 'Thread').click()`,
        );
        await until(isChat);
        if (how === "button") {
          await page.run(`${back}.click()`);
        } else {
          await page.enableTouch();
          await page.touch("touchStart", 20, 400);
          for (const x of [80, 180, 300]) {
            await page.touch("touchMove", x, 400);
          }
          await page.touch("touchEnd");
        }
        await until(`location.pathname === '${place}' && !document.querySelector('main > .agent')`);
      } catch (error) {
        throw new Error(`Leaving by ${how} from a chat over ${under}`, { cause: error });
      } finally {
        await page.close();
      }
    }
  }
  return "One press or swipe leaves a chat after its views, over a place or opened by its address";
}

/** Back from a question of the new agent screen to a chat whose code is still on its way. */
export async function backWhileLoading(url: string): Promise<string> {
  const page = await openInChrome(
    `${url}/new`,
    { width: 402, height: 812 },
    `Object.defineProperty(navigator.serviceWorker, "controller", {value: null})`,
    false,
  );
  const until = waitFor(page);
  try {
    const project = `document.querySelector('.start [aria-label="Project"]')`;
    const asked = `document.querySelector('dialog[aria-label="New project"]')`;
    await until(project);
    await page.run(`{
      history.replaceState(null, '', '/a/merged');
      history.pushState({ inside: true, from: '/a/merged' }, '', '/new');
      ${project}.click();
    }`);
    await until(`document.querySelector('.picker-new')`);
    await page.run(`document.querySelector('.picker-new').click()`);
    await until(`${asked}?.matches(':modal')`);
    const release = await page.holdScripts();
    await page.run("history.back()");
    await until(`document.querySelector('main > .chat .cover')?.checkVisibility()`);
    const { value: left } = await page.run(
      `document.querySelector('dialog:modal')?.outerHTML.slice(0, 140) ?? null`,
    );
    if (left !== null) {
      throw new Error(`An open dialog holds the page while the chat loads: ${String(left)}`);
    }
    await release();
    await until(`document.querySelector('main > .agent')`);
    return "Back from New project leaves no dialog over a chat that is still loading";
  } finally {
    await page.close();
  }
}

/** The code of a place can take long to arrive; its loading screen still leads to the menu and from there elsewhere. */
export async function menuWhileLoading(url: string): Promise<string> {
  // Opening Threads also loads the code of Focus.
  const places = [
    { place: "focus", from: "/scheduled" },
    { place: "scheduled", from: "/" },
    { place: "archive", from: "/" },
  ];
  for (const { place, from } of places) {
    const page = await openInChrome(
      `${url}${from}`,
      { width: 402, height: 812 },
      `Object.defineProperty(navigator.serviceWorker, "controller", {value: null})`,
      false,
    );
    const until = waitFor(page);
    try {
      await until(`document.querySelector('main > :is(.list, .place) [data-menu-button]')`);
      const release = await page.holdScripts();
      await page.run(`{
        history.pushState({ inside: true, from: '${from}' }, '', '/${place}');
        dispatchEvent(new PopStateEvent('popstate'));
      }`);
      const loading = `document.querySelector('.place [data-loading-screen]')`;
      await until(`${loading}?.checkVisibility()`);
      await page.pressAt(".place .bar button", 12);
      await until(`document.querySelector('main[data-menu="open"]') && ${loading}`);
      await page.run(`document.querySelector('.place-menu a[href="/"]').click()`);
      await until(`location.pathname === '/' && !document.querySelector('main[data-cloud-out]')`);
      await page.run(`{
        window.lostDots = (${watchDotFlights.toString()})(window);
        history.pushState({ inside: true, from: '/' }, '', '/${place}');
        dispatchEvent(new PopStateEvent('popstate'));
      }`);
      await until(`${loading}?.checkVisibility()`);
      await page.pressAt(".place .bar button", 12);
      await until(`document.querySelector('main[data-menu="open"]')`);
      await release();
      await until(`document.querySelector('.place > section:not([data-loading-screen])')`);
      await page.run(`document.querySelector('.place-shade').click()`);
      await until(`!document.querySelector('main[data-cloud-out]')`);
      const { value: lost } = await page.run(`[...window.lostDots]`);
      if (!Array.isArray(lost) || lost.length > 0) {
        throw new Error(JSON.stringify(lost));
      }
      await pressAsItLoads(`${url}${from}`, place, from);
    } catch (error) {
      throw new Error(`The menu while /${place} loads`, { cause: error });
    } finally {
      await page.close();
    }
  }
  return `The menu opens, leads to Threads and keeps its dot while ${places.map(({ place }) => place).join(", ")} load`;
}

/** The loaded screen replaces the menu button between a finger's landing and its lift. */
async function pressAsItLoads(url: string, place: string, from: string): Promise<void> {
  const page = await openInChrome(
    url,
    { width: 402, height: 812 },
    `Object.defineProperty(navigator.serviceWorker, "controller", {value: null})`,
    false,
  );
  const until = waitFor(page);
  try {
    await until(`document.querySelector('main > :is(.list, .place) [data-menu-button]')`);
    const release = await page.holdScripts();
    await page.run(`{
      history.pushState({ inside: true, from: '${from}' }, '', '/${place}');
      dispatchEvent(new PopStateEvent('popstate'));
    }`);
    await until(`document.querySelector('.place [data-loading-screen]')?.checkVisibility()`);
    // React shows a loading screen for at least 300 ms, and a finger that waits for the rest of them holds instead of tapping.
    await page.run(`new Promise((rested) => { setTimeout(rested, 400); })`);
    // Without the click that Chrome makes of a tap on the new button, as the explorer's finger has none there either.
    await page.run(`{
      const held = document.querySelector('.place [data-menu-button]');
      const { left, top, width, height } = held.getBoundingClientRect();
      const at = { clientX: left + width / 2, clientY: top + height / 2 };
      const finger = { ...at, bubbles: true, pointerId: 9, pointerType: 'touch', isPrimary: true };
      held.dispatchEvent(new PointerEvent('pointerdown', finger));
      window.liftOnceReplaced = async () => {
        while (held.isConnected) {
          await new Promise(requestAnimationFrame);
        }
        await new Promise(requestAnimationFrame);
        document.elementFromPoint(at.clientX, at.clientY).dispatchEvent(new PointerEvent('pointerup', finger));
      };
    }`);
    await release();
    await page.run(`window.liftOnceReplaced()`);
    await until(`document.querySelector('main[data-menu="open"]')`);
  } finally {
    await page.close();
  }
}
