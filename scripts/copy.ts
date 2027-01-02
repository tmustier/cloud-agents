// npm run copy [-- --check]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { ESTree } from "rolldown/utils";
import { parseSync, Visitor } from "rolldown/utils";

const OUT = "docs/copy.txt";

const SOURCES = [
  "web/*.ts",
  "web/*.tsx",
  "clients/pi-roam/*messages.ts",
  "src/notification-words.ts",
  "src/answered.ts",
  "src/shared-page.ts",
  "src/shared-links.ts",
  "src/sign-in-page.ts",
  "src/logins.ts",
  "src/portals.ts",
  "src/slack.ts",
  "src/cost-alert.ts",
  "src/gmail-senders.ts",
  "src/gmail-sender.ts",
  "src/ask-view.ts",
  "src/chatgpt-limits.ts",
  "src/antigravity/failure.ts",
  "src/antigravity/step-titles.ts",
];

const NOT_COPY =
  /(^|\/)(recorder|outcome-path|letter-html|office|maker-logos|sky-colors)\.ts$|\.test\.tsx?$|\.d\.ts$/;

const NOT_COPY_ATTRIBUTES = new Set([
  "className",
  "class",
  "d",
  "style",
  "viewBox",
  "href",
  "src",
  "id",
  "key",
  "role",
  "type",
  "sandbox",
  "allow",
  "points",
  "transform",
  "fill",
  "stroke",
]);

const HEADER = `Every string of the page, its notifications, Slack and Pi that a person may read, by file.
\`npm run copy\` writes it; \`npm run check\` fails while it is out of date, so that each change to copy shows here.
Words on screen in AGENTS.md says how copy reads: plain, idiomatic English, where software, devices and services
don't hear, tell, want, wait, give up or go silent.
`;

const GUIDE = `Read each new line as a person would on a phone. It should be plain, idiomatic English, with the names other apps use.
Software, devices and services don't hear, tell, want, wait, give up or go silent: "This device is told when…" is
"You'll get a notification here when…", "The server went silent" is "The server stopped responding" (Words on screen in AGENTS.md).`;

// agent-rule (not a user rule): 2027-01-02 — Thomas picked "Thread" as the one name for what the page called an agent, a chat, a conversation and a thread.
const OTHER_NAMES_FOR_A_THREAD =
  /\b(chats?|conversations?)\b|\b(all agents\b|(new|rename|open|share|archive|pin) agent\b)/i;
const NAMES_OF_OTHERS = /\bChat Completions\b/g;

const tidy = (line: string) => line.replaceAll(/\s+/g, " ").trim();

function readsAsProse(line: string): boolean {
  if (/^(Chats?|Conversations?)$/.test(line)) {
    return true;
  }
  if (!/\p{L}{2,}\s+\p{L}/u.test(line)) {
    return false;
  }
  if (/=>|\bconst |;\s|^[A-Z0-9]+( [A-Z0-9]+){3,}$/.test(line)) {
    return false;
  }
  if (/^(SELECT|INSERT|UPDATE|DELETE|CREATE|WITH|WHERE|FROM|AND|OR)\b/.test(line)) {
    return false;
  }
  if (/^[.#]?[a-z-]+(\s+[a-z-]+)*$/.test(line) && !/[A-Z’'.…?!:]/.test(line)) {
    return false;
  }
  return !/^[Mm][\d.-]|^\.[a-z]|^[a-z-]+\(|var\(--|^\S+\s*\{/.test(line);
}

/** The text of an element whose children are only text and expressions, such as `<b>Save {name}</b>`. */
function inlineText(element: ESTree.JSXElement): string | undefined {
  const parts: Array<string> = [];
  for (const child of element.children) {
    if (child.type === "JSXText") {
      parts.push(child.value);
    } else if (child.type === "JSXExpressionContainer") {
      parts.push("…");
    } else {
      return undefined;
    }
  }
  return parts.join("");
}

function elementText(element: ESTree.JSXElement | ESTree.JSXFragment): string | undefined {
  if (!element.children.some((child) => child.type === "JSXText" && /\p{L}/u.test(child.value))) {
    return undefined;
  }
  const parts = element.children.map((child) => {
    if (child.type === "JSXText") {
      return child.value;
    }
    if (child.type === "JSXElement") {
      return inlineText(child) ?? "…";
    }
    return child.type === "JSXExpressionContainer" ? "…" : "";
  });
  return parts.join("");
}

type Span = { start: number; end: number };

const within = (spans: Array<Span>, { start }: Span) =>
  spans.some((span) => start >= span.start && start < span.end);

export function copyIn(path: string): Array<string> {
  const { program } = parseSync(path, readFileSync(path, "utf8"), {
    lang: path.endsWith("x") ? "tsx" : "ts",
  });
  const skipped: Array<Span> = [];
  const inline: Array<Span> = [];
  const found = new Set<string>();
  const keep = (node: Span, line: string) => {
    const tidied = tidy(line);
    if (!within(skipped, node) && readsAsProse(tidied)) {
      found.add(tidied);
    }
  };
  const take = (node: ESTree.JSXElement | ESTree.JSXFragment) => {
    const line = elementText(node);
    if (line === undefined) {
      return;
    }
    for (const child of node.children) {
      if (child.type === "JSXElement" && inlineText(child) !== undefined) {
        inline.push(child);
      }
    }
    if (!within(inline, node)) {
      keep(node, line);
    }
  };
  new Visitor({
    ImportDeclaration: (node) => skipped.push(node),
    ExportAllDeclaration: (node) => skipped.push(node),
    JSXAttribute: (node) => {
      if (node.name.type === "JSXIdentifier" && NOT_COPY_ATTRIBUTES.has(node.name.name)) {
        skipped.push(node);
      }
    },
    JSXElement: take,
    JSXFragment: take,
    Literal: (node) => {
      if (typeof node.value === "string") {
        keep(node, node.value);
      }
    },
    TemplateLiteral: (node) =>
      keep(node, node.quasis.map((quasi) => quasi.value.cooked ?? "").join("…")),
  }).visit(program);
  return [...found].toSorted((a, b) => a.localeCompare(b, "en"));
}

export function copyNow(): string {
  const files = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", ...SOURCES],
    {
      encoding: "utf8",
    },
  )
    .split("\n")
    .filter((path) => path !== "" && existsSync(path) && !NOT_COPY.test(path))
    .toSorted();
  const parts = files.flatMap((path) => {
    const lines = copyIn(path);
    return lines.length === 0 ? [] : [`\n## ${path}\n\n${lines.join("\n")}\n`];
  });
  return `${HEADER}${parts.join("")}`;
}

function linesByFile(copy: string): Map<string, Set<string>> {
  const byFile = new Map<string, Set<string>>();
  let file = "";
  for (const line of copy.split("\n")) {
    if (line.startsWith("## ")) {
      file = line.slice(3);
    } else if (line !== "" && file !== "") {
      byFile.set(file, (byFile.get(file) ?? new Set()).add(line));
    }
  }
  return byFile;
}

/** What changed between two copies, file by file: `-` for a line that went, `+` for one that came. */
export function copyChanges(before: string, after: string): string {
  const was = linesByFile(before);
  const is = linesByFile(after);
  return [...new Set([...was.keys(), ...is.keys()])]
    .flatMap((file) => {
      const old = was.get(file) ?? new Set<string>();
      const now = is.get(file) ?? new Set<string>();
      const lines = [
        ...[...old].flatMap((line) => (now.has(line) ? [] : [`  - ${line}`])),
        ...[...now].flatMap((line) => (old.has(line) ? [] : [`  + ${line}`])),
      ];
      return lines.length === 0 ? [] : [`${file}\n${lines.join("\n")}`];
    })
    .join("\n");
}

/** The lines that call a thread something else, each with its file. */
export function otherNamesForAThread(copy: string): Array<string> {
  return [...linesByFile(copy)].flatMap(([file, lines]) =>
    [...lines].flatMap((line) =>
      OTHER_NAMES_FOR_A_THREAD.test(line.replaceAll(NAMES_OF_OTHERS, ""))
        ? [`${file}: ${line}`]
        : [],
    ),
  );
}

if (import.meta.main) {
  const now = copyNow();
  const misnamed = otherNamesForAThread(now);
  if (misnamed.length > 0) {
    process.stderr.write(
      `These lines name a thread in another way. What people open, share and write in is a thread; the agent is who works in it (Words on screen in AGENTS.md):\n${misnamed.join("\n")}\n`,
    );
    process.exit(1);
  }
  const kept = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
  const changed = copyChanges(kept, now);
  if (!process.argv.includes("--check")) {
    writeFileSync(OUT, now);
    process.stdout.write(
      changed === "" ? `${OUT} is up to date.\n` : `${OUT} now has:\n${changed}\n\n${GUIDE}\n`,
    );
  } else if (kept !== now) {
    process.stderr.write(
      `Copy changed, and ${OUT} doesn't show it yet:\n${changed}\n\n${GUIDE}\nThen run npm run copy, which writes ${OUT}.\n`,
    );
    process.exit(1);
  }
}
