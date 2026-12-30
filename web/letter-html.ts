import type { MailEdit } from "../src/mail-edit.ts";

export type LetterText = Pick<MailEdit, "body" | "html">;

const BLOCKS = "ADDRESS ARTICLE BLOCKQUOTE CENTER DIV H1 H2 H3 H4 H5 H6 HR LI OL P PRE UL";
const TABLES = "CAPTION TABLE TBODY TD TFOOT TH THEAD TR";
const WORDS = "A B BIG BR CODE DEL EM FONT I INS MARK S SMALL SPAN STRIKE STRONG SUB SUP TT U";
const setOf = (...names: ReadonlyArray<string>) => new Set(names.join(" ").split(" "));
const WRITABLE = setOf(BLOCKS, TABLES, WORDS);
const IS_BLOCK = setOf(BLOCKS, TABLES);
/** What makes a plain text one that has to go out as HTML. */
const FORMATTED =
  "a, b, blockquote, em, h1, h2, h3, h4, i, li, pre, s, span, strike, strong, table, u";
const LINK = /^(?:https?:|mailto:|tel:)/i;

/** Where what someone typed or pasted leads, `example.com` too; undefined while it is not an address an email can have. */
export function linkOf(text: string): string | undefined {
  const typed = text.trim();
  const link = LINK.test(typed)
    ? typed
    : /^[^\s@/:]+@[^\s@/]+$/.test(typed)
      ? `mailto:${typed}`
      : `https://${typed}`;
  return /\s/.test(typed) || !/[.:]/.test(typed) || !URL.canParse(link) ? undefined : link;
}

/** Of an element's own style what the editor shows. Colours and sizes stay in the email without being shown. */
const SHOWN_STYLES = [
  "font-style",
  "font-weight",
  "text-align",
  "text-decoration",
  "text-decoration-line",
] as const;

function copyStyle(from: HTMLElement, to: HTMLElement): void {
  for (const name of SHOWN_STYLES) {
    const value = from.style.getPropertyValue(name);
    if (value !== "") {
      to.style.setProperty(name, value);
    }
  }
}

const XHTML = "http://www.w3.org/1999/xhtml";
const isText = (node: Node): node is Text => node.nodeType === Node.TEXT_NODE;
const isElement = (node: Node): node is Element => node.nodeType === Node.ELEMENT_NODE;
const isHtml = (node: Node): node is HTMLElement => isElement(node) && node.namespaceURI === XHTML;
const parsed = (html: string): Document => new DOMParser().parseFromString(html, "text/html");

const bareAddress = (link: string) =>
  link.trim().replaceAll(/^(?:https?:\/\/|mailto:|tel:)|\/$/gi, "");

function describeKept(node: Element): string {
  if (node.tagName === "IMG") {
    const alt = node.getAttribute("alt")?.trim() || "Image";
    const src = node.getAttribute("src")?.trim() ?? "";
    return src === "" ? `[${alt}]` : `[${alt}: ${leadsTo(src)}]`;
  }
  if (node.tagName === "STYLE") {
    return "[Style rules]";
  }
  const text = (node.textContent ?? "").trim();
  if (text !== "") {
    return text;
  }
  const ref = node.getAttribute("src") ?? node.getAttribute("href") ?? "";
  return ref !== ""
    ? `[${node.tagName.toLowerCase()}: ${leadsTo(ref)}]`
    : `[${node.tagName.toLowerCase()}]`;
}

/** An email's text while it is written over. What its HTML has that the page neither shows nor runs goes back into it. */
export class LetterHtml {
  readonly #source: Document | undefined;
  readonly #isWhole: boolean;
  /** Nothing in it is loaded or run. */
  readonly #out = document.implementation.createHTMLDocument();
  readonly #originals: Array<Element> = [];

  constructor(readonly text: LetterText) {
    const { html } = text;
    this.#source = html === undefined ? undefined : parsed(html);
    this.#isWhole = /<(?:html|head|body|style)\b/i.test(html ?? "");
  }

  get isPlain(): boolean {
    return this.#source === undefined;
  }

  /** The nodes to write in. */
  show(): Array<Node> {
    if (this.#source !== undefined) {
      const headNotices: Array<Node> = [];
      for (const _style of this.#source.head.querySelectorAll("style")) {
        const notice = document.createElement("span");
        notice.contentEditable = "false";
        notice.className = "letter-kept";
        notice.dataset["kept"] = "head";
        notice.textContent = "[Style rules] ";
        headNotices.push(notice);
      }
      return [
        ...headNotices,
        ...[...this.#source.body.childNodes].flatMap((node) => this.#shown(node)),
      ];
    }
    return (this.text.body ?? "").split("\n").map((line) => {
      const block = document.createElement("div");
      block.append(line === "" ? document.createElement("br") : line);
      return block;
    });
  }

  #shown(node: Node): Array<Node> {
    if (isText(node)) {
      return [document.createTextNode(node.data)];
    }
    if (!isElement(node)) {
      return [];
    }
    const key = String(this.#originals.push(node) - 1);
    if (!isHtml(node) || !WRITABLE.has(node.tagName)) {
      const kept = document.createElement("span");
      kept.contentEditable = "false";
      kept.dataset["kept"] = key;
      kept.className = "letter-kept";
      kept.textContent = describeKept(node);
      return [kept];
    }
    const shown = document.createElement(node.tagName);
    shown.dataset["of"] = key;
    copyStyle(node, shown);
    if (node.style.display === "none") {
      shown.dataset["hiddenInMail"] = "true";
    }
    const link = node.getAttribute("href") ?? "";
    if (node.tagName === "A" && LINK.test(link)) {
      shown.setAttribute("href", link);
    }
    shown.append(...[...node.childNodes].flatMap((child) => this.#shown(child)));
    return [shown];
  }

  /** What stands in `root` now. */
  read(root: HTMLElement): LetterText {
    const written = [...root.childNodes].flatMap((node) => this.#written(node));
    if (this.#source === undefined) {
      const box = this.#out.createElement("div");
      box.append(...written);
      if (box.querySelector(FORMATTED) === null) {
        return { body: linesOf(root).join("\n") };
      }
      const texts = this.#out.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const { currentNode } = texts;
        currentNode.textContent = (currentNode.textContent ?? "").replaceAll(
          /^ | (?= )/g,
          "\u00A0",
        );
      }
      return { html: box.innerHTML };
    }
    const whole = parsed(this.text.html ?? "");
    whole.body.replaceChildren(...written);
    return { html: this.#isWhole ? whole.documentElement.outerHTML : whole.body.innerHTML };
  }

  #written(node: Node): Array<Node> {
    if (isText(node)) {
      return node.data === "" ? [] : [this.#out.createTextNode(node.data)];
    }
    if (!isHtml(node)) {
      return [];
    }
    const key = node.dataset["kept"];
    if (key === "head") {
      return [];
    }
    const kept = this.#originals[Number(key ?? -1)];
    if (kept !== undefined) {
      return [kept.cloneNode(true)];
    }
    const inside = [...node.childNodes].flatMap((child) => this.#written(child));
    const original = this.#originals[Number(node.dataset["of"] ?? -1)];
    const isOriginal = original?.tagName === node.tagName;
    if (!isOriginal && !WRITABLE.has(node.tagName)) {
      return inside;
    }
    const made = isOriginal ? original.cloneNode(false) : this.#out.createElement(node.tagName);
    if (!isHtml(made)) {
      return inside;
    }
    if (!isOriginal) {
      copyStyle(node, made);
      if (node.tagName === "SPAN" && made.style.length === 0) {
        return inside;
      }
    }
    const link = node.getAttribute("href");
    if (node.tagName === "A") {
      if (link !== null && LINK.test(link)) {
        made.setAttribute("href", link);
      } else {
        made.removeAttribute("href");
      }
    }
    made.append(...inside);
    return [made];
  }
}

const between = (one: Element, next: Element): Range => {
  const range = document.createRange();
  range.setStartAfter(one);
  range.setEndBefore(next);
  return range;
};

/** Whether `next` goes on with the link of `one`: a link over words of two styles is two elements. */
const goesOn = (one: Element, next: Element | undefined): boolean => {
  if (next === undefined || next.getAttribute("href") !== one.getAttribute("href")) {
    return false;
  }
  const gap = between(one, next);
  return gap.toString() === "" && gap.cloneContents().querySelector("br, div, li, p, td") === null;
};

/** The word that a cursor is in or at an end of; undefined where there is none. */
export function wordAt({ startContainer: node, startOffset: at }: Range): Range | undefined {
  if (!isText(node)) {
    return undefined;
  }
  const before = /[\p{L}\p{N}_'’-]*$/u.exec(node.data.slice(0, at))?.[0].length ?? 0;
  const after = /^[\p{L}\p{N}_'’-]*/u.exec(node.data.slice(at))?.[0].length ?? 0;
  if (before + after === 0) {
    return undefined;
  }
  const word = document.createRange();
  word.setStart(node, at - before);
  word.setEnd(node, at + after);
  return word;
}

const linksIn = (root: Element): Array<Element> => [...root.querySelectorAll("a[href]")];

/** The whole link that `part` is of. */
export function wholeLink(root: Element, part: Element): Range {
  const links = linksIn(root);
  let first = links.indexOf(part);
  let last = first;
  while (first > 0 && goesOn(links[first - 1] ?? part, links[first])) {
    first -= 1;
  }
  while (goesOn(links[last] ?? part, links[last + 1])) {
    last += 1;
  }
  const range = document.createRange();
  range.setStart(links[first] ?? part, 0);
  const end = links[last] ?? part;
  range.setEnd(end, end.childNodes.length);
  return range;
}

// agent-default (not a user rule): 2026-12-29 — a longer address shows by its site alone; the whole one shows with the cursor in the link.
const SHORT_ADDRESS = 32;

/** Where a link leads, in a few words: its site always, as a browser reads it. */
export function leadsTo(link: string): string {
  if (!/^https?:/i.test(link) || !URL.canParse(link)) {
    return bareAddress(link);
  }
  const { host, pathname, search } = new URL(link);
  const whole = `${host}${pathname === "/" ? "" : pathname}${search}`;
  return whole.length > SHORT_ADDRESS ? `${host}/…` : whole;
}

/** Has each link in `root` say once where it leads, unless its words are the address. What is said is not part of the email. */
export function tellLinks(root: Element): void {
  const links = linksIn(root);
  let words = "";
  links.forEach((link, index) => {
    words += link.textContent ?? "";
    if (goesOn(link, links[index + 1])) {
      link.removeAttribute("data-leads");
      return;
    }
    const address = link.getAttribute("href") ?? "";
    if (bareAddress(words) === bareAddress(address)) {
      link.removeAttribute("data-leads");
    } else if (link.getAttribute("data-leads") !== leadsTo(address)) {
      link.setAttribute("data-leads", leadsTo(address));
    }
    words = "";
  });
}

/** What was copied elsewhere, as far as an email takes it. */
export function pasted(html: string): string {
  const letter = new LetterHtml({ html });
  const box = document.createElement("div");
  box.append(...letter.show());
  for (const kept of box.querySelectorAll("[data-kept]")) {
    kept.remove();
  }
  for (const element of box.querySelectorAll<HTMLElement>("[data-of]")) {
    delete element.dataset["of"];
  }
  return box.innerHTML;
}

/** The lines of a text whose blocks are lines. */
export function linesOf(root: Node): Array<string> {
  const lines: Array<string> = [];
  let line: string | undefined;
  const end = () => {
    if (line !== undefined) {
      lines.push(line);
      line = undefined;
    }
  };
  const read = (node: Node) => {
    if (isText(node)) {
      line = node.data === "" ? line : (line ?? "") + node.data;
      return;
    }
    if (!isHtml(node)) {
      return;
    }
    if (node.tagName === "BR") {
      line ??= "";
      end();
      return;
    }
    const isBlock = IS_BLOCK.has(node.tagName);
    if (isBlock) {
      end();
    }
    node.childNodes.forEach(read);
    if (isBlock) {
      end();
    }
  };
  root.childNodes.forEach(read);
  end();
  return lines;
}
