import { setTimeout as wait } from "node:timers/promises";
import { openInChrome } from "../chrome.ts";
import type { ChromePage } from "../chrome.ts";
import { fc } from "../property.ts";
import { watchDotFlights } from "./dot-flight.ts";

const PLACES = ["/", "/focus", "/scheduled", "/archive"] as const;
const MAIN = `document.querySelector("main")`;
// agent-default (not a user rule): 2027-01-01 — phone widths, how far of the menu's width a finger goes each time, for how many frames it trembles there, and how long after a tap it catches the menu.
// Chrome takes a finger that stays within 15 px for a tap, and tells the page of no move.
const trial = fc.record({
  width: fc.integer({ min: 360, max: 440 }),
  open: fc.double({ min: 0.4, max: 1, noNaN: true }),
  back: fc.array(fc.double({ min: 0.1, max: 0.9, noNaN: true }), { minLength: 2, maxLength: 3 }),
  trembles: fc.integer({ min: 12, max: 24 }),
  closes: fc.constantFrom("tap", "drag"),
  caughtAfter: fc.integer({ min: 30, max: 150 }),
});
const FRAME_MS = 16;
// agent-default (not a user rule): 2027-01-02 — the menu opens this much slower while a finger catches it, so that it is caught in its first half on a machine that takes 50 ms for each touch, and the finger rests for longer than the 50 ms a swipe takes its speed from.
const SLOWLY = 0.1;
const RESTS_MS = 80;
const STEP_PX = 9;
const Y = 620;

async function until(page: ChromePage, what: string) {
  // agent-default (not a user rule): 2027-01-01 — fail a stalled preview rather than hanging the walk.
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if ((await page.run(what)).value === true) {
      return;
    }
    await wait(FRAME_MS);
  }
  throw new Error(`Waiting for ${what}: ${page.said().join("; ")}`);
}

/** A finger that goes there, and trembles by a pixel where it stays, as on a phone. */
async function drag(page: ChromePage, from: number, to: number, trembles: number) {
  await page.touch("touchStart", from, Y);
  const way = Math.sign(to - from);
  for (let x = from; (to - x) * way > 0; x += way * STEP_PX) {
    await page.touch("touchMove", x, Y);
    await wait(FRAME_MS);
  }
  for (let n = 0; n < trembles; n++) {
    await page.touch("touchMove", to + (n % 2), Y);
    await wait(FRAME_MS);
  }
}

const isStill = `${MAIN}.querySelectorAll(":scope > *").values().every((one) => one.getAnimations().length === 0)`;

/**
 * From three pictures by Thomas, 1 January 2027: the dot lay on the list as he opened the menu slowly, and was gone as he
 * slowly closed it.
 */
export async function dragMenu(url: string, seed: number): Promise<string> {
  const samples = await fc.sample(trial, { seed, numRuns: PLACES.length });
  for (const [index, one] of samples.entries()) {
    const place = PLACES[index] ?? "/";
    const page = await openInChrome(url, { width: one.width, height: 780 });
    try {
      await page.enableTouch();
      await until(page, `document.querySelector(".menu-dot") !== null`);
      await page.run(`document.querySelector('.place-menu a[href="${place}"]').click()`);
      await until(
        page,
        `location.pathname === "${place}" && ${MAIN}.dataset.cloudOut === undefined && document.querySelector("main > :is(.list, .place:not([data-under])) [data-menu-button]") !== null && ${isStill}`,
      );
      await page.run(`window.lostDots = (${watchDotFlights.toString()})(window)`);
      const menu = Math.min(one.width * 0.78, 320);
      await drag(page, 30, 30 + menu * one.open, 0);
      await page.touch("touchEnd");
      await until(page, `${MAIN}.dataset.menu === "open" && ${isStill}`);
      for (const back of one.back) {
        await drag(page, menu - 10, menu - 10 - menu * back, one.trembles);
        // The finger goes back to where it came from, so that the menu stays open.
        await page.touch("touchMove", menu - 10, Y);
        await page.touch("touchEnd");
        await until(page, `${MAIN}.dataset.menu === "open" && ${isStill}`);
      }
      if (one.closes === "tap") {
        await page.run(`document.querySelector(".place-shade").click()`);
      } else {
        await drag(page, menu - 10, 20, 0);
        await page.touch("touchEnd");
      }
      await until(page, `${MAIN}.dataset.cloudOut === undefined && ${isStill}`);
      // A finger that takes hold of it on its way: early, whatever the machine's speed, and lifted without a flick.
      await page.paceAnimations(SLOWLY);
      await page.run(
        `document.querySelector("main > :is(.list, .place:not([data-under])) [data-menu-button]").click()`,
      );
      await wait(one.caughtAfter);
      await drag(page, 120, 80, 3);
      await page.touch("touchMove", 130, Y);
      await wait(RESTS_MS);
      await page.touch("touchEnd");
      await page.paceAnimations(1);
      await until(page, `${MAIN}.dataset.menu === "open" && ${isStill}`);
      if (place === "/") {
        await page.paceAnimations(SLOWLY);
        await page.run(`document.querySelector(".place-shade").click()`);
        const { value: wasClosing } = await page.run(`(() => {
          const { menu, cloudOut, dotOut } = ${MAIN}.dataset;
          document.querySelector('.list .place-switch a[href="/focus"]').click();
          return menu === undefined && cloudOut !== undefined && dotOut !== undefined;
        })()`);
        if (wasClosing !== true) {
          throw new Error("Focus was pressed once the menu had closed");
        }
        await until(page, `${MAIN}.dataset.place === "focus"`);
        await page.paceAnimations(1);
        await until(page, `${MAIN}.dataset.cloudOut === undefined && ${isStill}`);
        // A finger that opens the menu while Focus still crosses over to Threads, whose dot is small until then.
        await page.paceAnimations(SLOWLY);
        await page.run(`document.querySelector('.place .place-switch a[href="/"]').click()`);
        await until(
          page,
          `(() => { const dot = document.querySelector(".list [data-menu-button] > i"); return ${MAIN}.dataset.crossing === "threads" && dot.getBoundingClientRect().width < dot.offsetWidth / 2; })()`,
        );
        await drag(page, 120, 120 + menu * 0.6, 0);
        await page.touch("touchEnd");
        await page.paceAnimations(1);
        await until(page, `${MAIN}.dataset.menu === "open" && ${isStill}`);
      }
      const { value } = await page.run(`[...window.lostDots]`);
      if (!Array.isArray(value) || value.length > 0) {
        throw new Error(JSON.stringify(value));
      }
    } catch (error) {
      throw new Error(`The menu of ${place} ${JSON.stringify(one)}: ${String(error)}`, {
        cause: error,
      });
    } finally {
      await page.close();
    }
  }
  return `The menu dragged slowly on ${PLACES.length} places, its dot in sight and off what is read`;
}
