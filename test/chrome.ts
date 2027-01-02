import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "../src/parse.ts";

const PLACES = [
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

export type ChromePage = {
  /** Runs an expression in the page and gives its JSON value. */
  run: (expression: string) => Promise<{ value: unknown }>;
  type: (text: string) => Promise<void>;
  enter: () => Promise<void>;
  /** Presses where `selector` is, `below` pixels under its top left corner: also inside a frame, which `run` can't reach. */
  pressAt: (selector: string, below: number) => Promise<void>;
  enableTouch: () => Promise<void>;
  /** `at` is when the page takes it to happen, in milliseconds since 1970: now, unless given. */
  touch: (
    type: "touchStart" | "touchMove" | "touchEnd",
    x?: number,
    y?: number,
    at?: number,
  ) => Promise<void>;
  resize: (size: Size) => Promise<void>;
  /** Puts the page out of sight, as when its reader goes to another app. */
  hide: () => Promise<void>;
  /** Keeps what moves where it is, as while Chrome draws nothing. */
  holdAnimations: () => Promise<void>;
  /** Animations and transitions take 1 / rate as long from now on. */
  paceAnimations: (rate: number) => Promise<void>;
  /** Pauses new script requests until the returned function lets them through. */
  holdScripts: () => Promise<() => Promise<void>>;
  /** Has the page's scripts, styles and layout take this many times as long. */
  slowDown: (times: number) => Promise<void>;
  /** What Chrome counted of the page's work since it opened: https://chromedevtools.github.io/devtools-protocol/tot/Performance/ */
  work: () => Promise<ReadonlyMap<string, number>>;
  picture: () => Promise<Buffer>;
  /**
   * What went wrong in the page so far, where it went, and which of its requests failed or still wait: an error can leave
   * it blank, with nothing else to tell why.
   */
  said: () => ReadonlyArray<string>;
  /** Loads the page again, and goes on once the new one runs. */
  reload: () => Promise<void>;
  close: () => Promise<void>;
};

type Size = {
  width: number;
  height: number;
  /** What the page gets for `env(safe-area-inset-*)`; as it was, unless given. */
  insets?: { top: number; right: number; bottom: number; left: number };
};

type Browser = {
  send: (method: string, params?: JsonObject, sessionId?: string) => Promise<JsonObject>;
  /** Hears what Chrome tells by itself about the page of `sessionId`. */
  hear: (sessionId: string, told: (method: string, params: JsonObject) => void) => void;
  close: () => Promise<void>;
  /** Where its debugging port answers. */
  address: string;
};

let shared: Promise<Browser> | undefined;
const contexts = new Set<() => Promise<void>>();

/** Disposes every window the test opened, including those still in setup. */
export async function closeChromePages(): Promise<void> {
  await Promise.all(Array.from(contexts, (close) => close()));
}

/** Ends the Chrome that every page shared. */
export async function closeChrome(): Promise<void> {
  const browser = await shared;
  shared = undefined;
  contexts.clear();
  await browser?.close();
}

/** Where the Chrome of the suite takes commands, for a script that connects to one by itself. */
export async function chromeAddress(): Promise<string> {
  shared ??= startChrome();
  return (await shared).address;
}

/**
 * Chrome on Linux asks the kernel for its input devices, so without this `(hover: hover)` depends on the machine: a
 * Cloudflare sandbox has no pointer and a Sailbox has a mouse. 2 is Blink's HoverType for hover, 4 its PointerType for fine.
 */
const A_MOUSE =
  "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4";

async function startChrome(): Promise<Browser> {
  const path = process.env["CHROME_PATH"] ?? PLACES.find((place) => existsSync(place));
  if (path === undefined) {
    throw new Error("Chrome was not found; set CHROME_PATH");
  }
  const profile = mkdtempSync(join(tmpdir(), "cloud-agents-chrome-"));
  const chrome = spawn(
    path,
    [
      "--headless=new",
      "--no-sandbox",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--no-first-run",
      A_MOUSE,
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const ended = new Promise<void>((resolve) => {
    chrome.once("exit", () => resolve());
  });
  const address = await new Promise<string>((resolve, reject) => {
    let said = "";
    chrome.stderr.on("data", (chunk: Buffer) => {
      said += chunk.toString("utf8");
      const found = /DevTools listening on (ws:\S+)/.exec(said)?.[1];
      if (found !== undefined) {
        resolve(found);
      }
    });
    chrome.once("error", reject);
    chrome.once("exit", () => reject(new Error(`Chrome ended: ${said}`)));
  });
  const socket = new WebSocket(address);
  const waiting = new Map<number, (message: JsonObject) => void>();
  const hearing = new Map<string, (method: string, params: JsonObject) => void>();
  socket.addEventListener("message", ({ data }) => {
    const message: unknown = JSON.parse(String(data));
    if (!isJsonObject(message)) {
      return;
    }
    if (typeof message["id"] === "number") {
      waiting.get(message["id"])?.(message);
      waiting.delete(message["id"]);
    } else if (isJsonObject(message["params"])) {
      if (message["method"] === "Target.detachedFromTarget") {
        hearing.delete(String(message["params"]["sessionId"]));
      }
      hearing.get(String(message["sessionId"]))?.(String(message["method"]), message["params"]);
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("Chrome did not answer")));
  });
  let last = 0;
  return {
    send: async (method, params = {}, sessionId) => {
      const id = ++last;
      const answer = new Promise<JsonObject>((resolve) => {
        waiting.set(id, resolve);
      });
      socket.send(
        JSON.stringify({ id, method, params, ...(sessionId !== undefined && { sessionId }) }),
      );
      const { result, error } = await answer;
      if (!isJsonObject(result)) {
        throw new Error(`${method}: ${JSON.stringify(error)}`);
      }
      return result;
    },
    address: `http://${new URL(address).host}`,
    hear: (sessionId, told) => void hearing.set(sessionId, told),
    close: async () => {
      socket.close();
      chrome.kill();
      await ended;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

// agent-default (not a user rule): 2026-12-28 — what the page waits a second or more for passes this much faster, which
// leaves a test over a second to take a press back.
const HURRY = 4;
const HURRIED = `(() => {
  const faster = (ms) => (ms >= 1000 ? ms / ${HURRY} : ms);
  for (const name of ["setTimeout", "setInterval"]) {
    const real = window[name].bind(window);
    window[name] = (run, ms, ...rest) => real(run, faster(ms), ...rest);
  }
})()`;

/** What an event of Chrome tells of an error in the page or of the page going elsewhere, if it is one. */
function trouble(method: string, params: JsonObject): string | undefined {
  if (method === "Runtime.exceptionThrown" && isJsonObject(params["exceptionDetails"])) {
    const { exception, text } = params["exceptionDetails"];
    return `error: ${String((isJsonObject(exception) && exception["description"]) || text)}`;
  }
  if (method === "Runtime.consoleAPICalled" && params["type"] === "error") {
    const args = Array.isArray(params["args"]) ? params["args"].filter(isJsonObject) : [];
    return `console: ${args.map((one) => String(one["value"] ?? one["description"])).join(" ")}`;
  }
  const { frame } = params;
  return method === "Page.frameNavigated" && isJsonObject(frame) && !("parentId" in frame)
    ? `loaded ${String(frame["url"])}`
    : undefined;
}

export type PageSetup = string | { headers: Record<string, string> };

/**
 * Opens `url` in a window with cookies and storage of its own, in the one Chrome of the suite. `first` is a script to run before
 * the page's own scripts each time it loads, or headers for the page itself and its requests.
 */
export async function openInChrome(
  url: string,
  size: Size,
  first: PageSetup = "",
  isHurried = true,
): Promise<ChromePage> {
  shared ??= startChrome();
  const browser = await shared;
  const { browserContextId } = await browser.send("Target.createBrowserContext");
  const dispose = async () => {
    try {
      await browser.send("Target.disposeBrowserContext", {
        browserContextId: String(browserContextId),
      });
    } finally {
      contexts.delete(close);
    }
  };
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= dispose();
    return closing;
  };
  contexts.add(close);
  const { targetId } = await browser.send("Target.createTarget", {
    url: "about:blank",
    browserContextId: String(browserContextId),
    newWindow: true,
    width: size.width,
    height: size.height,
  });
  const attached = await browser.send("Target.attachToTarget", {
    targetId: String(targetId),
    flatten: true,
  });
  const sessionId = String(attached["sessionId"]);
  const send = (method: string, params: JsonObject = {}) => browser.send(method, params, sessionId);
  const opened = Date.now();
  const said: Array<string> = [];
  const requests = new Map<string, string>();
  browser.hear(sessionId, (method, params) => {
    const at = `${((Date.now() - opened) / 1000).toFixed(1)} s: `;
    const { request, requestId, response } = params;
    const id = String(requestId);
    if (method === "Network.requestWillBeSent" && isJsonObject(request)) {
      requests.set(id, `${at}${String(request["method"])} ${String(request["url"])}`);
    } else if (method === "Network.responseReceived" && isJsonObject(response)) {
      if (Number(response["status"]) >= 400) {
        said.push(`${at}${String(response["status"])} to ${requests.get(id)}`);
      }
    } else if (method === "Network.loadingFinished") {
      requests.delete(id);
    } else if (method === "Network.loadingFailed") {
      said.push(`${at}${String(params["errorText"])} for ${requests.get(id)}`);
      requests.delete(id);
    }
    const what = trouble(method, params);
    if (what !== undefined) {
      said.push(at + what);
    }
  });
  const resize = async ({ insets, ...to }: Size) => {
    if (insets !== undefined) {
      await send("Emulation.setSafeAreaInsetsOverride", { insets });
    }
    const metrics = { ...to, deviceScaleFactor: 1, mobile: false };
    await send("Emulation.setDeviceMetricsOverride", metrics);
  };
  // Windows of one Chrome take the focus from each other, and what is behind draws less often.
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  if (typeof first !== "string") {
    await send("Network.setExtraHTTPHeaders", { headers: first.headers });
  }
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `${isHurried ? HURRIED : ""};${typeof first === "string" ? first : ""}`,
  });
  await resize(size);
  const { errorText } = await send("Page.navigate", { url });
  // Chrome answers once the page's headers are in, while the tab may still hold the blank page for a moment.
  for (let isBlank = errorText === undefined; isBlank;) {
    const { targetInfo } = await browser.send("Target.getTargetInfo", {
      targetId: String(targetId),
    });
    isBlank = isJsonObject(targetInfo) && targetInfo["url"] === "about:blank";
  }
  const run = async (expression: string): Promise<{ value: unknown }> => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails !== undefined) {
      throw new Error(`In the page: ${JSON.stringify(exceptionDetails)}`);
    }
    return { value: isJsonObject(result) ? result["value"] : undefined };
  };
  // Chrome looks up a frame of another site under the mouse in what it last drew, and gives the mouse to the page around
  // the frame while that is older than the layout. That page then gets the moves too, and none once the frame does.
  const untilFrameTakesMouse = async (at: JsonObject) => {
    for (let moves = 0, before = -1; moves !== before;) {
      before = moves;
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
      moves = Number((await run("window.movesPastFrame")).value);
    }
    await run(`removeEventListener("mousemove", window.countMove, true)`);
  };
  return {
    run,
    reload: async () => {
      await run("window.isBefore = true");
      await send("Page.reload");
      for (let isBefore = true; isBefore;) {
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
        // The page that goes can't be asked any more, which is also an answer.
        isBefore = await run("window.isBefore === true || document.readyState === 'loading'").then(
          ({ value }) => value === true,
          () => true,
        );
      }
    },
    pressAt: async (selector, below) => {
      const { value } = await run(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        element.scrollIntoView({ block: "center", behavior: "instant" });
        const { left, top } = element.getBoundingClientRect();
        const [x, y] = [left + 12, top + ${below}];
        const frame = document.elementFromPoint(x, y);
        const isOnFrame = frame?.tagName === "IFRAME";
        if (isOnFrame) {
          window.movesPastFrame = 0;
          window.countMove = ({ target }) => { window.movesPastFrame += Number(target === frame); };
          addEventListener("mousemove", window.countMove, true);
        }
        return { x, y, isOnFrame };
      })()`);
      const { isOnFrame, ...at } = isJsonObject(value) ? value : {};
      if (isOnFrame === true) {
        await untilFrameTakesMouse(at);
      }
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
      }
    },
    type: async (text) => {
      await send("Input.insertText", { text });
    },
    enter: async () => {
      const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
      await send("Input.dispatchKeyEvent", { type: "keyDown", ...key, text: "\r" });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    },
    enableTouch: async () => {
      await send("Emulation.setTouchEmulationEnabled", { enabled: true });
    },
    touch: async (type, x, y, at) => {
      await send("Input.dispatchTouchEvent", {
        type,
        touchPoints: x === undefined || y === undefined ? [] : [{ x, y }],
        ...(at !== undefined && { timestamp: at / 1000 }),
      });
    },
    resize,
    hide: async () => {
      await send("Emulation.setFocusEmulationEnabled", { enabled: false });
      const { windowId } = await browser.send("Browser.getWindowForTarget", {
        targetId: String(targetId),
      });
      await browser.send("Browser.setWindowBounds", {
        windowId: Number(windowId),
        bounds: { windowState: "minimized" },
      });
    },
    holdAnimations: async () => {
      await send("Animation.enable");
      await send("Animation.setPlaybackRate", { playbackRate: 0 });
    },
    paceAnimations: async (rate) => {
      await send("Animation.enable");
      await send("Animation.setPlaybackRate", { playbackRate: rate });
    },
    holdScripts: async () => {
      await send("Network.setBypassServiceWorker", { bypass: true });
      await send("Fetch.enable", { patterns: [{ resourceType: "Script" }] });
      return async () => {
        await send("Fetch.disable");
        await send("Network.setBypassServiceWorker", { bypass: false });
      };
    },
    slowDown: async (times) => {
      await send("Emulation.setCPUThrottlingRate", { rate: times });
    },
    work: async () => {
      await send("Performance.enable");
      const { metrics } = await send("Performance.getMetrics");
      return new Map(
        (Array.isArray(metrics) ? metrics.filter(isJsonObject) : []).map((one) => [
          String(one["name"]),
          Number(one["value"]),
        ]),
      );
    },
    picture: async () => {
      const { data } = await send("Page.captureScreenshot");
      return Buffer.from(String(data), "base64");
    },
    said: () => [...said, ...[...requests.values()].map((one) => `still open: ${one}`)],
    close,
  };
}
