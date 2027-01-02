import { createHash } from "node:crypto";
import { EDGE, fluffOf } from "./cloud-shape.ts";
import { CHANNEL, isLivePage } from "./live-page.ts";
import { googleMapsHref } from "./map-view.ts";
import type { MapPlace } from "./map-view.ts";
import { marksOf, piecesOf, quotesOf, withoutLoneMarks } from "./marked-words.ts";
import type { EntryPicture, SharedChat, SharedMap, SharedPart } from "./shared-chat.ts";
import type { TimelineFile } from "./timeline.ts";

const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const STYLE = `
:root {
  color-scheme: light dark;
  --text: light-dark(#15162a, #fff4ec);
  --quiet: light-dark(#5a5b70, #a9abb6);
  --canvas: light-dark(#ffffff, #171930);
  --fill: light-dark(#f3f3f5, #292c45);
  --line: light-dark(#e7e7eb, #40435e);
  --link: light-dark(oklch(44% 0.085 231.5), oklch(78% 0.085 231.5));
  --mono: ui-monospace, "SF Mono", Menlo, monospace;
}
* { box-sizing: border-box; }
html { background: var(--canvas); -webkit-text-size-adjust: 100%; }
body {
  max-inline-size: 760px; margin: 0 auto; color: var(--text); font: 17px/1.5 system-ui, sans-serif; overflow-wrap: anywhere;
  padding: max(32px, env(safe-area-inset-top)) max(20px, env(safe-area-inset-right)) max(64px, env(safe-area-inset-bottom)) max(20px, env(safe-area-inset-left));
}
.sky { display: block; inline-size: 52px; margin: 0 0 12px -3px; overflow: visible; }
.fluff { fill: #f6d9c9; stroke: light-dark(#2b2f55, #f6d9c9); paint-order: stroke; }
h1 { margin: 0; font-size: 26px; line-height: 1.2; letter-spacing: -0.01em; text-wrap: balance; }
.quiet { color: var(--quiet); font-size: 14px; line-height: 20px; }
header { padding-block-end: 20px; border-block-end: 1px solid var(--line); }
header .quiet { margin: 6px 0 0; }
main { display: flex; flex-direction: column; gap: 20px; padding-block-start: 24px; }
main > * { min-inline-size: 0; margin: 0; }
.said { align-self: flex-end; max-inline-size: 85%; padding: 10px 16px; border-radius: 18px; background: var(--fill); line-height: 1.4; }
.said > * { margin: 0; }
.said > * + * { margin-block-start: 8px; }
.said > :is(p, blockquote) { white-space: pre-wrap; }
.said > .quiet { font-size: 13px; }
.said > blockquote { padding-inline-start: 10px; border-inline-start: 2px solid var(--line); color: var(--quiet); }
.answered > * { display: block; }
.worked + .answer { margin-block-start: -12px; }
.answer > * { margin: 0; }
.answer > * + * { margin-block-start: 14px; }
.answer :is(h1, h2, h3, h4, h5, h6) { margin-block: 24px 8px; font-size: 17px; font-weight: 650; line-height: 1.3; }
.answer :is(h1, h2) { font-size: 21px; }
.answer > :first-child { margin-block-start: 0; }
.answer :is(ul, ol) { padding-inline-start: 24px; }
.answer li + li, .answer li > :is(ul, ol) { margin-block-start: 6px; }
.answer li > p { margin: 0; }
.answer li > p + p { margin-block-start: 8px; }
.answer li:has(> [role="checkbox"]) { position: relative; list-style: none; }
.answer [role="checkbox"] {
  position: absolute; inset: 5px auto auto -24px; inline-size: 16px; block-size: 16px; border: 1.5px solid var(--quiet); border-radius: 5px;
}
.answer [role="checkbox"] svg { display: block; inline-size: 13px; block-size: 13px; }
.answer [aria-checked="false"] svg { visibility: hidden; }
.answer blockquote { margin-inline: 0; padding-inline-start: 12px; border-inline-start: 2px solid var(--line); color: var(--quiet); }
.answer blockquote > p { margin: 0; }
.answer hr { border: 0; border-block-start: 1px solid var(--line); }
code { padding: 0.1em 0.35em; border-radius: 6px; background: var(--fill); font: 0.875em/1.5 var(--mono); }
[data-code-snippet] { position: relative; border-radius: 14px; background: var(--fill); }
[data-code-snippet] > :first-child { overflow-x: auto; padding: 14px 16px; }
pre { margin: 0; }
pre code { padding: 0; background: none; white-space: pre; overflow-wrap: normal; }
[data-code-snippet] > span { position: absolute; inset: 6px 6px auto auto; }
[data-elanor="copy-button"] {
  display: grid; place-items: center; inline-size: 34px; block-size: 34px; border: 0; border-radius: 10px; background: var(--fill); color: var(--quiet); cursor: pointer;
}
[data-elanor="copy-button"] svg { grid-area: 1 / 1; inline-size: 18px; block-size: 18px; visibility: hidden; }
[data-copy-state="idle"] svg:nth-child(1), [data-copy-state="copied"] svg:nth-child(2), [data-copy-state="error"] svg:nth-child(3) { visibility: visible; }
div:has(> table) { overflow-x: auto; }
table { border-collapse: collapse; font-size: 15px; line-height: 1.4; }
:is(th, td) { min-inline-size: 88px; padding: 8px 16px 8px 0; border-block-end: 1px solid var(--line); text-align: start; vertical-align: top; }
[data-align="end"] { text-align: end; }
[data-align="center"] { text-align: center; }
a { color: var(--link); text-underline-offset: 2px; }
.pictures { display: flex; flex-wrap: wrap; gap: 8px; }
.pictures > a { display: block; max-inline-size: 100%; }
img, video { display: block; max-inline-size: 100%; inline-size: auto; block-size: auto; max-block-size: 560px; border: 1px solid var(--line); border-radius: 8px; }
video { max-block-size: 70vh; }
figure { display: grid; gap: 6px; }
figure > figcaption { font-weight: 500; }
.sides { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.sides > div { display: grid; align-content: start; gap: 4px; }
iframe { display: block; inline-size: 100%; block-size: 320px; border: 0; }
.file { display: flex; align-items: baseline; gap: 10px; align-self: flex-start; max-inline-size: 100%; padding: 12px 16px; border: 1px solid var(--line); border-radius: 14px; color: inherit; text-decoration: none; }
.file > .quiet { flex: none; }
.chip { padding: 1px 8px; border-radius: 999px; background: var(--canvas); color: inherit; font-size: 15px; text-decoration: none; }
.map h2 { margin: 0; font-size: 21px; line-height: 1.3; }
.map > p { margin: 2px 0 0; }
.map > ol { display: grid; gap: 16px; margin: 16px 0 0; padding: 0; list-style: none; }
.place { display: flex; gap: 14px; align-items: flex-start; }
.place > img { flex: none; inline-size: 88px; block-size: 88px; object-fit: cover; border-radius: 14px; }
.place p { margin: 2px 0 0; }
.place .note { font-size: 15px; line-height: 1.4; }
.gone { display: grid; align-content: center; justify-items: center; min-block-size: 100svh; max-inline-size: 34ch; padding-block: 24px 96px; text-align: center; }
.gone .sky { inline-size: 120px; margin: 0 0 20px; }
.gone p { margin: 8px 0 0; color: var(--quiet); }
@media (hover: hover) { .file:hover { background: var(--fill); } }
`;

const SCRIPT = `
for (const time of document.querySelectorAll("time")) {
  time.textContent = new Date(time.dateTime).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
}
addEventListener("message", ({ source, data }) => {
  if (data?.channel !== ${JSON.stringify(CHANNEL)} || data.kind !== "height" || !(data.height > 0)) return;
  for (const frame of document.querySelectorAll("iframe")) {
    if (frame.contentWindow === source) frame.style.blockSize = data.height + "px";
  }
});
for (const frame of document.querySelectorAll("iframe")) frame.src = frame.dataset.src;
addEventListener("click", async ({ target }) => {
  const button = target.closest?.('[data-elanor="copy-button"]');
  if (!button) return;
  const copied = await navigator.clipboard.writeText(button.dataset.elanorCopyValue).then(() => true, () => false);
  button.dataset.copyState = copied ? "copied" : "error";
  setTimeout(() => { button.dataset.copyState = "idle"; }, 2000);
});
`;

const hashOf = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": [
    "default-src 'none'",
    `script-src ${hashOf(SCRIPT)}`,
    "style-src 'unsafe-inline'",
    "img-src 'self'",
    "media-src 'self'",
    "frame-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "x-content-type-options": "nosniff",
};

const cloud = (isAsleep = false): string =>
  `<svg class="sky" viewBox="15 19 71 60" aria-hidden="true"><path class="fluff" d="${fluffOf(EDGE)}" stroke-width="${EDGE}"/>${
    isAsleep
      ? '<path d="M35 49q5 5 10 0M55 49q5 5 10 0" fill="none" stroke="#2b2f55" stroke-width="4" stroke-linecap="round"/>'
      : '<g fill="#2b2f55"><ellipse cx="42" cy="47" rx="5.6" ry="6.8"/><ellipse cx="62" cy="47" rx="5.6" ry="6.8"/></g><g fill="#f6d9c9"><circle cx="43.8" cy="44.5" r="2"/><circle cx="63.8" cy="44.5" r="2"/></g>'
  }</svg>`;

const document = (head: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex, nofollow">${head}<style>${STYLE}</style></head>${body}</html>`;

function spanWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const [count, unit] =
    ms < 59_500
      ? [Math.round(ms / 1000), "second"]
      : minutes < 60
        ? [minutes, "minute"]
        : [Math.round(minutes / 60), "hour"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

function sizeWords(bytes: number): string {
  return bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

const quiet = (text: string | undefined): string =>
  text === undefined || text === "" ? "" : `<p class="quiet">${escapeHtml(text)}</p>`;

class Drawing {
  readonly #chat: SharedChat;
  readonly #base: string;
  readonly #markdown: (text: string) => string;

  constructor(chat: SharedChat, base: string, markdown: (text: string) => string) {
    this.#chat = chat;
    this.#base = base;
    this.#markdown = markdown;
  }

  #has(id: string): boolean {
    return Object.hasOwn(this.#chat.files, id);
  }

  #link(id: string): string {
    return `${this.#base}/files/${encodeURIComponent(id)}`;
  }

  #picture(file: TimelineFile): string {
    const { id, name, width, height } = file;
    const size =
      width === undefined || height === undefined ? "" : ` width="${width}" height="${height}"`;
    return `<a href="${this.#link(id)}" target="_blank"><img src="${this.#link(id)}?as=thumb" alt="${escapeHtml(name)}"${size} loading="lazy"></a>`;
  }

  #entryPicture({ entry, index }: EntryPicture): string {
    const src = `${this.#base}/pictures/${entry}-${index}`;
    return `<a href="${src}" target="_blank"><img src="${src}?as=thumb" alt="Picture" loading="lazy"></a>`;
  }

  #media(file: TimelineFile): string {
    return file.contentType.startsWith("video/")
      ? `<video src="${this.#link(file.id)}#t=0.001" aria-label="${escapeHtml(file.name)}" controls playsinline preload="metadata"></video>`
      : this.#picture(file);
  }

  #file(file: TimelineFile): string {
    const { id, name, contentType, size, note } = file;
    if (!this.#has(id)) {
      return "";
    }
    const drawn = isLivePage(contentType)
      ? `<iframe data-src="${this.#link(id)}?as=page" title="${escapeHtml(name)}" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>`
      : contentType.startsWith("audio/")
        ? `<audio src="${this.#link(id)}" aria-label="${escapeHtml(name)}" controls preload="metadata"></audio>`
        : /^(?:image|video)\//.test(contentType)
          ? `<div class="pictures">${this.#media(file)}</div>`
          : `<a class="file" href="${this.#link(id)}" download><span>${escapeHtml(name)}</span><span class="quiet">${sizeWords(size)}</span></a>`;
    return `${drawn}${quiet(note)}`;
  }

  #words(text: string, files: ReadonlyArray<TimelineFile>): string {
    const marks = marksOf(files);
    const seen = new Map<string, number>();
    return quotesOf(withoutLoneMarks(text, marks))
      .map(({ quoted, words }) => {
        const drawn = piecesOf(words, marks, seen)
          .map((piece) =>
            typeof piece === "string"
              ? escapeHtml(piece)
              : this.#has(piece.id)
                ? `<a class="chip" href="${this.#link(piece.id)}" target="_blank">${escapeHtml(piece.contentType.startsWith("image/") ? "Photo" : piece.name)}</a>`
                : escapeHtml(piece.name),
          )
          .join("");
        return quoted ? `<blockquote>${drawn}</blockquote>` : `<p>${drawn}</p>`;
      })
      .join("");
  }

  #place(place: MapPlace): string {
    const photo = place.photos?.[0];
    const facts = [place.time, place.area, place.rating, place.price, place.distance];
    return [
      '<li class="place">',
      photo !== undefined && this.#has(photo.fileId)
        ? `<img src="${this.#link(photo.fileId)}?as=thumb" alt="" loading="lazy">`
        : "",
      `<div><a href="${escapeHtml(googleMapsHref(place))}" target="_blank" rel="noreferrer">${escapeHtml(place.name)}</a>`,
      quiet(facts.filter((fact) => fact !== undefined).join(" · ")),
      place.note === undefined ? "" : `<p class="note">${escapeHtml(place.note)}</p>`,
      "</div></li>",
    ].join("");
  }

  #map({ title, subtitle, places }: SharedMap): string {
    return `<section class="map"><h2>${escapeHtml(title)}</h2>${quiet(subtitle)}<ol>${places.map((place) => this.#place(place)).join("")}</ol></section>`;
  }

  part(part: SharedPart): string {
    switch (part.kind) {
      case "said": {
        const pictures = [
          ...part.pictures.map((picture) => this.#entryPicture(picture)),
          ...part.files
            .filter(({ id, contentType }) => contentType.startsWith("image/") && this.#has(id))
            .map((file) => this.#picture(file)),
        ];
        const others = part.files.filter(({ contentType }) => !contentType.startsWith("image/"));
        const answered = part.answered.map(
          ({ question, answer }) =>
            `<div class="answered"><span class="quiet">${escapeHtml(question)}</span><b>${escapeHtml(answer)}</b></div>`,
        );
        const inside = [
          quiet(part.from),
          pictures.length === 0 ? "" : `<div class="pictures">${pictures.join("")}</div>`,
          ...others.map((file) => this.#file(file)),
          ...answered,
          this.#words(part.text, part.files),
        ].join("");
        return inside === "" ? "" : `<div class="said">${inside}</div>`;
      }
      case "answer":
        return `<div class="answer">${this.#markdown(part.text)}</div>`;
      case "worked":
        return `<p class="worked quiet">Worked for ${spanWords(part.ms)}</p>`;
      case "change":
        return this.#has(part.before.id) && this.#has(part.after.id)
          ? `<figure><figcaption>${escapeHtml(part.what)}</figcaption><div class="sides"><div><span class="quiet">Before</span>${this.#media(part.before)}</div><div><span class="quiet">After</span>${this.#media(part.after)}</div></div></figure>`
          : "";
      case "file":
        return this.#has(part.file.id) ? `<div>${this.#file(part.file)}</div>` : "";
      case "picture":
        return `<div class="pictures">${this.#entryPicture(part.picture)}</div>`;
      case "map": {
        const map = Object.hasOwn(this.#chat.maps, part.id) ? this.#chat.maps[part.id] : undefined;
        return map === undefined ? "" : this.#map(map);
      }
    }
  }
}

// agent-default (not a user rule): 2027-01-02 — how much of the first message a link's preview shows.
const PREVIEW_CHARS = 200;

const DAY = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

/** A shared chat as one page that needs no script to be read. `base` is its path, under which its files are. */
export function sharedPage(
  chat: SharedChat,
  { origin, base, markdown }: { origin: string; base: string; markdown: (text: string) => string },
): Response {
  const title = escapeHtml(chat.title);
  const first = chat.parts.find((part) => part.kind === "said" && part.text.trim() !== "");
  const about =
    first?.kind === "said" ? first.text.replaceAll(/\s+/g, " ").trim().slice(0, PREVIEW_CHARS) : "";
  const icon = `${base}/icon.png`;
  const drawing = new Drawing(chat, base, markdown);
  const head = [
    `<title>${title}</title>`,
    `<link rel="icon" href="${icon}"><link rel="apple-touch-icon" href="${icon}">`,
    `<meta property="og:type" content="article"><meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${escapeHtml(about.toWellFormed())}">`,
    `<meta property="og:image" content="${escapeHtml(origin)}${icon}"><meta name="twitter:card" content="summary">`,
  ].join("");
  const at = new Date(chat.at);
  const body = `<body><header>${cloud()}<h1>${title}</h1><p class="quiet">Shared thread · <time datetime="${at.toISOString()}">${DAY.format(at)}</time></p></header><main>${chat.parts.map((part) => drawing.part(part)).join("")}</main><script>${SCRIPT}</script></body>`;
  return new Response(document(head, body), { headers: HEADERS });
}

export function notSharedPage(): Response {
  const body = `<body class="gone">${cloud(true)}<h1>This thread isn’t shared</h1><p>The link may be incomplete, or the person who shared it has turned it off.</p></body>`;
  return new Response(document("<title>This thread isn’t shared</title>", body), {
    status: 404,
    headers: HEADERS,
  });
}
