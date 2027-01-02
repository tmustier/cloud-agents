import { HEAD, plain, words } from "../clients/pi-roam/shared/letter.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { reasonIn } from "./call-reason.ts";
import { editsIn, HOW_OWNER_DECIDES } from "./how-owner-decides.ts";
import type { Edit } from "./how-owner-decides.ts";
import { isJsonObject, parseJsonObject } from "./parse.ts";
import { siteOf } from "./typed-secrets.ts";

export type AskView = {
  title: string;
  why?: string;
  fields: ReadonlyArray<{ name: string; value: string }>;
  body?: string;
  /** `body` as Markdown, for where that is drawn. */
  rich?: string;
  quoted?: string;
  says?: string;
  warning?: string;
  note?: string;
  url?: string;
};

export const isAskView = (value: unknown): value is AskView =>
  isJsonObject(value) &&
  typeof value["title"] === "string" &&
  Array.isArray(value["fields"]) &&
  value["fields"].every(
    (field) =>
      isJsonObject(field) &&
      typeof field["name"] === "string" &&
      typeof field["value"] === "string",
  );

export const DRAFT_IDS: ReadonlyArray<string> = ["draft_id", "draftId"];
const KNOWN_BY_MAIL = new Set([
  "htmlBody",
  "forwardText",
  "messageId",
  "replyToMessageId",
  "replyAll",
]);
const SAID = new Set([...HEAD.map(([key]) => key), "body"]);

function bodyOf(letter: JsonObject): string | undefined {
  const text = letter["body"] ?? letter["forwardText"];
  const html = letter["htmlBody"];
  if (typeof html === "string" && html !== "") {
    return plain(html);
  }
  return text === undefined
    ? undefined
    : letter["mail"] === "gmail"
      ? words(text)
      : plain(words(text));
}

function sizeOf(bytes: number): string {
  if (bytes < 1000) {
    return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  }
  const [size, unit] = bytes < 999_500 ? [bytes / 1000, "KB"] : [bytes / 1_000_000, "MB"];
  return `${size < 10 ? size.toFixed(1).replace(/\.0$/, "") : Math.round(size)} ${unit}`;
}

function attachmentList(value: JsonObject[string]): string {
  return (Array.isArray(value) ? value : [value])
    .map((file) => {
      const info = isJsonObject(file) ? file : {};
      const name =
        info["filename"] ?? info["name"] ?? (typeof file === "string" ? file : "Unnamed file");
      const size = info["sizeBytes"] ?? info["size_bytes"] ?? info["size"];
      const bytes =
        size === undefined || size === null || size === ""
          ? false
          : /^\d+$/.test(words(size))
            ? sizeOf(Number(size))
            : words(size);
      return [words(name), bytes, info["inline"] === true && "inline"].filter(Boolean).join(" · ");
    })
    .join("\n");
}

function mailFields(draft: JsonObject | undefined, args: JsonObject) {
  if (draft?.["mail"] === undefined) {
    return [];
  }
  const fields: Array<{ name: string; value: string }> = [];
  const add = (name: string, value: JsonObject[string] | undefined) => {
    if (value !== undefined && words(value) !== "") {
      fields.push({ name, value: words(value) });
    }
  };
  if (draft["from"] === undefined) {
    add("Connection", draft["connection"]);
  }
  if (args["acting_email"] === undefined && draft["from"] !== draft["acting_email"]) {
    add("Account", draft["acting_email"]);
  }
  if (draft["hasUnnamedFiles"] === true) {
    add("Attached", "Files that Gmail doesn’t name here");
  }
  if (draft["attachmentIds"] !== undefined) {
    add("Attachment IDs", attachmentList(draft["attachmentIds"]));
  }
  const text = args["body"] ?? args["forwardText"] ?? draft["body"];
  const html = args["htmlBody"] ?? draft["htmlBody"];
  if (typeof html === "string" && html && text !== plain(html)) {
    add("Plain text alternative", text);
  }
  const original = draft["forwarded"];
  if (isJsonObject(original)) {
    add("Forwarded from", original["sender"]);
    add("Originally to", original["toRecipients"]);
    add("Original Cc", original["ccRecipients"]);
    add("Sent", original["date"]);
    if (original["attachments"] !== undefined) {
      add("Forwarded attachments", attachmentList(original["attachments"]));
    }
    if (original["attachmentIds"] !== undefined) {
      add("Forwarded attachment IDs", attachmentList(original["attachmentIds"]));
    }
    if (
      typeof original["htmlBody"] === "string" &&
      original["htmlBody"] !== "" &&
      plain(original["htmlBody"]) !== original["plaintextBody"]
    ) {
      add("Forwarded plain text", original["plaintextBody"]);
    }
  }
  return fields;
}

function quotedBody(letter: JsonObject): string {
  const original = letter["forwarded"];
  const quoted = letter["quoted_content"] ?? letter["quoted_body"];
  return [
    ...(isJsonObject(original)
      ? [
          "Forwarded message:",
          bodyOf({ ...original, mail: "gmail", body: original["plaintextBody"] ?? "" }),
        ]
      : []),
    ...(quoted === undefined ? [] : [plain(words(quoted))]),
  ]
    .filter(Boolean)
    .join("\n\n");
}

const completeBody = (letter: JsonObject): string =>
  [bodyOf(letter), quotedBody(letter)].filter(Boolean).join("\n\n");

export function askView(tool: string, said: JsonObject, draft?: JsonObject): AskView {
  if (tool === "type_secret") {
    return typing(said);
  }
  const { reason, rest: args } = reasonIn(said);
  const view = viewOfCall(tool, args, draft);
  return reason === undefined ? view : { ...view, why: reason };
}

const changes = (
  edits: ReadonlyArray<Edit>,
  label: (name: string) => string,
  kept: (text: string) => string,
  gone: (text: string) => string,
): string =>
  edits
    .map(({ old, new: added }) =>
      old === undefined
        ? `${label("Add")}${kept(added ?? "")}`
        : added === undefined
          ? `${label("Remove")}${gone(old.trim())}`
          : `${label("Replace")}${gone(old.trim())}\n\n${label("With")}${kept(added)}`,
    )
    .join("\n\n");

/** Markdown as it reads where nothing draws it: bold and italic without their marks, list items with a bullet. */
export const unmarked = (markdown: string): string =>
  markdown
    .replaceAll(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, "$2")
    .replaceAll(/(?<![\w*])\*(?=[^\s*])([^\n*]*?[^\s*])\*(?![\w*])/g, "$1")
    .replaceAll(/^(\s*)[-*+] (?=\S)/gm, "$1• ");

/** Each change to the text about how the owner decides, as it would be made. */
export const editsText = (edits: ReadonlyArray<Edit>): string =>
  changes(edits, (name) => `${name}:\n`, unmarked, unmarked);

const editsMarkdown = (edits: ReadonlyArray<Edit>): string =>
  changes(
    edits,
    (name) => `**${name}**\n\n`,
    (text) => text,
    (text) => text.replaceAll(/^/gm, "> "),
  );

function viewOfCall(tool: string, args: JsonObject, draft?: JsonObject): AskView {
  if (tool === "keep_secret") {
    return keeping(args);
  }
  if (tool === HOW_OWNER_DECIDES) {
    const edits = editsIn(args);
    return {
      title: "Change what agents read about how you decide?",
      fields: [],
      ...(Array.isArray(edits) && { body: editsText(edits), rich: editsMarkdown(edits) }),
    };
  }
  if (tool === "agent_start" && typeof args["target"] === "string") {
    const fields: Array<{ name: string; value: string }> = [
      { name: "Target", value: args["target"] },
    ];
    if (typeof args["name"] === "string" && args["name"] !== "") {
      fields.push({ name: "Name", value: args["name"] });
    }
    if (typeof args["cwd"] === "string" && args["cwd"] !== "") {
      fields.push({ name: "Folder", value: args["cwd"] });
    }
    return {
      title: `Start an agent on ${args["target"]}?`,
      fields,
      ...(typeof args["task"] === "string" && { body: args["task"] }),
    };
  }
  const [service, name] = tool.includes("__") ? tool.split("__", 2) : [undefined, tool];
  const isSending = /^send_(draft|e?mail|message)$/.test(name ?? "");
  const letter: JsonObject = {
    ...draft,
    ...args,
    ...(draft?.["attachmentInfo"] !== undefined && { attachments: draft["attachmentInfo"] }),
    ...(draft?.["mail"] === "gmail" && draft["to"] !== undefined && { to: draft["to"] }),
    ...(draft?.["mail"] === "gmail" && draft["cc"] !== undefined && { cc: draft["cc"] }),
  };
  const isLetter =
    draft?.["mail"] !== undefined || (letter["to"] !== undefined && letter["body"] !== undefined);
  const isSeen = draft?.["body"] !== undefined;
  const isUnseen = DRAFT_IDS.some((key) => args[key] !== undefined) && !isSeen;
  const asked = isJsonObject(draft?.["question"]) ? draft["question"] : {};
  const message = typeof asked["message"] === "string" ? asked["message"] : "";
  const others = Object.entries(args).filter(
    ([key]) =>
      !(isLetter && SAID.has(key)) &&
      !(isSeen && DRAFT_IDS.includes(key)) &&
      !(draft?.["mail"] !== undefined && KNOWN_BY_MAIL.has(key)),
  );
  const title = isSending
    ? name === "send_message" && draft?.["mail"] === undefined
      ? "Send this message?"
      : "Send this email?"
    : draft?.["mail"] !== undefined && name === "reply"
      ? "Send this reply?"
      : draft?.["mail"] !== undefined && name === "forward"
        ? "Forward this email?"
        : `${sentence(name ?? tool)}${service === undefined ? "" : ` in ${sentence(service)}`}?`;
  const view: AskView = {
    title,
    fields: [
      ...(isLetter ? HEAD : []).flatMap(([key, label]) => {
        const value =
          letter[key] === undefined
            ? ""
            : key === "attachments" && draft?.["mail"] !== undefined
              ? attachmentList(letter[key])
              : words(letter[key]);
        return value === "" ? [] : [{ name: label, value }];
      }),
      ...mailFields(draft, args),
      ...others.map(([key, value]) => ({ name: sentence(key), value: readable(value) })),
      ...(typeof asked["answers"] === "string" &&
      asked["answers"] !== "" &&
      !(isLetter && GMAIL_ONCE.test(asked["answers"]))
        ? [{ name: `${sentence(service ?? "The service")} asks`, value: asked["answers"] }]
        : []),
    ],
  };
  if (isLetter) {
    view.body = completeBody(letter);
    const quoted = quotedBody(letter);
    if (quoted !== "") {
      view.quoted = quoted;
    }
  }
  const says = addedTo(message, args, draft);
  if (says !== "") {
    view.says = says;
    view.body = [says, view.body].filter((part) => part !== undefined).join("\n\n");
  } else if (asked["revised"] === true) {
    view.warning = "The email changed after your approval. This is the new version.";
  } else if (isUnseen) {
    view.warning =
      "The text of this draft can’t be shown here. Read it in your drafts before you approve.";
  }
  if (isRelinked(args, draft)) {
    view.note = RELINKED;
  }
  if (typeof draft?.["open_url"] === "string" && /^https:\/\//.test(draft["open_url"])) {
    view.url = draft["open_url"];
  }
  return view;
}

const GMAIL_ONCE =
  /^Allow cloud-agents to use \w+ for (?:this recipient|these recipients)\? Allow once$/;

const GMAIL_NOTE = /\n\n\*(Note: [^\n]*)\*$/;
const KNOWN_NOTE =
  /^Note: This preview shows full links for your review\.(?: The email will use clickable text\.)?$/;

// Gmail breaks addresses and links for display and escapes Markdown punctuation.
const shown = (value: string) =>
  value
    .replaceAll("＠", "@")
    .replaceAll(".\u2060", ".")
    .replaceAll(/\\([+*_`[\]()!#.-])/g, "$1");
// It also straightens curly quotes there; the email goes out with its own.
const straight = (value: string) => value.replaceAll(/[‘’]/g, "'").replaceAll(/[“”]/g, '"');
const listed = (value: string) =>
  straight(value)
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .toSorted()
    .join("\n");

const fileNames = (files: JsonObject[string] | undefined): string =>
  (Array.isArray(files) ? files : [])
    .map((file) => straight(words((isJsonObject(file) ? file["filename"] : file) ?? "")))
    .toSorted()
    .join("\n");

export function addedTo(message: string, args: JsonObject, draft?: JsonObject): string {
  const letter = { ...draft, ...args };
  const [, headings, text] =
    /^([\s\S]*?)^Body:[^\S\n]*\n([\s\S]*)$/m.exec(message.replaceAll("\r\n", "\n")) ?? [];
  if (
    headings === undefined ||
    text === undefined ||
    (bodyOf(letter) === undefined && !isJsonObject(letter["forwarded"]))
  ) {
    return message;
  }
  const people = (key: string) => listed(words(letter[key] ?? ""));
  const onCard = new Map([
    ["From", people("from")],
    ["To", people("to")],
    ["Cc", people("cc")],
    ["Bcc", people("bcc")],
    ["Subject", words(letter["subject"] ?? "")],
    ["Attachments", fileNames(letter["attachments"])],
  ]);
  const seen = new Set<string>();
  const added = headings.split("\n").filter((line) => {
    const [, name = "", value = ""] = /^(\w+): ?(.*?)(?: {2})?$/.exec(line) ?? [];
    const own = onCard.get(name);
    if (own === undefined || seen.has(name)) {
      return line.trim() !== "";
    }
    seen.add(name);
    return name === "Subject"
      ? ![value, shown(value)].some((subject) => straight(subject) === straight(own))
      : listed(shown(value)) !== own;
  });
  for (const name of ["To", "Cc", "Bcc"]) {
    // Gmail finds a reply's addresses itself, so a reply names them only if the call did.
    const isFound = args["messageId"] !== undefined && args[name.toLowerCase()] === undefined;
    if (!seen.has(name) && !isFound && onCard.get(name) !== "") {
      added.push(`Missing ${name}: ${words(letter[name.toLowerCase()] ?? "")}`);
    }
  }
  const note = GMAIL_NOTE.exec(text)?.[1];
  if (note !== undefined && !KNOWN_NOTE.test(note)) {
    added.push(note);
  }
  return added.join("\n").trim();
}

const TO_WHOM = new Map([
  ["Send this email?", "Send"],
  ["Send this message?", "Send"],
  ["Send this reply?", "Reply"],
  ["Forward this email?", "Forward"],
]);

const peopleIn = (list: string): Array<string> =>
  (list.match(/(?:"[^"]*"|[^,])+/g) ?? []).flatMap((one) => {
    const name = /^\s*"?([^"<]*?)"?\s*<[^>]*>\s*$/.exec(one)?.[1] ?? "";
    const shown = name === "" ? one.replaceAll(/[<>\s]/g, "") : name;
    return shown === "" ? [] : [shown];
  });

export function askLine({ title, fields }: AskView): string {
  const valueOf = (label: string) => fields.find(({ name }) => name === label)?.value;
  const verb = TO_WHOM.get(title);
  const [first, ...others] = peopleIn(valueOf("To") ?? "");
  if (verb === undefined || first === undefined) {
    return title;
  }
  const whom = others.length === 0 ? first : `${first} and ${others.length} more`;
  return [`${verb} to ${whom}?`, valueOf("Subject") ?? ""].join(" ").trim();
}

export function askLines({ fields, body, note, warning }: AskView): string {
  return [
    ...fields.map(({ name, value }) => `${name}: ${value}`),
    ...(body === undefined ? [] : ["", body]),
    ...(note === undefined ? [] : ["", note]),
    ...(warning === undefined ? [] : ["", warning]),
  ]
    .join("\n")
    .trim();
}

const GOOGLE_LINK =
  /https:\/\/www\.google\.com\/url\?q=([^\s"'<>&]+)&(?:amp;)?source=gmail&(?:amp;)?ust=\d+&(?:amp;)?sa=E/g;

/**
 * Gmail's MCP server rewrites every link to go through Google's redirect page; this puts back where each leads. It also
 * turns an address without a scheme into a link, which stays plain where `written` has it plain.
 */
export function trueLinks(text: string, isHtml: boolean, written = ""): string {
  return text.replaceAll(GOOGLE_LINK, (saved, wrapped: string, at: number) => {
    try {
      const whole = decodeURIComponent(wrapped);
      const bare = whole.replace(/^http:\/\//, "");
      const isText = !/["']/.test(text.charAt(at - 1));
      const link = isText && !written.includes(whole) && written.includes(bare) ? bare : whole;
      return isHtml
        ? link
            .replaceAll("&", "&amp;")
            .replaceAll('"', "&quot;")
            .replaceAll("'", "&#39;")
            .replaceAll("<", "&lt;")
        : link;
    } catch {
      return saved;
    }
  });
}

// agent-default (not a user rule): 2026-12-29 — Google links bare addresses too, and these endings cover the usual ones.
const LINK =
  /https?:\/\/|(?<![@\w.-])(?:www\.[\w-]+\.\w|(?:[\w-]+\.)+(?:com|org|net|io|ai|app|dev|co|uk|fr|de|eu)\b)/i;

export const RELINKED =
  "Google’s Gmail connection sends each link as a longer google.com/url link, which may first show a “Redirect Notice”. This card shows where the links lead.";

// Whether Gmail sends its rewritten links instead of those on the card: https://github.com/google/mcp/issues/69. A draft
// written in Gmail itself keeps its own links.
export function isRelinked(args: JsonObject, draft?: JsonObject, written?: string): boolean {
  if (draft?.["mail"] !== "gmail" || draft["isOwnSend"] === true) {
    return false;
  }
  if (written === undefined && typeof args["draftId"] === "string") {
    return draft["relinked"] === true;
  }
  const texts =
    written === undefined ? [args["htmlBody"], args["body"], args["forwardText"]] : [written];
  return texts.some((text) => typeof text === "string" && LINK.test(text));
}

export function gmailDraft(result: string): JsonObject | undefined {
  let said: JsonObject;
  try {
    said = parseJsonObject(result);
  } catch {
    return undefined;
  }
  const {
    id,
    plaintextBody,
    subject,
    sender,
    viewUrl,
    toRecipients,
    ccRecipients,
    bccRecipients,
    ...fields
  } = said;
  if (
    typeof id !== "string" ||
    (typeof plaintextBody !== "string" && typeof fields["htmlBody"] !== "string")
  ) {
    return undefined;
  }
  const { htmlBody } = fields;
  const isSavedAnew = [htmlBody, plaintextBody].some(
    (text) => typeof text === "string" && trueLinks(text, false) !== text,
  );
  return {
    ...fields,
    ...(isSavedAnew && { relinked: true }),
    ...(typeof htmlBody === "string" && { htmlBody: trueLinks(htmlBody, true) }),
    draft_id: id,
    body: typeof plaintextBody === "string" ? trueLinks(plaintextBody, false) : "",
    to: toRecipients ?? [],
    cc: ccRecipients ?? [],
    bcc: bccRecipients ?? [],
    subject: subject ?? "",
    ...(sender !== undefined && { from: sender }),
    ...(viewUrl !== undefined && { open_url: viewUrl }),
  };
}

export const draftIn = (result: string, id: string): JsonObject | undefined =>
  draftsIn(result).find((draft) => draft["draft_id"] === id);

/** The drafts of emails that a connector's result has whole. */
export function draftsIn(result: string): Array<JsonObject> {
  const found: Array<JsonObject> = [];
  const look = (value: JsonObject[string]): void => {
    if (typeof value !== "object" || value === null) {
      return;
    }
    if (
      isJsonObject(value) &&
      typeof value["draft_id"] === "string" &&
      value["body"] !== undefined
    ) {
      found.push(value);
      return;
    }
    for (const inner of Object.values(value)) {
      look(inner);
    }
  };
  try {
    look(parseJsonObject(result));
  } catch {
    return [];
  }
  return found;
}

function typing({ secret, site, reason, part, ...others }: JsonObject): AskView {
  const what = `${words(secret ?? "a secret")}${part === undefined ? "" : ` (${words(part)})`}`;
  const rawSite = words(site ?? "a page");
  const normalizedSite = typeof site === "string" ? (siteOf(site) ?? rawSite) : rawSite;
  return {
    title: `Type ${what} into ${normalizedSite}?`,
    fields: Object.entries(others).map(([key, value]) => ({
      name: sentence(key),
      value: readable(value),
    })),
    ...(reason !== undefined && { body: words(reason) }),
  };
}

function keeping({ site, name, kind, hosts, app, press, label }: JsonObject): AskView {
  const rawSite = words(site ?? "a page");
  const normalizedSite = typeof site === "string" ? (siteOf(site) ?? rawSite) : rawSite;
  const appObj = isJsonObject(app) ? app : undefined;
  const target =
    appObj !== undefined
      ? `app for ${words(appObj["connector"] ?? "")} (${words(appObj["for"] ?? "")})`
      : `secret ${words(name ?? "")}`;
  const fields: Array<{ name: string; value: string }> = [
    { name: "Site", value: normalizedSite },
    ...(label !== undefined ? [{ name: "Label", value: words(label) }] : []),
    ...(press !== undefined ? [{ name: "Button", value: words(press) }] : []),
    ...(kind !== undefined ? [{ name: "Kind", value: words(kind) }] : []),
    ...(hosts !== undefined ? [{ name: "Hosts", value: words(hosts) }] : []),
  ];
  return {
    title: `Keep ${target} from ${normalizedSite}?`,
    fields,
  };
}

const isNested = (value: JsonObject[string]): value is JsonObject | Array<JsonObject[string]> =>
  typeof value === "object" && value !== null && /^[[{]/.test(words(value));

/** A value of any shape as lines a person reads: text as it is, with its own line breaks, and names instead of JSON. */
export function readable(value: JsonObject[string]): string {
  if (!isNested(value)) {
    return words(value);
  }
  if (Array.isArray(value)) {
    const items = value.map(readable);
    return items.join(items.some((one) => one.includes("\n")) ? "\n\n" : "\n");
  }
  return Object.entries(value)
    .map(([key, inner]) => {
      const said = readable(inner);
      return isNested(inner) || said.includes("\n")
        ? `${sentence(key)}:\n${said.replaceAll(/^(?=.)/gm, "  ")}`
        : `${sentence(key)}: ${said}`;
    })
    .join("\n");
}

function sentence(name: string): string {
  const said = name.replaceAll(/[_-]+/g, " ").trim();
  return said.charAt(0).toUpperCase() + said.slice(1);
}
