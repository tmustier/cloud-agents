// Runs in a sandbox, with node: what the scripts that work in a page of its Chrome share. `Sandbox` hands it to them.
import process from "node:process";

const CHROME = "http://127.0.0.1:9222";
export const ENVIRONMENT = "https://environment.cloud-agents.internal";
const WORLD = "cloud-agents";

export const REFUSAL = "Refusal";

export class Refusal extends Error {
  name = REFUSAL;
}

async function connect() {
  let version;
  try {
    version = await (await fetch(`${CHROME}/json/version`)).json();
  } catch {
    throw new Refusal("Chrome is not running. Open the page with agent-browser first.");
  }
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  let last = 0;
  const waiting = new Map();
  const attached = [];
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Target.attachedToTarget") {
      attached.push({
        parent: message.sessionId,
        sessionId: message.params.sessionId,
        type: message.params.targetInfo.type,
      });
    }
    const call = waiting.get(message.id);
    if (call === undefined) {
      return;
    }
    waiting.delete(message.id);
    if (message.error) {
      call.reject(new Error(message.error.message));
    } else {
      call.resolve(message.result);
    }
  });
  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        last += 1;
        waiting.set(last, { resolve, reject });
        socket.send(JSON.stringify({ id: last, method, params, sessionId }));
      }),
    framesUnder: (sessionId) =>
      attached.filter(({ parent, type }) => parent === sessionId && type === "iframe"),
    close: () => socket.close(),
  };
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const isLoopback = (host) => LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost");

export const hostOf = (url) => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") {
      return parsed.port === "" ? parsed.hostname : parsed.host;
    }
    if (parsed.protocol === "http:" && isLoopback(parsed.hostname)) {
      return parsed.hostname;
    }
    return "";
  } catch {
    return "";
  }
};

export async function pageOf(chrome, site) {
  const { targetInfos } = await chrome.send("Target.getTargets");
  const pages = targetInfos.filter(({ type }) => type === "page");
  const there = pages.filter(({ url }) => {
    const host = hostOf(url);
    return host !== "" && host === site;
  });
  if (there.length === 0) {
    const open = [...new Set(pages.map(({ url }) => hostOf(url)).filter((host) => host !== ""))];
    throw new Refusal(
      `No HTTPS page of ${site} is open in Chrome${open.length === 0 ? "." : `; it has ${open.join(", ")}.`} Give the site of the page, as its address bar shows it.`,
    );
  }
  const sessions = [];
  for (const { targetId, url } of there) {
    const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
    const { result } = await chrome.send(
      "Runtime.evaluate",
      { expression: "document.visibilityState", returnByValue: true },
      sessionId,
    );
    sessions.push({ sessionId, url, isShown: result.value === "visible" });
  }
  return sessions.find(({ isShown }) => isShown) ?? sessions[0];
}

/** Every frame of the page, also those Chrome runs apart because they come from another site. */
export async function framesOf(chrome, sessionId) {
  await chrome.send(
    "Target.setAutoAttach",
    { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
    sessionId,
  );
  const { frameTree } = await chrome.send("Page.getFrameTree", {}, sessionId);
  const frames = [];
  const walk = (node) => {
    frames.push({ sessionId, frameId: node.frame.id, url: node.frame.url });
    (node.childFrames ?? []).forEach(walk);
  };
  walk(frameTree);
  for (const child of chrome.framesUnder(sessionId)) {
    frames.push(...(await framesOf(chrome, child.sessionId)));
  }
  return frames;
}

export async function evaluate(chrome, frame, expression) {
  if (frame.contextId === undefined) {
    const world = await chrome.send(
      "Page.createIsolatedWorld",
      { frameId: frame.frameId, worldName: WORLD },
      frame.sessionId,
    );
    frame.contextId = world.executionContextId;
  }
  const { result } = await chrome.send(
    "Runtime.evaluate",
    { expression, contextId: frame.contextId },
    frame.sessionId,
  );
  return result;
}

export async function ask(chrome, frame, objectId, functionDeclaration, argument) {
  const { result } = await chrome.send(
    "Runtime.callFunctionOn",
    {
      objectId,
      functionDeclaration,
      arguments: [{ value: argument }],
      returnByValue: true,
    },
    frame.sessionId,
  );
  return result.value;
}

async function stdin() {
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    text += chunk;
  }
  return text;
}

/** Runs `work` with the request on stdin and a connection to Chrome. Prints the one line it returns, or why it failed. */
export async function inChrome(work) {
  try {
    const request = JSON.parse(await stdin());
    const chrome = await connect();
    try {
      process.stdout.write(`${await work(chrome, request)}\n`);
    } finally {
      chrome.close();
    }
  } catch (error) {
    process.stderr.write(`${error.name === REFUSAL ? "" : "Chrome refused: "}${error.message}\n`);
    process.exitCode = 1;
  }
}
