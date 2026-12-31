import { setTimeout as wait } from "node:timers/promises";
import { openInChrome } from "../chrome.ts";
import type { ChromePage } from "../chrome.ts";
import { fc } from "../property.ts";

const ids = ["footer", "typo", "trains", "sydney-dinner", "merged"];
const row = fc.constantFrom(...ids);
// agent-default (not a user rule): 2026-12-30 — phone widths, the part still visible over the swipe buttons, short presses and gaps.
const trial = fc.record({
  width: fc.integer({ min: 360, max: 440 }),
  x: fc.integer({ min: 40, max: 90 }),
  swipe: row,
  close: row,
  gap: fc.integer({ min: 0, max: 100 }),
  hold: fc.integer({ min: 0, max: 120 }),
  target: fc.constantFrom(...ids.slice(2)),
  other: fc.constantFrom(...ids.slice(0, 2)),
});

/** A question takes a row from Working to the front of Needs you, shifting the other rows down. */
const list = (still: boolean) => `(() => {
  if (${still}) {
    const media = window.matchMedia.bind(window);
    window.matchMedia = query => media(query === '(prefers-reduced-motion: reduce)' ? 'all' : query);
  }
  const real = window.fetch;
  const now = Date.now();
  const agents = ${JSON.stringify(ids)}.map((id, index) => ({
    id, name: id, task: id, model: 'preview', status: 'running', owner: 'ada',
    pendingApprovals: 0, usageCost: 0, createdAt: now - index, updatedAt: now - index,
  }));
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    return url.pathname === '/api/list' ? Promise.resolve(Response.json({ agents, approvals: [] })) : real(input, init);
  };
  window.news = id => {
    Object.assign(agents.find(one => one.id === id), { status: 'idle', needsYou: 'question', unread: true });
    dispatchEvent(new Event('online'));
  };
})()`;

async function see(page: ChromePage, selector: string) {
  // agent-default (not a user rule): 2026-12-30 — fail a stalled preview rather than hanging the walk.
  const until = Date.now() + 5000;
  while (Date.now() < until) {
    const { value } = await page.run(`!!document.querySelector(${JSON.stringify(selector)})`);
    if (value === true) {
      return;
    }
    await wait(10);
  }
  throw new Error(`Waiting for ${selector}: ${page.said().join("; ")}`);
}

async function down(page: ChromePage, id: string, x: number) {
  const { value: y } = await page.run(`(() => {
    const link = document.querySelector('.list a[data-agent="${id}"]');
    const box = link.getBoundingClientRect();
    const y = box.top + box.height / 2;
    if (document.elementFromPoint(${x}, y)?.closest('a') !== link) throw Error('Cannot press ${id}');
    return y;
  })()`);
  if (typeof y !== "number") {
    throw new Error(`No position for ${id}`);
  }
  await page.touch("touchStart", x, y);
  return y;
}

async function opened(page: ChromePage, path: string) {
  const { value } = await page.run("location.pathname");
  if (value !== path) {
    throw new Error(`Expected ${path}, opened ${String(value)}`);
  }
}

export async function pressRow(url: string, seed: number): Promise<string> {
  const cases = ["close", "other", "itself", "both"];
  const samples = await fc.sample(trial, { seed, numRuns: cases.length });
  for (const [index, one] of samples.entries()) {
    const kind = cases[index];
    const { width, x, swipe, close, gap, hold, target, other } = one;
    const still = kind === "other" || kind === "both";
    const page = await openInChrome(url, { width, height: 780 }, list(still), false);
    try {
      await page.enableTouch();
      await see(page, `.list a[data-agent="${target}"]`);
      if (kind === "close" || kind === "both") {
        const y = await down(page, swipe, width - 50);
        await page.touch("touchMove", 40, y);
        await page.touch("touchEnd");
        await see(page, `.row[data-open] a[data-agent="${swipe}"]`);
        await down(page, close, x);
        await page.touch("touchEnd");
        await opened(page, "/");
        await see(page, ".list:not(:has(.row[data-open]))");
        await wait(gap);
      }
      const y = await down(page, target, x);
      const reporter = kind === "itself" ? target : other;
      if (kind !== "close") {
        await page.run(`window.news('${reporter}')`);
        await see(page, ".list [data-menu-button] i");
        await wait(hold);
        const { value } = await page.run(
          `document.elementFromPoint(${x}, ${y})?.closest('a')?.dataset.agent`,
        );
        if (value !== target) {
          throw new Error(`${target} moved under the finger, now over ${String(value)}`);
        }
      }
      await page.touch("touchEnd");
      await opened(page, `/a/${target}`);
      if (kind !== "close") {
        await see(page, `[data-section="needsYou"] a[data-agent="${reporter}"]`);
      }
    } catch (error) {
      throw new Error(`Row press ${kind} ${JSON.stringify(one)}: ${String(error)}`, {
        cause: error,
      });
    } finally {
      await page.close();
    }
  }
  return "4 row presses: 3 during news, 2 just after closing a swipe";
}

/** Rests a finger on the first pinned row until it is picked up, and says no more of it, as iOS at times does. */
const loseLift = `(async () => {
  const link = document.querySelector('[data-reorder] a[data-agent]');
  const box = link.getBoundingClientRect();
  link.dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, composed: true, pointerId: 99, pointerType: 'touch', isPrimary: true,
    buttons: 1, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2,
  }));
})()`;

export async function pressAfterLostLift(url: string): Promise<string> {
  const page = await openInChrome(url, { width: 402, height: 780 }, undefined, false);
  try {
    await page.enableTouch();
    // The preview opens on Focus, as something waits for an answer there.
    await see(page, ".focus-card");
    await page.run(`document.querySelector(".place-link[href='/']").click()`);
    await see(page, "[data-reorder] li + li a[data-agent]");
    const { value: ids } = await page.run(
      `[...document.querySelectorAll('[data-reorder] a[data-agent]')].map(one => one.dataset.agent)`,
    );
    const found: ReadonlyArray<unknown> = Array.isArray(ids) ? ids : [];
    const [first, second] = found;
    if (typeof first !== "string" || typeof second !== "string") {
      throw new Error("Two pinned rows are needed");
    }
    await page.run(loseLift);
    await see(page, "[data-reorder] li[data-lifted]");
    await down(page, second, 100);
    await page.touch("touchEnd");
    await opened(page, `/a/${second}`);
    await page.run("history.back()");
    await see(page, "main:not([data-inside]) [data-reorder] li:not([data-settling]) a[data-agent]");
    await page.run(loseLift);
    await see(page, "[data-reorder] li[data-lifted]");
    await page.run(
      `document.querySelector('[data-reorder] a[data-agent]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))`,
    );
    await opened(page, `/a/${first}`);
    await see(page, "[data-reorder]:not(:has([data-lifted]))");
  } finally {
    await page.close();
  }
  return "2 presses after a pinned row was picked up and its lift got lost";
}
