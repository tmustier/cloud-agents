import { keyboardTop } from "./keyboard-top.ts";
import { openInChrome } from "../chrome.ts";
import { fc } from "../property.ts";

// agent-default (not a user rule): 2026-12-30 — phone sizes, old answers to read, and bursts on either side of the keyboard opening.
const visit = fc.record({
  width: fc.integer({ min: 360, max: 440 }),
  height: fc.integer({ min: 780, max: 920 }),
  turn: fc.integer({ min: 1, max: 59 }),
  offset: fc.integer({ min: 70, max: 115 }),
  after: fc.integer({ min: 0, max: 160 }),
  words: fc.integer({ min: 1, max: 90 }),
  lines: fc.integer({ min: 1, max: 12 }),
  order: fc.shuffledSubarray(["files", "type", "reopen"] as const, { minLength: 3 }),
});

/** Runs inside Chrome, with a preview that releases each part of the answer on request. */
async function read(e: typeof visit extends fc.Arbitrary<infer T> ? T : never) {
  const find = document.querySelector.bind(document);
  const need = (selector: string) => {
    const element = find<HTMLElement>(selector);
    if (!element) {
      throw new Error(`Missing ${selector} on ${location.pathname}`);
    }
    return element;
  };
  const next = requestAnimationFrame.bind(window);
  const frame = () => new Promise(next);
  const until = async (what: string, test: () => boolean) => {
    // agent-default (not a user rule): 2026-12-30 — allow for a slow initial paint of all 600 entries.
    const end = performance.now() + 6000;
    while (!test()) {
      if (performance.now() > end) {
        throw new Error(`Still waiting for ${what} on ${location.pathname}`);
      }
      await frame();
    }
    await frame();
    await frame();
  };
  // scrollTop can be fractional; clientHeight and scrollHeight are integers.
  const pixel = 1;
  const scroll = () => need(".chat > .scroll");
  const gap = () => scroll().scrollHeight - scroll().clientHeight - scroll().scrollTop;
  const ready = () =>
    until("chat", () => !!find(".rows:not([data-cover],[data-sizing]) #m600-0")?.checkVisibility());
  let bits = 0;
  const deliver = async (text?: string) => {
    const response = await fetch("/api/agents/long/bit", {
      method: "POST",
      body: JSON.stringify({ text }),
    });
    if (!response.ok) {
      throw new Error(`Answer part ${bits}: ${response.status}`);
    }
  };
  const more = async () => {
    const token = `part-${++bits}`;
    const text = `${"Another line of the answer.\n\n".repeat(e.lines)}${token}\n\n`;
    await deliver(text);
    await until(token, () => find("#mlive-0")?.textContent.includes(token) === true);
  };
  await ready();
  await more();
  if (Math.abs(gap()) > pixel) {
    throw new Error(`First part left ${gap()}px below the screen`);
  }
  const row = `#m${10 * e.turn}-0`;
  const top = () => need(row).getBoundingClientRect().top;
  scroll().scrollTop += top() - e.offset;
  await until("scroll to end button", () => !!find(".to-end[data-visible]"));
  let checks = 0;
  const check = (when: string) => {
    if (
      Math.abs(top() - e.offset) > pixel ||
      top() >= scroll().getBoundingClientRect().bottom ||
      !find(".to-end:not([inert])")
    ) {
      throw new Error(
        `${when}: ${row} should be at ${e.offset}px, now ${top()}px with ${gap()}px to end`,
      );
    }
    checks++;
  };
  check("scrolled up");
  await more();
  check("more arrived");
  const tab = (label: string) => {
    const view = need(".agent");
    const button = [...view.querySelectorAll<HTMLButtonElement>(".tabs button")].find(
      (b) => b.textContent === label && b.checkVisibility(),
    );
    if (button === undefined) {
      throw new Error(`No ${label} tab`);
    }
    button.click();
  };
  const files = async () => {
    tab("Files");
    await until("Files", () => scroll().clientHeight === 0 && !!find(".changes .file"));
    await more();
    tab("Thread");
    await ready();
    check("back from Files");
    await more();
    check("more after Files");
  };
  const type = async () => {
    const box = need(".chat .dock [contenteditable]");
    box.focus();
    if (
      !document.execCommand("insertText", false, "word ".repeat(e.words)) ||
      !box.textContent.includes("word")
    ) {
      throw new Error("No draft");
    }
    await new Promise((resolve) => {
      setTimeout(resolve, e.after);
    });
    await more();
    await until("keyboard", () => keyboardTop() < innerHeight);
    check("typing");
    box.blur();
  };
  const reopen = async () => {
    need('.chat button[aria-label^="All threads"]').click();
    const link = '.list a[data-agent="long"]';
    await until("agent list", () => !find(".chat") && !!find(link));
    need(link).click();
    await ready();
    check("reopened chat");
    await more();
    check("more after reopening");
  };
  for (const act of e.order) {
    await { files, type, reopen }[act]();
  }
  need(".to-end").click();
  await more();
  await until("jump to the end", () => Math.abs(gap()) <= pixel);
  await more();
  if (Math.abs(gap()) > pixel) {
    throw new Error(`No longer following: ${gap()}px below the screen`);
  }
  await deliver();
  await until(
    "completed answer",
    () =>
      !find("#mlive-0") &&
      [...document.querySelectorAll(".rows > .spoken")]
        .at(-1)
        ?.textContent.includes(`part-${bits}`) === true,
  );
  if (Math.abs(gap()) > pixel) {
    throw new Error(`Missed the end by ${gap()}px`);
  }
  return `chat: ${bits} parts, ${checks} reading checks, 2 returns`;
}

export async function readChat(url: string, seed: number): Promise<string> {
  const [example] = await fc.sample(visit, { seed, numRuns: 1 });
  if (!example) {
    throw new Error("No reading case generated");
  }
  const { width, height } = example;
  const page = await openInChrome(`${url}/a/long`, { width, height }, "", false);
  try {
    const { value } = await page.run(`(${read.toString()})(${JSON.stringify(example)})`);
    if (typeof value !== "string") {
      throw new Error("No chat result");
    }
    return value;
  } catch (error) {
    throw new Error(
      `Reading chat, seed ${seed}: ${JSON.stringify(example)}\n${page.said().join("\n")}`,
      { cause: error },
    );
  } finally {
    await page.close();
  }
}
