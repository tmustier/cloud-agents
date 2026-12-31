import { createHash } from "node:crypto";
import { EDGE, fluffOf } from "./cloud-shape.ts";

export type SignInEnd = {
  worked: boolean;
  /** What is connected now, or what isn't. */
  title: string;
  detail: string;
  /** The page's own Settings, when it has an address. */
  settings?: string;
  /**
   * Whether the sign-in was to end here, as one from a phone's home screen does: a browser lies over the app there, and
   * its ✕ leads back.
   */
  isOver: boolean;
};

const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/**
 * iOS shows a page behind the bar with the ✕ only once the page has scrolled, and folds that bar away, with its ✕, when a
 * finger scrolls. It leaves it folded on the next page if that can scroll too, as after a service's long page. So this
 * one starts with nothing to scroll, which unfolds the bar. Then `SETTLE` makes it taller by `--bar`, scrolls it by as
 * much and holds it there. The ✕ was measured on iOS 27: its middle is 38px from the left and 29px above the window.
 * Where a browser keeps its bar to itself, as Android's does, the lower half of the marks still shows.
 */
const STYLE = `
:root {
  color-scheme: light dark;
  --text: light-dark(#0d0f22, #fff4ec);
  --quiet: light-dark(#545b76, #a9abb6);
  --canvas: light-dark(#f8fafe, #171930);
  --accent: light-dark(#2b2d58, #f6d9c8);
  --on-accent: light-dark(#ffffff, #2b2d58);
  --cloud: light-dark(#ffffff, #f6d9c9);
  --cloud-edge: light-dark(#b3cbea, #f6d9c9);
  --cloud-paws: light-dark(#98b8e2, #dba48c);
  --cloud-eyes: #2b2f55;
  --bar: 0px;
}
:root[data-look="failed"] { --cloud: light-dark(#e0705c, #e67e6c); --cloud-edge: var(--cloud); --cloud-paws: light-dark(#b9503d, #c25e4d); }
* { box-sizing: border-box; }
html { background: var(--canvas); -webkit-text-size-adjust: 100%; }
body {
  position: relative; margin: 0; overflow: hidden; min-height: calc(100svh + var(--bar)); padding: var(--bar) 24px 0;
  display: grid; color: var(--text); font: 17px/1.45 system-ui, sans-serif; overflow-wrap: anywhere;
}
main { display: grid; justify-items: center; align-content: center; padding: 48px 0 96px; text-align: center; }
.fluff { fill: var(--cloud); stroke: var(--cloud-edge); paint-order: stroke; }
main > svg { inline-size: clamp(120px, 25lvh, 208px); overflow: visible; }
h1 { margin: 24px 0 0; font-size: 26px; line-height: 1.2; letter-spacing: -0.01em; text-wrap: balance; }
main p { max-inline-size: 34ch; margin: 8px 0 0; color: var(--quiet); text-wrap: pretty; }
main a {
  margin-block-start: 24px; padding: 11px 20px; border-radius: 99px; background: var(--accent); color: var(--on-accent);
  font-weight: 600; text-decoration: none;
}
.face { display: none; fill: none; stroke: var(--cloud-eyes); stroke-linecap: round; }
.blink { stroke: none; }
[data-look="worked"] .worked, [data-look="failed"] .failed, [data-look="adrift"] .adrift { display: inline; }
:root:not([data-look="failed"]) .again { display: none; }
.unfolded { position: fixed; block-size: 100svh; visibility: hidden; }
.close { display: none; position: absolute; inset: 0; }
@media (hover: none) and (pointer: coarse) {
  :root[data-behind] { --bar: 116px; }
  [data-over] main { align-content: start; padding-block-start: 164px; }
  [data-over] :is(main a, .tab) { display: none; }
  [data-over] .close { display: block; }
}
.ring, .ripple {
  position: absolute; inset: calc(var(--bar) - 61px) auto auto 6px; inline-size: 64px; block-size: 64px;
  border: 4px solid var(--accent); border-radius: 50%;
}
.ripple { opacity: 0; border-width: 3px; }
.arrow { position: absolute; inset: calc(var(--bar) + 8px) auto auto 56px; inline-size: 84px; overflow: visible; }
.arrow path { fill: none; stroke: var(--accent); stroke-width: 5; stroke-linecap: round; stroke-linejoin: round; }
.close p {
  position: absolute; inset: calc(var(--bar) + 72px) 24px auto 148px; margin: 0;
  font-size: 22px; font-weight: 700; line-height: 1.2; text-wrap: balance;
}
.cross { inline-size: 1.25em; margin-inline: 1px; vertical-align: -0.28em; }
.cross > * { fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; }
@media (prefers-reduced-motion: no-preference) {
  main > svg { animation: hop 620ms 200ms cubic-bezier(0.34, 1.56, 0.64, 1); }
  [data-look="adrift"] .cloud { animation: drift 7s ease-in-out infinite alternate; }
  .arm { transform-origin: 32px 46px; animation: point 1.8s ease-in-out infinite; }
  .blink { transform-box: fill-box; transform-origin: center; animation: blink 4.6s 1.5s infinite; }
  .ripple { animation: ripple 1.8s ease-out infinite; }
  .arrow { animation: nudge 1.8s ease-in-out infinite; }
}
@keyframes hop { 40% { translate: 0 -18px; } }
@keyframes drift { from { translate: -14px 3px; rotate: -2deg; } to { translate: 14px -5px; rotate: 2deg; } }
@keyframes point { 50% { rotate: 9deg; } }
@keyframes blink { 0%, 94%, 100% { scale: 1; } 97% { scale: 1 0.1; } }
@keyframes ripple { from { opacity: 0.7; scale: 1; } 80%, to { opacity: 0; scale: 1.8; } }
@keyframes nudge { 50% { translate: -4px -5px; } }
`;

// agent-default (not a user rule): 2026-12-30 — how long iOS may take to unfold its bar.
const UNFOLDS_MS = 400;

/** A sign-in's address works once, so a reload of its page asks for one that is used: the tab then says again how it ended. */
const REMEMBER = `
{
  const root = document.documentElement;
  const title = document.querySelector("h1");
  const detail = document.querySelector("main p");
  const key = "sign-in" + location.search;
  if (root.dataset.look !== "adrift") {
    const end = { look: root.dataset.look, title: title.textContent, detail: detail.textContent };
    sessionStorage.setItem(key, JSON.stringify(end));
  } else if (sessionStorage.getItem(key) !== null) {
    const end = JSON.parse(sessionStorage.getItem(key));
    root.dataset.look = end.look;
    document.title = title.textContent = end.title;
    detail.textContent = end.look === "worked" ? "Reloading the page didn’t change anything." : end.detail;
  }
}
`;

const SETTLE = `
history.scrollRestoration = "manual";
const root = document.documentElement;
const unfolded = document.querySelector(".unfolded");
const last = document.querySelector("main p");
const fits = () => last.getBoundingClientRect().bottom <= innerHeight;
const settle = () => {
  root.toggleAttribute("data-behind", innerHeight <= unfolded.offsetHeight && fits());
  scrollTo(0, parseFloat(getComputedStyle(root).getPropertyValue("--bar")));
};
setTimeout(() => {
  settle();
  addEventListener("resize", settle);
}, ${UNFOLDS_MS});
addEventListener("touchmove", (event) => {
  if ("behind" in root.dataset && event.touches.length === 1) event.preventDefault();
}, { passive: false });
`;

const FACES = `<g class="face worked"><g class="blink" fill="var(--cloud-eyes)"><ellipse cx="37" cy="46" rx="5.6" ry="6.8"/><ellipse cx="57" cy="46" rx="5.6" ry="6.8"/><g fill="var(--cloud)"><circle cx="35.4" cy="43.2" r="2"/><circle cx="55.4" cy="43.2" r="2"/></g></g><path d="M43 57q4 4.5 8 0" stroke-width="2.8"/></g><path class="face failed" d="M34 43l10 11M44 43l-10 11M56 43l10 11M66 43l-10 11" stroke-width="4.8"/><path class="face adrift" d="M34.5 47q5.5 7 11 0M54.5 47q5.5 7 11 0" stroke-width="4.8"/>`;

const cloud = (points: boolean): string =>
  `<svg class="cloud" viewBox="15 19 71 60" aria-hidden="true">${
    points
      ? '<path class="arm" d="M32 46L20 29" fill="none" stroke="var(--cloud-paws)" stroke-width="12" stroke-linecap="round"/>'
      : ""
  }<path class="fluff" d="${fluffOf(EDGE)}" stroke-width="${EDGE}"/>${FACES}</svg>`;

const CROSS =
  '<svg class="cross" viewBox="0 0 28 28" role="img" aria-label="✕"><circle cx="14" cy="14" r="12.5"/><path d="M9.5 9.5l9 9M18.5 9.5l-9 9"/></svg>';

const CLOSE = `<i class="unfolded"></i><div class="close"><i class="ripple" aria-hidden="true"></i><i class="ring" aria-hidden="true"></i><svg class="arrow" viewBox="0 0 84 84" aria-hidden="true"><path d="M82 78C46 76 22 52 10 10M4 30L10 8L29 19"/></svg><p>Tap ${CROSS} to go back<span class="again"> and try again</span></p></div>`;

type Page = Omit<SignInEnd, "worked"> & { look: "worked" | "failed" | "adrift" };

function drawPage({ look, title, detail, settings, isOver }: Page): string {
  const back =
    settings === undefined
      ? '<p class="tab">You can close this tab.</p>'
      : `<a href="${escapeHtml(settings)}">Back to Settings</a>`;
  return `<!doctype html><html lang="en" data-look="${look}"${isOver ? " data-over" : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>${isOver ? CLOSE : ""}<main>${cloud(isOver)}<h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p>${back}</main><script>${REMEMBER}</script>${isOver ? `<script>${SETTLE}</script>` : ""}</body></html>`;
}

/** What a connection's sign-in ends on when it goes back to no page of ours. Whoever reads it may not be signed in to us there. */
export const signInPage = ({ worked, ...end }: SignInEnd): string =>
  drawPage({ ...end, look: worked ? "worked" : "failed" });

/** What a sign-in's address shows once it is used or too old, unless this tab knows how it ended. */
export const overduePage = (where: Pick<SignInEnd, "settings" | "isOver">): string =>
  drawPage({
    ...where,
    look: "adrift",
    title: "This sign-in link no longer works",
    detail:
      "Each link works once, for 30 minutes. If you were already connected, you still are. If not, sign in again from the app.",
  });

const answer = (page: string, status: number): Response =>
  new Response(page, { status, headers: { "content-type": "text/html; charset=utf-8" } });

export const signInAnswer = (end: SignInEnd): Response =>
  answer(signInPage(end), end.worked ? 200 : 400);

/** An iPhone's or iPad's Home Screen app lays its browser over itself; `STYLE` leaves out Macs, as whom iPads come. */
export const overdueAnswer = (request: Request, settings: string | undefined): Response =>
  answer(
    overduePage({
      settings,
      isOver: /iPhone|iPad|Macintosh/.test(request.headers.get("user-agent") ?? ""),
    }),
    400,
  );

export const settingsPage = (domain: string): string | undefined =>
  domain === "" ? undefined : `https://${domain}/settings`;

const PAIR_STYLE = `
:root {
  color-scheme: light dark;
  --text: light-dark(#0d0f22, #fff4ec);
  --quiet: light-dark(#545b76, #a9abb6);
  --canvas: light-dark(#f8fafe, #171930);
  --surface: light-dark(#ffffff, #20233d);
  --line: light-dark(rgba(13, 15, 34, 0.12), rgba(255, 244, 236, 0.14));
  --accent: light-dark(#2b2d58, #f6d9c8);
  --on-accent: light-dark(#ffffff, #2b2d58);
  --error: light-dark(#b9382c, #ff8f82);
  --cloud: light-dark(#ffffff, #f6d9c9);
  --cloud-edge: light-dark(#b3cbea, #f6d9c9);
  --cloud-eyes: #2b2f55;
}
* { box-sizing: border-box; }
html { background: var(--canvas); -webkit-text-size-adjust: 100%; }
body {
  margin: 0; min-height: 100svh; padding: 24px;
  display: grid; place-items: center;
  color: var(--text); font: 16px/1.45 system-ui, -apple-system, sans-serif;
}
main {
  width: 100%; max-width: 380px;
  display: grid; justify-items: center; text-align: center; gap: 16px;
}
.fluff { fill: var(--cloud); stroke: var(--cloud-edge); paint-order: stroke; }
.face { fill: none; stroke: var(--cloud-eyes); stroke-linecap: round; }
.blink { stroke: none; }
main > svg { width: 112px; overflow: visible; }
h1 { margin: 0; font-size: 24px; line-height: 1.2; letter-spacing: -0.01em; }
p { margin: 0; color: var(--quiet); max-width: 34ch; text-wrap: pretty; }
.card {
  width: 100%; padding: 20px; border-radius: 18px;
  background: var(--surface); border: 1px solid var(--line);
  display: grid; gap: 14px; text-align: left;
}
label { display: grid; gap: 6px; font-size: 14px; font-weight: 500; }
input {
  width: 100%; padding: 12px 14px; border-radius: 12px;
  border: 1px solid var(--line); background: var(--canvas); color: var(--text);
  font: 600 18px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
  letter-spacing: 0.12em; text-align: center; text-transform: uppercase;
}
input:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
button.primary {
  width: 100%; padding: 12px 18px; border: 0; border-radius: 99px;
  background: var(--accent); color: var(--on-accent);
  font: 600 16px/1.2 system-ui, -apple-system, sans-serif; cursor: pointer;
}
button.primary:disabled { opacity: 0.6; cursor: wait; }
button.plain {
  border: 0; background: none; color: var(--quiet); padding: 4px;
  font: 14px/1.4 system-ui, -apple-system, sans-serif; text-decoration: underline; cursor: pointer;
}
.error { color: var(--error); font-size: 14px; margin: 0; text-align: center; }
.error:empty { display: none; }
.hint { font-size: 13px; color: var(--quiet); text-align: center; }
code {
  padding: 2px 6px; border-radius: 6px; background: var(--canvas);
  border: 1px solid var(--line); font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
}
[hidden] { display: none !important; }
`;

const PAIR_SCRIPT = `
{
  const tokenBox = document.getElementById("token-box");
  const codeForm = document.getElementById("code-form");
  const codeInput = document.getElementById("code-input");
  const confirmBtn = document.getElementById("confirm-btn");
  const switchBtn = document.getElementById("switch-code");
  const err = document.getElementById("err");
  const submitBtn = document.getElementById("submit-btn");
  let pendingToken = "";
  const rawHash = location.hash.startsWith("#") ? location.hash.slice(1).trim() : "";
  if (/^[0-9a-f]{32,128}$/i.test(rawHash)) {
    pendingToken = rawHash;
    history.replaceState(null, "", location.pathname + location.search);
    tokenBox.hidden = false;
    codeForm.hidden = true;
  }
  const showError = (text) => { err.textContent = text; };
  const redeem = async (payload, btn) => {
    showError("");
    btn.disabled = true;
    try {
      const res = await fetch("/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showError(typeof data.error === "string" ? data.error : "Sign-in failed.");
        btn.disabled = false;
        return;
      }
      location.replace("/");
    } catch {
      showError("Could not reach the server. Check your connection and try again.");
      btn.disabled = false;
    }
  };
  confirmBtn.addEventListener("click", () => redeem({ token: pendingToken }, confirmBtn));
  switchBtn.addEventListener("click", () => {
    pendingToken = "";
    tokenBox.hidden = true;
    codeForm.hidden = false;
    codeInput.focus();
  });
  codeInput.addEventListener("input", () => {
    const clean = codeInput.value.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 8);
    codeInput.value = clean.length > 4 ? clean.slice(0, 4) + "-" + clean.slice(4) : clean;
  });
  codeForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = codeInput.value.trim();
    if (!value) {
      showError("Enter your 8-character pairing code.");
      return;
    }
    redeem({ backupCode: value }, submitBtn);
  });
}
`;

const PAIR_SCRIPT_HASH = `sha256-${createHash("sha256").update(PAIR_SCRIPT).digest("base64")}`;

const PAIR_CSP = [
  "default-src 'none'",
  `script-src '${PAIR_SCRIPT_HASH}'`,
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const PAIR_CLOUD = `<svg viewBox="15 19 71 60" aria-hidden="true"><path class="fluff" d="${fluffOf(EDGE)}" stroke-width="${EDGE}"/><g class="face"><g class="blink" fill="var(--cloud-eyes)"><ellipse cx="37" cy="46" rx="5.6" ry="6.8"/><ellipse cx="57" cy="46" rx="5.6" ry="6.8"/><g fill="var(--cloud)"><circle cx="35.4" cy="43.2" r="2"/><circle cx="55.4" cy="43.2" r="2"/></g></g><path d="M43 57q4 4.5 8 0" stroke-width="2.8"/></g></svg>`;

/** Self-contained sign-in & device-pairing page shown when Cloudflare Access is not configured. */
export function pairingPage(
  mode: "pair" | "sign-in",
  status = 200,
  error?: string,
  owner?: string,
): Response {
  const cleanOwner = owner?.trim() ?? "";
  const title = mode === "pair" ? "Pair this device" : "Sign in to cloud-agents";
  const target = cleanOwner === "" ? "" : ` to ${cleanOwner}`;
  const subtitle =
    mode === "pair"
      ? `Confirm once to sign this browser in${target} for 30 days.`
      : `Enter a one-time pairing code to sign this browser in${target}.`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${PAIR_STYLE}</style></head><body><main>${PAIR_CLOUD}<h1>${escapeHtml(title)}</h1><p>${escapeHtml(subtitle)}</p><div class="card"><div id="token-box" hidden><button type="button" id="confirm-btn" class="primary">Sign in to cloud-agents</button><div style="text-align:center;margin-top:10px"><button type="button" id="switch-code" class="plain">Enter an 8-character code instead</button></div></div><form id="code-form" method="post" action="/auth/session"><label><span>Pairing code</span><input id="code-input" name="backupCode" type="text" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="ABCD-EFGH" maxlength="9" required></label><button type="submit" id="submit-btn" class="primary" style="margin-top:12px">Sign in</button></form><p id="err" class="error" role="alert">${error === undefined ? "" : escapeHtml(error)}</p><p class="hint">Run <code>node cli/cloud-agents.ts pair</code> on your computer to get a code.</p></div></main><script>${PAIR_SCRIPT}</script></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": PAIR_CSP,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
