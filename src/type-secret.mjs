// Runs in a sandbox, with node: types a secret into a page of its Chrome, or with `check` only says whether it could.
// Reads { site, wholeCard, ticket } as JSON on stdin, or { site, wholeCard, check: true }. Prints one line for the agent,
// never the secret.
import process from "node:process";

const CHROME = "http://127.0.0.1:9222";
const ENVIRONMENT = "https://environment.cloud-agents.internal";
const WORLD = "typed-secret";

const CARD_NUMBER = [
  'input[autocomplete~="cc-number"]',
  'input[name="cardnumber" i]',
  'input[name="card-number" i]',
  'input[name="card_number" i]',
  'input[data-fieldtype="encryptedCardNumber"]',
].join(", ");

const FIND_CARD_NUMBER = `(() => {
  const find = (root) => {
    const hit = root.querySelector(${JSON.stringify(CARD_NUMBER)});
    if (hit) return hit;
    for (const element of root.querySelectorAll("*")) {
      const inner = element.shadowRoot && find(element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  return find(document);
})()`;

const MASK_AUTOFILLED = `(() => {
  const style = document.createElement("style");
  style.textContent = "input:autofill, input:-webkit-autofill { -webkit-text-security: disc !important; }";
  document.documentElement.append(style);
})()`;

const FOCUSED = `(() => {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement) {
    element = element.shadowRoot.activeElement;
  }
  return element;
})()`;

const KIND_OF_FOCUSED = `function () {
  if (this.tagName === "IFRAME" || this.tagName === "FRAME") return "frame";
  return this.matches("input, textarea") || this.isContentEditable ? "field" : "other";
}`;

// Chrome keeps what a field holds in its session files, to restore tabs, unless the field has autocomplete off.
const FORGET_AUTOFILLED = `(() => {
  for (const field of document.querySelectorAll(":autofill, :-webkit-autofill")) {
    field.setAttribute("autocomplete", "off");
  }
})()`;

const MASK_FIELD = `function () {
  this.style.setProperty("-webkit-text-security", "disc", "important");
  this.setAttribute("autocomplete", "off");
}`;

const IS_SHOWN = "function () { return this.getClientRects().length > 0; }";
const IS_FILLED = "function () { return this.value.length > 0; }";

const REFUSAL = "Refusal";

class Refusal extends Error {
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

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

async function pageOf(chrome, site) {
  const { targetInfos } = await chrome.send("Target.getTargets");
  const pages = targetInfos.filter(({ type }) => type === "page");
  const there = pages.filter(({ url }) => {
    const host = hostOf(url);
    return host === site || host.endsWith(`.${site}`);
  });
  if (there.length === 0) {
    const open = [...new Set(pages.map(({ url }) => hostOf(url)).filter((host) => host !== ""))];
    throw new Refusal(
      `No page of ${site} is open in Chrome${open.length === 0 ? "." : `; it has ${open.join(", ")}.`} Give the site of the page that holds the form, as its address bar shows it.`,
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
async function framesOf(chrome, sessionId) {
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

async function evaluate(chrome, frame, expression) {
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
  return result.objectId;
}

async function ask(chrome, frame, objectId, functionDeclaration) {
  const { result } = await chrome.send(
    "Runtime.callFunctionOn",
    { objectId, functionDeclaration, returnByValue: true },
    frame.sessionId,
  );
  return result.value;
}

async function cardNumberFields(chrome, frames) {
  const fields = [];
  for (const frame of frames) {
    const objectId = await evaluate(chrome, frame, FIND_CARD_NUMBER).catch(() => undefined);
    if (objectId !== undefined) {
      fields.push({ frame, objectId, isShown: await ask(chrome, frame, objectId, IS_SHOWN) });
    }
  }
  if (fields.length === 0) {
    throw new Refusal(
      "This page shows no card form that Chrome can fill. Bring the payment form on screen; if it is there, click one of its fields and call again with `part` for that field.",
    );
  }
  return fields.toSorted((a, b) => Number(b.isShown) - Number(a.isShown));
}

async function fillCard(chrome, frames, fields, card) {
  for (const frame of frames) {
    await evaluate(chrome, frame, MASK_AUTOFILLED).catch(() => undefined);
  }
  for (const { frame, objectId } of fields) {
    try {
      const { node } = await chrome.send("DOM.describeNode", { objectId }, frame.sessionId);
      await chrome.send(
        "Autofill.trigger",
        {
          fieldId: node.backendNodeId,
          frameId: frame.frameId,
          card: {
            number: card.number,
            name: card.name,
            expiryMonth: card.month,
            expiryYear: card.year,
            cvc: card.code,
          },
        },
        frame.sessionId,
      );
      if (await ask(chrome, frame, objectId, IS_FILLED)) {
        for (const filled of frames) {
          await evaluate(chrome, filled, FORGET_AUTOFILLED).catch(() => undefined);
        }
        return frame;
      }
    } catch {
      // Payment forms keep copies of the field that can't be filled; the next one may be the real one.
    }
  }
  throw new Refusal(
    "Chrome could not fill this card form. Click each of its fields in turn and call again with `part` for that field.",
  );
}

/** The field with the cursor, followed down through the frames that hold it. */
async function focusedField(chrome, frames) {
  let frame = frames[0];
  while (frame !== undefined) {
    const objectId = await evaluate(chrome, frame, FOCUSED);
    const kind =
      objectId === undefined ? "none" : await ask(chrome, frame, objectId, KIND_OF_FOCUSED);
    if (kind === "field") {
      return { frame, objectId };
    }
    if (kind !== "frame") {
      break;
    }
    const { node } = await chrome.send("DOM.describeNode", { objectId }, frame.sessionId);
    frame = frames.find(({ frameId }) => frameId === node.frameId);
  }
  throw new Refusal(
    "No field has the cursor. Click the field to type into, wait for that to finish, then call again.",
  );
}

async function redeemed(ticket) {
  const response = await fetch(`${ENVIRONMENT}/typed/${ticket}`);
  if (!response.ok) {
    throw new Refusal("The approval for this was used already or is too old. Call again.");
  }
  return response.json();
}

async function stdin() {
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    text += chunk;
  }
  return text;
}

async function main() {
  const { site, wholeCard, ticket, check } = JSON.parse(await stdin());
  const chrome = await connect();
  try {
    const page = await pageOf(chrome, site);
    const frames = await framesOf(chrome, page.sessionId);
    const on = hostOf(page.url);
    if (wholeCard) {
      const fields = await cardNumberFields(chrome, frames);
      if (check) {
        return "ready";
      }
      const { card } = await redeemed(ticket);
      const frame = await fillCard(chrome, frames, fields, card);
      const owner = hostOf(frame.url);
      return `Card typed into the payment form on ${on}${owner === on ? "" : `, which belongs to ${owner}`}. Its fields show as dots.`;
    }
    const field = await focusedField(chrome, frames);
    if (check) {
      return "ready";
    }
    const { text } = await redeemed(ticket);
    await ask(chrome, field.frame, field.objectId, MASK_FIELD);
    await chrome.send("Input.insertText", { text }, page.sessionId);
    return `Typed into the field with the cursor on ${on}. It shows as dots.`;
  } finally {
    chrome.close();
  }
}

try {
  process.stdout.write(`${await main()}\n`);
} catch (error) {
  process.stderr.write(`${error.name === REFUSAL ? "" : "Chrome refused: "}${error.message}\n`);
  process.exitCode = 1;
}
