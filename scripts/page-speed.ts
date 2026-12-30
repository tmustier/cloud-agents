// Says how long the page keeps a phone busy, with 900 agents and a long chat: npm run speed:page -- [--slower 6] [--only typing] [--port 4173]
import { spawn } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { closeChrome, openInChrome } from "../test/chrome.ts";
import type { ChromePage } from "../test/chrome.ts";

const { values } = parseArgs({
  options: {
    // agent-default (not a user rule): 2026-12-30 — about an iPhone that saves its battery.
    slower: { type: "string", default: "6" },
    only: { type: "string" },
    /** A preview that runs already, such as of another checkout; without it one is started. */
    port: { type: "string" },
    json: { type: "boolean", default: false },
  },
});
const PORT = values.port ?? "4178";
const PHONE = { width: 402, height: 780 };
const WATCH_MS = 12_000;
const LETTER_MS = 150;
/** A pause that a finger or an eye notices: https://web.dev/articles/rail */
const LONG_MS = 100;
const BOX = `document.querySelector(".message-box [contenteditable], .dock textarea, .dock [contenteditable]")`;

const BEAT_MS = 10;
/** What a beat of the page comes later than it should is the time something else took. */
const PAUSES = `(() => {
  let last = performance.now();
  window.pauses = [];
  const beat = () => {
    const now = performance.now();
    if (now - last > ${2 * BEAT_MS}) window.pauses.push(now - last - ${BEAT_MS});
    last = now;
    setTimeout(beat, ${BEAT_MS});
  };
  beat();
  const real = window.fetch;
  window.asked = {};
  window.fetch = async (...given) => {
    const answer = await real(...given);
    const path = new URL(answer.url || "/", location.href).pathname.replace(/^\\/api/, "");
    void answer.clone().text().then((text) => {
      const [times, bytes] = window.asked[path] ?? [0, 0];
      window.asked[path] = [times + 1, bytes + text.length];
    }, () => {});
    return answer;
  };
})()`;

type Scene = {
  path: string;
  act: (page: ChromePage) => Promise<void>;
  ready?: string;
  prepare?: (page: ChromePage) => Promise<void>;
};

const write = async (page: ChromePage) => {
  for (const letter of "the quick brown fox jumps over the lazy dog and then goes back to sleep") {
    await page.type(letter);
    await sleep(LETTER_MS);
  }
};
const until = async (page: ChromePage, expression: string) => {
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(100)) {
    if ((await page.run(expression)).value === true) {
      return;
    }
  }
  throw new Error(`Never came: ${expression}\n${page.said().join("\n")}`);
};
const scroll = (selector: string) => async (page: ChromePage) => {
  await page.run(`(async () => {
    const selector = ${JSON.stringify(selector)};
    const list = [...document.querySelectorAll(selector)].find((one) =>
      one.checkVisibility({visibilityProperty: true}) && one.scrollHeight > one.clientHeight + 200);
    if (!list) throw new Error("No visible scroller: " + selector);
    let by = 60;
    let moved = false;
    for (let at = 0; at < 300; at++) {
      const before = list.scrollTop;
      if (before >= list.scrollHeight - list.clientHeight - 1) by = -60;
      if (before <= 1) by = 60;
      list.scrollTop += by;
      moved ||= before !== list.scrollTop;
      await new Promise(requestAnimationFrame);
    }
    if (!moved) throw new Error("Scroller did not move: " + selector);
  })()`);
};

// Opening / itself takes us straight to Focus when an agent needs us.
const threads = {
  path: "/focus",
  ready: `document.querySelector(".focus-card") !== null`,
  prepare: async (page: ChromePage) => {
    await page.run(`document.querySelector('.place-menu a[href="/"]').click()`);
    await until(
      page,
      `document.querySelector('main:not([data-inside]) .list a[data-agent]') !== null`,
    );
  },
};
const idle = () => sleep(WATCH_MS);
const SCENES = {
  "chat, opening long history": {
    ...threads,
    act: async (page) => {
      await page.run(
        `history.pushState(null, "", "/a/long"); dispatchEvent(new PopStateEvent("popstate"))`,
      );
      await until(
        page,
        `document.querySelector(".chat .rows .spoken") !== null && !document.querySelector(".chat .cover")`,
      );
      await page.run(
        `new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
      );
    },
  },
  "list, idle": { ...threads, act: idle },
  "focus, idle": { path: "/focus", act: idle },
  "scheduled, idle": { path: "/scheduled", act: idle },
  "archive, idle": {
    path: "/archive",
    ready: `document.querySelector(".more-archived") !== null`,
    prepare: async (page) => {
      await page.run(`document.querySelector(".more-archived").click()`);
    },
    act: idle,
  },
  "started, idle": {
    path: "/a/century/agents",
    ready: `document.querySelectorAll(".started-row").length === 337`,
    act: idle,
  },
  "new, idle": { path: "/new", ready: `document.querySelector(".chat .box") !== null`, act: idle },
  "cost, idle": { path: "/cost", act: idle },
  "models, idle": { path: "/settings/models", act: idle },
  "settings, idle": { path: "/settings", act: idle },
  "list, scrolling": { ...threads, act: scroll(".list .scroll") },
  "settings, scrolling": { path: "/settings", act: scroll(".settings-page .scroll") },
  "started, scrolling": { path: "/a/century/agents", act: scroll(".started-page .scroll") },
  "list, open chat and swipe back": {
    ...threads,
    act: async (page) => {
      await page.enableTouch();
      await page.run(`document.querySelector('.list a[data-agent="century"]').click()`);
      await until(page, `${BOX} !== null`);
      await sleep(500);
      await page.touch("touchStart", 24, 350);
      for (let x = 42; x <= 350; x += 18) {
        await page.touch("touchMove", x, 350);
      }
      await page.touch("touchEnd");
      await until(page, `location.pathname === "/"`);
      await sleep(500);
    },
  },
  "search, typing": {
    ...threads,
    act: async (page) => {
      await page.run(`document.querySelector('.list button[aria-label="Search"]').click()`);
      await until(page, `document.querySelector(".palette input") !== null`);
      await page.run(`document.querySelector(".palette input").focus()`);
      for (const letter of "rain gauges") {
        await page.type(letter);
        await sleep(LETTER_MS);
      }
      await until(page, `document.querySelector('.palette a[href^="/a/century-"]') !== null`);
      await sleep(500);
    },
  },
  "chat, idle": { path: "/a/long", ready: `${BOX} !== null`, act: () => sleep(WATCH_MS) },
  "chat, scrolling": {
    path: "/a/long",
    ready: `${BOX} !== null`,
    act: scroll(".chat .scroll, .chat > .scroll"),
  },
  "chat, typing": {
    path: "/a/long",
    ready: `${BOX} !== null`,
    act: async (page) => {
      await page.run(`${BOX}.focus()`);
      await write(page);
    },
  },
  "chat, answer streaming": {
    path: "/a/long",
    ready: `${BOX} !== null`,
    act: async (page) => {
      await page.run(
        `fetch("/api/agents/long/messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Go on" }) })`,
      );
      await sleep(WATCH_MS);
    },
  },
  "email, typing": {
    path: "/a/approval",
    ready: `document.querySelector(".letter-preview") !== null`,
    act: async (page) => {
      await page.run(`document.querySelector(".letter-preview").click()`);
      await until(page, `document.querySelector(".letter[contenteditable]") !== null`);
      await page.run(`document.querySelector(".letter[contenteditable]").focus()`);
      await write(page);
    },
  },
} satisfies { [name: string]: Scene };

type Result = {
  scene: string;
  longest: number;
  long: number;
  busyShare: number;
  scriptMs: number;
  styleMs: number;
  layoutMs: number;
  layouts: number;
  asked: string;
};

async function measure(scene: string, { path, ready, act, prepare }: Scene): Promise<Result> {
  const page = await openInChrome(`http://localhost:${PORT}${path}`, PHONE, PAUSES, false);
  try {
    await until(page, ready ?? `document.querySelectorAll("button").length > 3`);
    await prepare?.(page);
    await sleep(3000);
    await until(page, `document.body.innerText.trim().length > 0`);
    await page.slowDown(Number(values.slower));
    await sleep(1000);
    await page.run(`(window.pauses.length = 0, window.asked = {})`);
    const before = await page.work();
    const start = Date.now();
    await act(page);
    const tookMs = Date.now() - start;
    const after = await page.work();
    const spent = (name: string) => (after.get(name) ?? 0) - (before.get(name) ?? 0);
    const { value: pauses } = await page.run("window.pauses");
    const { value: asked } = await page.run("JSON.stringify(window.asked)");
    const times = Array.isArray(pauses) ? pauses.map(Number) : [];
    const ms = (name: string) => Math.round(spent(name) * 1000);
    return {
      scene,
      longest: Math.round(Math.max(0, ...times)),
      long: times.filter((one) => one > LONG_MS).length,
      busyShare: Math.round((spent("TaskDuration") * 100_000) / tookMs),
      scriptMs: ms("ScriptDuration"),
      styleMs: ms("RecalcStyleDuration"),
      layoutMs: ms("LayoutDuration"),
      layouts: spent("LayoutCount"),
      asked: String(asked),
    };
  } finally {
    await page.close();
  }
}

if (values.port === undefined) {
  const preview = spawn(process.execPath, [join(import.meta.dirname, "preview-page.mjs"), PORT], {
    env: { ...process.env, PREVIEW_MANY: "900" },
    stdio: ["ignore", "pipe", "ignore"],
  });
  process.on("exit", () => preview.kill());
  for await (const chunk of preview.stdout) {
    if (String(chunk).includes(`localhost:${PORT}`)) {
      break;
    }
  }
}
const results: Array<Result> = [];
for (const [name, scene] of Object.entries(SCENES)) {
  if (values.only === undefined || name.includes(values.only)) {
    results.push(await measure(name, scene));
  }
}
await closeChrome();
if (values.json) {
  process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
} else {
  // oxlint-disable-next-line no-console -- it draws the table that this script is for.
  console.table(
    results.map(({ scene, longest, long, busyShare, scriptMs, styleMs, layoutMs, layouts }) => ({
      scene,
      "longest pause ms": longest,
      "over 100 ms": long,
      "busy %": busyShare,
      "script ms": scriptMs,
      "style ms": styleMs,
      "layout ms": layoutMs,
      layouts,
    })),
  );
  for (const { scene, asked } of results) {
    process.stdout.write(`${scene}: ${asked}\n`);
  }
}
process.exit(0);
