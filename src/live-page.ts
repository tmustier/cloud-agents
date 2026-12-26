/**
 * How a web page an agent sent runs inside the conversation. The `sandbox` in its policy gives it an origin of its own,
 * so it has neither the sign-in nor anything of the page around it, and it reaches no network. All it can do outside its
 * frame is say how tall it is and offer an answer, which its reader sends or not (`web/live-page.tsx`).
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
:root {
  color-scheme: light dark;
  --text: light-dark(oklch(17.8% 0 0), oklch(97.3% 0 0));
  --quiet: light-dark(oklch(48.2% 0 0), oklch(74.2% 0 0));
  --canvas: light-dark(oklch(99.1% 0 0), oklch(22.3% 0 0));
  --surface: light-dark(oklch(97.2% 0 0), oklch(25.5% 0 0));
  --fill: light-dark(oklch(94.9% 0 0), oklch(30.2% 0 0));
  --line: light-dark(oklch(91.4% 0 0), oklch(36% 0 0));
  --accent: oklch(48.2% 0.075 231.5);
  --on-accent: oklch(97.3% 0 0);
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
  const heard = { restore: [], sent: [] };
  let restored;
  addEventListener("message", ({ source, data }) => {
    if (source !== parent || data?.channel !== channel) return;
    if (data.kind === "restore") {
      restored = { state: data.state };
      for (const hear of heard.restore) hear(data.state);
    }
    if (data.kind === "sent") for (const hear of heard.sent) hear();
  });
  const pi = {
    answer: (text, state) => post({ kind: "answer", text: String(text ?? ""), state }),
    onRestore: (hear) => { heard.restore.push(hear); if (restored) hear(restored.state); },
    onSent: (hear) => { heard.sent.push(hear); },
  };
  Object.defineProperty(globalThis, "pi", { value: Object.freeze(pi), configurable: true });
  addEventListener("DOMContentLoaded", () => {
    const measure = () => post({ kind: "height", height: Math.ceil(document.body.getBoundingClientRect().height) });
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
