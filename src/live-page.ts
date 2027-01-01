/**
 * How a web page an agent sent runs inside the conversation. The `sandbox` in its policy gives it an origin of its own,
 * so it has neither the sign-in nor anything of the page around it, and it reaches no network. All it can do outside its
 * frame is say how tall it is and where in it something is written, and offer an answer, which its reader sends or not
 * (`web/live-page.tsx`).
 */

export const CHANNEL = "cloud-agents/live-page";

const POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
  "sandbox allow-scripts",
].join("; ");

/** The conversation's own look, for a page to build on: `src/agent.ts` names these to agents. */
const STYLE = `
:where(:root) { color-scheme: light dark; }
:where(:root[data-color-scheme="light"]) { color-scheme: light; }
:where(:root[data-color-scheme="dark"]) { color-scheme: dark; }
:root {
  --text: light-dark(#15162a, #fff4ec);
  --quiet: light-dark(#5a5b70, #a9abb6);
  --canvas: light-dark(#ffffff, #171930);
  --surface: light-dark(#ffffff, #1f2139);
  --fill: light-dark(#f3f3f5, #292c45);
  --line: light-dark(#e7e7eb, #40435e);
  --accent: light-dark(#2b2d58, #f6d9c8);
  --on-accent: light-dark(#ffffff, #2b2d58);
  --accent-text: light-dark(oklch(44% 0.085 231.5), oklch(78% 0.085 231.5));
  --warning: light-dark(oklch(48.2% 0.097 82.4), oklch(80% 0.14 82.4));
  --positive: light-dark(oklch(45% 0.13 155), oklch(76% 0.13 155));
  --negative: light-dark(oklch(50% 0.19 25), oklch(72% 0.16 25));
}
*, ::before, ::after { box-sizing: border-box; }
html { background: var(--canvas); -webkit-text-size-adjust: 100%; }
body { margin: 0; color: var(--text); font: 16px/1.45 system-ui, sans-serif; overflow-wrap: anywhere; }
button { font: inherit; color: inherit; touch-action: manipulation; }
img { max-width: 100%; }
`;

const SCRIPT = `(() => {
  const channel = ${JSON.stringify(CHANNEL)};
  const post = (message) => parent.postMessage({ channel, ...message }, "*");
  const draw = (scheme) => { document.documentElement.dataset.colorScheme = scheme; };
  // The frame's name says what colours the page around it has when this one loads.
  if (window.name === "light" || window.name === "dark") draw(window.name);
  const heard = { restore: [], sent: [], show: [] };
  let restored;
  let shown;
  let interacted = false;
  const markInteracted = (event) => { if (event.isTrusted) interacted = true; };
  for (const kind of ["pointerdown", "keydown", "click", "change", "input"]) {
    addEventListener(kind, markInteracted, { capture: true, passive: true });
  }
  addEventListener("message", ({ source, data }) => {
    if (source !== parent || data?.channel !== channel) return;
    if (data.kind === "restore") {
      restored = { state: data.state };
      for (const hear of heard.restore) hear(data.state);
    }
    if (data.kind === "scheme") draw(data.scheme);
    if (data.kind === "show") {
      shown = data.option;
      for (const hear of heard.show) hear(shown);
    }
    if (data.kind === "sent") for (const hear of heard.sent) hear();
  });
  const pi = {
    answer: (text, state) => {
      const value = String(text ?? "");
      if (value.trim() !== "" && !interacted && !navigator.userActivation?.hasBeenActive) return;
      post({ kind: "answer", text: value, state });
    },
    onRestore: (hear) => { heard.restore.push(hear); if (restored) hear(restored.state); },
    onSent: (hear) => { heard.sent.push(hear); },
    onShow: (hear) => { heard.show.push(hear); if (shown !== undefined) hear(shown); },
  };
  Object.defineProperty(globalThis, "pi", { value: Object.freeze(pi), configurable: true });
  const WRITTEN = "textarea, [contenteditable]:not([contenteditable='false']), input:not([type='button'], [type='checkbox'], [type='color'], [type='file'], [type='radio'], [type='range'], [type='reset'], [type='submit'])";
  const sayWritten = () => {
    const { activeElement: field } = document;
    if (field?.matches(WRITTEN)) {
      const { top, bottom } = field.getBoundingClientRect();
      post({ kind: "written", top, bottom });
    }
  };
  addEventListener("focusin", sayWritten);
  addEventListener("focusout", ({ target }) => {
    if (target.matches?.(WRITTEN)) post({ kind: "written" });
  });
  addEventListener("DOMContentLoaded", () => {
    const measure = () => {
      post({ kind: "height", height: Math.ceil(document.body.getBoundingClientRect().height) });
      sayWritten();
    };
    new ResizeObserver(measure).observe(document.body);
    measure();
    post({ kind: "ready" });
  });
})();`;

/** The doctype stays first, or the browser would draw the page as one from before standards. */
export function livePage(html: string): string {
  const ours = `<meta name="viewport" content="width=device-width"><style>${STYLE}</style><script>${SCRIPT}</script>`;
  const doctype = /^(?:\s|<!--[\s\S]*?-->)*<!doctype\s+html\b[^>]*>/i.exec(html)?.[0];
  return doctype === undefined
    ? `<!doctype html>${ours}${html}`
    : `${doctype}${ours}${html.slice(doctype.length)}`;
}

export const isLivePage = (contentType: string): boolean =>
  /^text\/html(?:$|;)/i.test(contentType.trim());

export function livePageAnswer(html: string): Response {
  return new Response(livePage(html), {
    headers: {
      "cache-control": "no-store",
      "content-security-policy": POLICY,
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
