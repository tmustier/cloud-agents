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
  /** Presses where `selector` is, `below` pixels under its top left corner: also inside a frame, which `run` can't reach. */
  pressAt: (selector: string, below: number) => Promise<void>;
  resize: (size: Size) => Promise<void>;
  picture: () => Promise<Buffer>;
  close: () => Promise<void>;
};

type Size = { width: number; height: number };

/** Opens `url` in a Chrome of its own, over the DevTools protocol. */
export async function openInChrome(url: string, size: Size): Promise<ChromePage> {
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
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      url,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const ended = new Promise<void>((resolve) => {
    chrome.once("exit", () => resolve());
  });
  const browser = await new Promise<string>((resolve, reject) => {
    let said = "";
    chrome.stderr.on("data", (chunk: Buffer) => {
      said += chunk.toString("utf8");
      const address = /DevTools listening on ws:\/\/([^/]+)/.exec(said)?.[1];
      if (address !== undefined) {
        resolve(address);
      }
    });
    chrome.once("error", reject);
    chrome.once("exit", () => reject(new Error(`Chrome ended: ${said}`)));
  });
  const socket = new WebSocket(await pageSocket(browser));
  const waiting = new Map<number, (message: JsonObject) => void>();
  socket.addEventListener("message", ({ data }) => {
    const message: unknown = JSON.parse(String(data));
    if (isJsonObject(message) && typeof message["id"] === "number") {
      waiting.get(message["id"])?.(message);
      waiting.delete(message["id"]);
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("Chrome did not answer")));
  });
  let last = 0;
  const send = async (method: string, params: JsonObject = {}): Promise<JsonObject> => {
    const id = ++last;
    const answer = new Promise<JsonObject>((resolve) => {
      waiting.set(id, resolve);
    });
    socket.send(JSON.stringify({ id, method, params }));
    const { result, error } = await answer;
    if (!isJsonObject(result)) {
      throw new Error(`${method}: ${JSON.stringify(error)}`);
    }
    return result;
  };
  const resize = async (to: Size) => {
    const metrics = { ...to, deviceScaleFactor: 1, mobile: false };
    await send("Emulation.setDeviceMetricsOverride", metrics);
  };
  await resize(size);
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
  return {
    run,
    pressAt: async (selector, below) => {
      const { value } = await run(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        element.scrollIntoView({ block: "center", behavior: "instant" });
        const { x, y } = element.getBoundingClientRect();
        return { x: x + 12, y: y + ${below} };
      })()`);
      const at = isJsonObject(value) ? value : {};
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
      }
    },
    type: async (text) => {
      await send("Input.insertText", { text });
    },
    resize,
    picture: async () => {
      const { data } = await send("Page.captureScreenshot");
      return Buffer.from(String(data), "base64");
    },
    close: async () => {
      socket.close();
      chrome.kill();
      await ended;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

async function pageSocket(browser: string): Promise<string> {
  const response = await fetch(`http://${browser}/json/list`);
  const targets: unknown = await response.json();
  const page = Array.isArray(targets)
    ? targets.filter(isJsonObject).find(({ type }) => type === "page")
    : undefined;
  const address = page?.["webSocketDebuggerUrl"];
  if (typeof address !== "string") {
    throw new Error("Chrome has no page open");
  }
  return address;
}
