// Runs in a sandbox, with node: takes a secret that a page of its Chrome shows, puts dots in its place there and hands it
// to the platform. Reads { site, press, label, idLabel, ticket } as JSON on stdin. Prints one line for the agent, never
// the secret.
import { setTimeout } from "node:timers/promises";
import { ENVIRONMENT, Refusal, framesOf, hostOf, inChrome, pageOf } from "./sandbox-chrome.mjs";

// agent-default (not a user rule): 2026-12-30 — how long a service may take to make a key and show it.
const APPEARS_MS = 30_000;
const AGAIN_MS = 60;
// agent-default (not a user rule): 2026-12-30 — how long a page may take to draw again what it showed.
const SETTLE_MS = 500;
const WORLD = "keep-secret";

/** Runs in each frame, in a world of its own that lasts as long as the page does. */
/* oxlint-disable unicorn/consistent-function-scoping -- it goes to the page as text, with nothing from out here. */
const TOOLS = String(() => {
  if (globalThis.keeper !== undefined) {
    return;
  }
  const DOTS = "•".repeat(12);
  /** What each place held before it was hidden. */
  const hidden = new Map();
  const NOT_TYPED =
    "input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=hidden])";
  const plain = (text) => text.trim().replace(/\s*:$/, "").replaceAll(/\s+/g, " ").toLowerCase();
  // agent-default (not a user rule): 2026-12-30 — what a key looks like: long, in one piece, and no word or address.
  const isSecret = (text) =>
    /^[^\s•*…]{12,}$/.test(text) &&
    !/^(?:https?:|www\.)/.test(text) &&
    (/\d/.test(text) || (text.length >= 20 && /[a-z]/.test(text) && /[A-Z]/.test(text)));
  const isId = (text) => /^\S{6,}$/.test(text) && /\d/.test(text);

  const pieces = () => {
    const found = [];
    const add = (node, now, set) => {
      const text = now.includes(DOTS) ? (hidden.get(node) ?? now) : now;
      found.push({ node, text: text.trim(), set });
    };
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.data.trim() !== "") {
          add(node, node.data, (text) => {
            // Setting it to what it is counts as a change, which the observer below would answer for ever.
            if (node.data !== text) {
              node.data = text;
            }
          });
        }
        return;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (
          node.matches("script, style, noscript, template") ||
          node.getClientRects === undefined
        ) {
          return;
        }
        if (node.matches(`${NOT_TYPED}, textarea`)) {
          const name = node.getAttribute("aria-label");
          if (name) {
            found.push({ isName: true, text: name });
          }
          add(node, node.value, (text) => {
            node.value = text;
          });
          return;
        }
        if (node.shadowRoot) {
          walk(node.shadowRoot);
        }
      }
      node.childNodes.forEach(walk);
    };
    walk(document.documentElement);
    return found;
  };

  const hide = (piece, text) => {
    hidden.set(piece.node, piece.text);
    piece.set(text);
  };

  /** The value that follows `label` closest, which some pages put in the same piece of text. */
  const beside = (all, label, isValue) => {
    let best;
    all.forEach((piece, at) => {
      if (!plain(piece.text).startsWith(plain(label))) {
        return;
      }
      const rest = piece.text.slice(
        piece.text.toLowerCase().indexOf(plain(label)) + label.trim().length,
      );
      const inside = rest.replace(/^\s*:?\s*/, "");
      if (isValue(inside)) {
        best = { value: inside, away: 0 };
        return;
      }
      if (inside !== "") {
        return;
      }
      const away = all.slice(at + 1).findIndex(({ isName, text }) => !isName && isValue(text));
      if (away !== -1 && (best === undefined || away < best.away)) {
        best = { value: all[at + 1 + away].text, away };
      }
    });
    return best?.value;
  };

  globalThis.keeper = {
    texts: () => pieces().map(({ text }) => text),
    /** Hides every value that could be the secret, but for those there `before`, and finds what was asked for. */
    look: ({ label, idLabel, before }) => {
      const all = pieces();
      const isNew = (text) => isSecret(text) && !before.some((one) => one.includes(text));
      for (const piece of all) {
        const without = piece.text.replaceAll(/\S+/g, (word) => (isNew(word) ? DOTS : word));
        if (!piece.isName && without !== piece.text) {
          hide(piece, without);
        }
      }
      return {
        secret: beside(all, label, isNew),
        id: idLabel === undefined ? undefined : beside(all, idLabel, isId),
      };
    },
    /** Leaves dots wherever the page shows `secret` from now on, and puts back what else was hidden. */
    settle: (secret) => {
      const cover = () => {
        for (const piece of pieces()) {
          if (!piece.isName && piece.text.includes(secret)) {
            hide(piece, piece.text.replaceAll(secret, DOTS));
          } else if (hidden.has(piece.node)) {
            piece.set(hidden.get(piece.node));
            hidden.delete(piece.node);
          }
        }
        for (const element of document.querySelectorAll("*")) {
          for (const { name, value } of element.attributes) {
            if (value.includes(secret)) {
              element.setAttribute(name, value.replaceAll(secret, DOTS));
            }
          }
        }
      };
      cover();
      new MutationObserver(cover).observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    },
    /** The page can't give it again. */
    forget: () => hidden.clear(),
    /** What is new on the page, with the hidden values as their length. */
    describe: (before) =>
      pieces()
        .filter(({ text }) => !before.includes(text))
        .map(({ text }) =>
          text
            .replaceAll(/\S+/g, (word) =>
              isSecret(word) ? `[hidden, ${word.length} characters]` : word,
            )
            .replaceAll(/\s+/g, " "),
        )
        .join(" | "),
    button: (name) => {
      const inAll = (root) => [
        ...root.querySelectorAll(
          "button, [role=button], a, input[type=submit], input[type=button]",
        ),
        ...[...root.querySelectorAll("*")].flatMap((one) =>
          one.shadowRoot ? inAll(one.shadowRoot) : [],
        ),
      ];
      const named = inAll(document).filter((one) =>
        [one.getAttribute("aria-label"), one.innerText, one.value].some(
          (said) => typeof said === "string" && said !== "" && plain(said) === plain(name),
        ),
      );
      const reached = named.filter((one) => {
        one.scrollIntoView({ block: "center", inline: "center" });
        const { x, y, width, height } = one.getBoundingClientRect();
        if (width === 0 || height === 0) {
          return false;
        }
        let top = document.elementFromPoint(x + width / 2, y + height / 2);
        while (top?.shadowRoot?.elementFromPoint(x + width / 2, y + height / 2)) {
          const inner = top.shadowRoot.elementFromPoint(x + width / 2, y + height / 2);
          if (inner === top) {
            break;
          }
          top = inner;
        }
        return top !== null && (one.contains(top) || top.contains(one));
      });
      return reached.length === 1 ? reached[0] : { found: reached.length, named: named.length };
    },
  };
});
/* oxlint-enable unicorn/consistent-function-scoping */

async function inWorld(chrome, frame, expression, returnByValue = true) {
  const { executionContextId: contextId } = await chrome.send(
    "Page.createIsolatedWorld",
    { frameId: frame.frameId, worldName: WORLD },
    frame.sessionId,
  );
  await chrome.send("Runtime.evaluate", { expression: `(${TOOLS})()`, contextId }, frame.sessionId);
  const { result, exceptionDetails } = await chrome.send(
    "Runtime.evaluate",
    { expression, contextId, returnByValue },
    frame.sessionId,
  );
  if (exceptionDetails !== undefined) {
    throw new Error("the page could not be read");
  }
  return returnByValue ? result.value : { result, contextId };
}

/** What `expression` gives in each frame of the page. One that goes away meanwhile is left out. */
async function inEach(chrome, page, expression) {
  const frames = await framesOf(chrome, page.sessionId).catch(() => []);
  const found = [];
  for (const frame of frames) {
    const value = await inWorld(chrome, frame, expression).catch(() => undefined);
    if (value !== undefined) {
      found.push(value);
    }
  }
  return found;
}

const call = (name, given) => `keeper.${name}(${JSON.stringify(given)})`;

/** Presses a button as a hand would, since some pages take no other press. */
async function pressIn(chrome, page, name) {
  let seen = 0;
  for (const frame of await framesOf(chrome, page.sessionId)) {
    const held = await inWorld(chrome, frame, call("button", name), false).catch(() => undefined);
    if (held?.result.subtype === "node") {
      const { quads } = await chrome.send(
        "DOM.getContentQuads",
        { objectId: held.result.objectId },
        frame.sessionId,
      );
      const [[x1, y1, , , x3, y3]] = quads;
      const at = { x: (x1 + x3) / 2, y: (y1 + y3) / 2, button: "left", clickCount: 1 };
      for (const type of ["mousePressed", "mouseReleased"]) {
        await chrome.send("Input.dispatchMouseEvent", { type, ...at }, frame.sessionId);
      }
      return;
    }
    if (held !== undefined) {
      const { found, named } = await inWorld(chrome, frame, call("button", name));
      seen = Math.max(seen, found, named);
    }
  }
  throw new Refusal(
    seen === 0
      ? `The page has no button "${name}". Nothing was pressed.`
      : `The page has ${seen} buttons "${name}", and which one to press isn't clear. Nothing was pressed. Close what covers it, or press it yourself with the desktop's mouse if it shows no secret.`,
  );
}

async function found(chrome, page, asked) {
  const until = Date.now() + (asked.isPressed ? APPEARS_MS : SETTLE_MS);
  while (true) {
    const each = await inEach(chrome, page, call("look", asked));
    const secret = each.find((one) => one.secret !== undefined)?.secret;
    const id = each.find((one) => one.id !== undefined)?.id;
    if (secret !== undefined && (asked.idLabel === undefined || id !== undefined)) {
      return { secret, id };
    }
    if (Date.now() > until) {
      const missing = secret === undefined ? asked.label : asked.idLabel;
      const now = (await inEach(chrome, page, call("describe", asked.before)))
        .filter((text) => text !== "")
        .join(" | ");
      throw new Refusal(
        `Nothing that looks like ${secret === undefined ? "a secret" : "an ID"} stands beside "${missing}". ${
          asked.isPressed
            ? `The button was pressed, so call again without press, with the label as the page has it. New on the page: ${now === "" ? "nothing" : now.slice(0, 1500)}`
            : `On the page: ${now.slice(0, 1500)}`
        }`,
      );
    }
    await setTimeout(AGAIN_MS);
  }
}

await inChrome(async (chrome, { site, press, label, idLabel, ticket }) => {
  const page = await pageOf(chrome, site);
  await chrome.send("Page.bringToFront", {}, page.sessionId);
  const isPressed = press !== undefined;
  const before = isPressed ? (await inEach(chrome, page, "keeper.texts()")).flat() : [];
  if (isPressed) {
    await pressIn(chrome, page, press);
  }
  const { secret, id } = await found(chrome, page, { label, idLabel, before, isPressed });
  await inEach(chrome, page, call("settle", secret));
  const response = await fetch(`${ENVIRONMENT}/kept/${ticket}`, {
    method: "POST",
    body: JSON.stringify({ secret, ...(id !== undefined && { id }) }),
  });
  const said = (await response.text()).trim();
  if (!response.ok) {
    throw new Refusal(
      `${said || "It could not be kept."} The page still has it, behind dots: call again without press.`,
    );
  }
  await inEach(chrome, page, "keeper.forget()");
  return `${said} It has ${secret.length} characters, and ${hostOf(page.url)} shows dots in its place.`;
});
