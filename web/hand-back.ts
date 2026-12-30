/** What an answer says about the work besides its result, each drawn on a line of its own. */
export type ProofKind = "chose" | "checked" | "notChecked" | "leftOpen";

export type HandBack = {
  /** The result, and all that comes before the last of the `proof`. */
  result: string;
  proof: ReadonlyArray<{ kind: ProofKind; text: string }>;
  /** What comes after it, and what its parts are called. */
  rest?: { text: string; names: ReadonlyArray<string> };
};

const KINDS: ReadonlyArray<readonly [ProofKind, RegExp]> = [
  ["chose", /^(?:what i |i )?(?:chose|chosen|decided)(?: for you)?$/],
  ["checked", /^(?:what i |how i |i )?(?:check|test|verif)(?:ed|ied|y|s)?$/],
  [
    "notChecked",
    /^(?:what i |i )?(?:(?:have(?:n't| not)|did(?:n't| not)|not)(?: yet)? (?:check|test|verif)(?:ed|ied|y)?)(?: yet)?$/,
  ],
  ["leftOpen", /^(?:what's |what is )?(?:left|still) open$/],
];

const ORDER = KINDS.map(([kind]) => kind);

function kindOf(name: string): ProofKind | undefined {
  const plain = name.toLowerCase().replaceAll("’", "'");
  return KINDS.find(([, words]) => words.test(plain))?.[0];
}

/** A line that names what follows it: a heading, or bold words that stand alone or end in a colon. */
function labelOf(line: string): { name: string; after: string } | undefined {
  const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1];
  if (heading !== undefined) {
    return { name: heading.replaceAll("**", "").replace(/[:.]$/, ""), after: "" };
  }
  const bold = /^\*\*([^*]+?)(:?)\*\*(:?)\s*(.*)$/.exec(line);
  const [, name = "", inside, outside, after = ""] = bold ?? [];
  return bold === null || (after !== "" && inside === "" && outside === "")
    ? undefined
    : { name: name.replace(/[:.]$/, ""), after };
}

const isItem = (line: string) => /^(?:[-*+]|\d+[.)])\s/.test(line);

/** Blocks of Markdown, each with the lines between two empty ones; a fence is one block. */
function blocksOf(text: string): Array<Array<string>> {
  const blocks: Array<Array<string>> = [];
  let fence: string | undefined;
  let isApart = true;
  for (const line of text.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (line.trim() === "" && fence === undefined) {
      isApart = true;
      continue;
    }
    const last = blocks.at(-1);
    if (last === undefined || isApart || (fence === undefined && labelOf(line) !== undefined)) {
      blocks.push([line]);
    } else {
      last.push(line);
    }
    isApart = false;
    if (fence === undefined) {
      fence = mark;
    } else if (mark?.startsWith(fence) === true) {
      fence = undefined;
    }
  }
  return blocks;
}

type Part = { name: string | undefined; kind: ProofKind | undefined; blocks: Array<string> };

/** `text` in parts, each under its label. A part of the proof ends with its paragraph or its list. */
function partsOf(text: string): Array<Part> {
  const parts: Array<Part> = [];
  for (const lines of blocksOf(text)) {
    const [first = "", ...others] = lines;
    const label = labelOf(first);
    const kind = label === undefined ? undefined : kindOf(label.name);
    const last = parts.at(-1);
    if (label !== undefined && kind !== undefined) {
      const body = [label.after, ...others].join("\n").trim();
      parts.push({ name: label.name, kind, blocks: body === "" ? [] : [body] });
    } else if (label !== undefined) {
      parts.push({ name: label.name, kind: undefined, blocks: [lines.join("\n")] });
    } else if (
      last === undefined ||
      (last.kind !== undefined && last.blocks.length > 0 && !isItem(first) && !/^\s/.test(first))
    ) {
      parts.push({ name: undefined, kind: undefined, blocks: [lines.join("\n")] });
    } else {
      last.blocks.push(lines.join("\n"));
    }
  }
  return parts;
}

type Item = { kind: ProofKind; lines: Array<string> };

/** "the tests pass" starts a line once its label is taken off. */
const started = (text: string) =>
  text.replace(/^[a-z]+(?=[\s,.:;]|$)/, (word) => word.charAt(0).toUpperCase() + word.slice(1));

const linesOf = (items: ReadonlyArray<Item>) =>
  items
    .flatMap(({ lines }) => lines)
    .join("\n")
    .trim();

/** Takes the items "- **Not checked:** Safari" and "- **Left open:** …" out of what was checked. */
function apart(text: string): HandBack["proof"] {
  const items: Array<Item> = [{ kind: "checked", lines: [] }];
  for (const line of text.split("\n")) {
    const label = isItem(line) ? labelOf(line.replace(/^\S+\s+/, "")) : undefined;
    const kind = label === undefined ? undefined : kindOf(label.name);
    if (label !== undefined && (kind === "notChecked" || kind === "leftOpen")) {
      items.push({ kind, lines: [label.after] });
    } else if (isItem(line)) {
      items.push({ kind: "checked", lines: [line] });
    } else {
      items.at(-1)?.lines.push(line);
    }
  }
  const checked = items.filter(({ kind }) => kind === "checked");
  return [
    { kind: "checked", text: linesOf(checked) },
    ...items.flatMap((item) =>
      item.kind === "checked" ? [] : [{ kind: item.kind, text: linesOf([item]) }],
    ),
  ];
}

const NEEDS =
  /\b(?:needs?|needed|questions?|decisions?|decide)\b|^(?:also |only )?(?:for you|yours)$/i;

const UNFINISHED =
  /^(?:what's |what’s |what is )?(?:still|left|next|remaining|waiting|pending|blocked|outstanding|unfinished|to do)\b/i;

type Asked = { asks: Array<string>; others: Array<Part> };

/** What asks something of the reader or is not done yet is never folded away: a part named so, or a last paragraph that ends in a question. */
function asksIn(parts: ReadonlyArray<Part>): Asked {
  const asks: Array<string> = [];
  const others: Array<Part> = [];
  for (const part of parts) {
    const last = part.blocks.at(-1) ?? "";
    if (
      part.name !== undefined &&
      (NEEDS.test(part.name) || UNFINISHED.test(part.name) || last.endsWith("?"))
    ) {
      asks.push(...part.blocks);
    } else if (part.name === undefined && last.endsWith("?")) {
      asks.push(last);
      if (part.blocks.length > 1) {
        others.push({ ...part, blocks: part.blocks.slice(0, -1) });
      }
    } else {
      others.push(part);
    }
  }
  return { asks, others };
}

const textOf = (parts: ReadonlyArray<Part>) =>
  parts.flatMap(({ kind, blocks }) => (kind === undefined ? blocks : []));

const isHeading = (block: ReadonlyArray<string>) => /^#{1,6}\s/.test(block[0] ?? "");

const wordsOf = (blocks: ReadonlyArray<ReadonlyArray<string>>) =>
  blocks.map((lines) => lines.join("\n")).join("\n\n");

/**
 * An answer cut after its first paragraph, with the headings above that, so that the question it leads to can stand
 * right under it. The `rest` is empty when there is nothing to cut.
 */
export function leadOf(text: string): { lead: string; rest: string } {
  // A link by reference would lose where it leads.
  const blocks = /^\[[^\]]+\]:\s/m.test(text) ? [] : blocksOf(text);
  const said = blocks.findIndex((block) => !isHeading(block));
  return said === -1
    ? { lead: text, rest: "" }
    : { lead: wordsOf(blocks.slice(0, said + 1)), rest: wordsOf(blocks.slice(said + 1)) };
}

/** The parts of an answer that hands back work; undefined for any other answer, which is shown as it is. */
export function handBackOf(text: string): HandBack | undefined {
  // The parts are drawn apart, and a link by reference would lose where it leads.
  if (/^\[[^\]]+\]:\s/m.test(text)) {
    return undefined;
  }
  const parts = partsOf(text);
  const end = parts.findLastIndex(({ kind }) => kind !== undefined);
  const lines = parts.flatMap(({ kind, blocks }) => {
    const said = blocks.join("\n\n");
    return kind === undefined ? [] : kind === "checked" ? apart(said) : [{ kind, text: said }];
  });
  const proof = ORDER.flatMap((kind) => {
    const texts = lines.flatMap((one) => (one.kind === kind && one.text !== "" ? [one.text] : []));
    return texts.length === 0 ? [] : [{ kind, text: started(texts.join("\n\n")) }];
  });
  if (proof.length === 0) {
    return undefined;
  }
  const { asks, others } = asksIn(parts.slice(end + 1));
  return {
    result: [...textOf(parts.slice(0, end)), ...asks].join("\n\n"),
    proof,
    ...(others.length > 0 && {
      rest: {
        text: textOf(others).join("\n\n"),
        names: others.flatMap(({ name }) => (name === undefined ? [] : [name])),
      },
    }),
  };
}
