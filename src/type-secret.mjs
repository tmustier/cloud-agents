// Runs in a sandbox, with node: types a secret into a page of its Chrome, or with `check` only says whether it could.
// Reads { site, wholeCard, ticket } as JSON on stdin, or { site, wholeCard, check: true }. Prints one line for the agent,
// never the secret.
import { setTimeout } from "node:timers/promises";
import {
  ENVIRONMENT,
  REFUSAL,
  Refusal,
  ask,
  evaluate,
  framesOf,
  hostOf,
  inChrome,
  pageOf,
} from "./sandbox-chrome.mjs";

// agent-default (not a user rule): 2026-12-27 — how long a page may take to rewrite or redraw what was filled in.
const SETTLE_MS = 500;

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

// The fields that hold something else than before. A page may rewrite what Chrome filled in, and the field then no longer
// counts as autofilled, so this goes by the values.
const REMEMBER_FIELDS = `(() => {
  const fieldsIn = (root) => [
    ...root.querySelectorAll("input, textarea"),
    ...[...root.querySelectorAll("*")].flatMap((one) => (one.shadowRoot ? fieldsIn(one.shadowRoot) : [])),
  ];
  const before = new Map(fieldsIn(document).map((field) => [field, field.value]));
  globalThis.changedFields = () =>
    fieldsIn(document).filter((field) => field.value !== (before.get(field) ?? ""));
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

// Some payment fields write their own style attribute again as they format a number or lose the cursor, or put another
// field in place of the first, which a sheet outlasts. It is made this way as a page's security policy can block a style
// element. In a frame of another site all fields are masked: it holds a payment form, and what an agent filled in itself is
// in its snapshot. Chrome keeps what a field holds in its session
// files, to restore tabs, unless the field has autocomplete off.
const KEEP_MASKED = `function (field, isAlone) {
  const root = field.getRootNode();
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(
    (isAlone ? "input, textarea, [contenteditable], " : "") +
      "[data-typed-secret] { -webkit-text-security: disc !important; }",
  );
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  field.setAttribute("data-typed-secret", "");
  field.style.setProperty("-webkit-text-security", "disc", "important");
  field.setAttribute("autocomplete", "off");
}`;

const hideFilledIn = (isAlone) => `globalThis.changedFields().filter((field) => {
  (${KEEP_MASKED})(field, ${isAlone});
  return getComputedStyle(field).webkitTextSecurity !== "disc";
}).length`;

const CLEAR_FILLED = `globalThis.changedFields().forEach((field) => {
  field.value = "";
  field.dispatchEvent(new Event("input", { bubbles: true }));
})`;

const MASK_FIELD = `function (isAlone) {
  (${KEEP_MASKED})(this, isAlone);
  return getComputedStyle(this).webkitTextSecurity === "disc";
}`;

const IS_SHOWN = "function () { return this.getClientRects().length > 0; }";
const IS_FILLED = "function () { return this.value.length > 0; }";

async function cardNumberFields(chrome, frames) {
  const fields = [];
  for (const frame of frames) {
    const objectId = await evaluate(chrome, frame, FIND_CARD_NUMBER).then(
      (found) => found.objectId,
      () => undefined,
    );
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

async function hideFilled(chrome, frames) {
  let isHidden = true;
  for (const frame of frames) {
    const shown = await evaluate(chrome, frame, hideFilledIn(frame.isAlone)).then(
      ({ value }) => value,
      () => 0,
    );
    isHidden &&= shown === 0;
  }
  if (!isHidden) {
    for (const frame of frames) {
      await evaluate(chrome, frame, CLEAR_FILLED).catch(() => undefined);
    }
    throw new Refusal(
      "This page would show the card on screen, so its fields were cleared. Ask your owner to pay in the desktop.",
    );
  }
}

async function fillCard(chrome, frames, fields, card) {
  for (const frame of frames) {
    await evaluate(chrome, frame, REMEMBER_FIELDS).catch(() => undefined);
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
        await hideFilled(chrome, frames);
        await setTimeout(SETTLE_MS);
        await hideFilled(chrome, frames);
        return frame;
      }
    } catch (error) {
      if (error.name === REFUSAL) {
        throw error;
      }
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
    const { objectId } = await evaluate(chrome, frame, FOCUSED);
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

await inChrome(async (chrome, { site, wholeCard, ticket, check, expectedFrameHost }) => {
  const page = await pageOf(chrome, site);
  const frames = await framesOf(chrome, page.sessionId);
  const on = hostOf(page.url);
  for (const frame of frames) {
    frame.isAlone = hostOf(frame.url) !== on;
  }
  if (wholeCard) {
    const fields = await cardNumberFields(chrome, frames);
    const primaryHost = hostOf(fields[0].frame.url);
    if (primaryHost === "") {
      throw new Refusal(
        "The payment form frame has no HTTPS host, so nothing was typed. Ask your owner to pay in the desktop.",
      );
    }
    if (check) {
      return `ready:${primaryHost}`;
    }
    const allowedHost = expectedFrameHost ?? on;
    const matching = fields.filter(({ frame }) => hostOf(frame.url) === allowedHost);
    if (matching.length === 0) {
      throw new Refusal(
        `The payment form frame (${primaryHost}) does not match the approved host (${allowedHost}), so nothing was typed.`,
      );
    }
    const { card } = await redeemed(ticket);
    const frame = await fillCard(chrome, frames, matching, card);
    const owner = hostOf(frame.url);
    return `Card typed into the payment form on ${on}${owner === on ? "" : `, which belongs to ${owner}`}. Its fields show as dots.`;
  }
  const field = await focusedField(chrome, frames);
  const fieldHost = hostOf(field.frame.url);
  if (fieldHost === "") {
    throw new Refusal(
      "The focused field is not inside an HTTPS page or frame, so nothing was typed.",
    );
  }
  if (check) {
    return `ready:${fieldHost}`;
  }
  const allowedHost = expectedFrameHost ?? on;
  if (fieldHost !== allowedHost) {
    throw new Refusal(
      `The focused field frame (${fieldHost}) does not match the approved host (${allowedHost}), so nothing was typed.`,
    );
  }
  if (!(await ask(chrome, field.frame, field.objectId, MASK_FIELD, field.frame.isAlone))) {
    throw new Refusal(
      "This page would show the value on screen, so nothing was typed. Ask your owner to fill it in in the desktop.",
    );
  }
  await evaluate(chrome, field.frame, REMEMBER_FIELDS);
  const { text } = await redeemed(ticket);
  await chrome.send("Input.insertText", { text }, page.sessionId);
  await setTimeout(SETTLE_MS);
  await hideFilled(chrome, [field.frame]);
  return `Typed into the field with the cursor on ${on}. It shows as dots.`;
});
