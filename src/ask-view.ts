import { HEAD, plain, words } from "../clients/pi-roam/letter.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "./parse.ts";

/** What a call that waits for a yes would do, in the words and the order a person decides by. */
export type AskView = {
  /** The question a yes answers. */
  title: string;
  fields: ReadonlyArray<{ name: string; value: string }>;
  /** What would be sent, as plain text. */
  body?: string;
  /** The end of `body` that nobody writes here: what is forwarded or answered. */
  quoted?: string;
  /** What the service itself asks, also in `body`, when the rest of the view doesn't already say it. */
  says?: string;
  /** What this view can't show, and so what to look at first. */
  warning?: string;
  /** Where to read it in the service's own page. */
  url?: string;
};

/** The names services give the argument that says which saved draft to send. */
export const DRAFT_IDS: ReadonlyArray<string> = ["draft_id", "draftId"];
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

function attachmentList(value: JsonObject[string]): string {
  return (Array.isArray(value) ? value : [value])
    .map((file) => {
      const info = isJsonObject(file) ? file : {};
      const name =
        info["filename"] ?? info["name"] ?? (typeof file === "string" ? file : "Unnamed file");
      const size = info["sizeBytes"] ?? info["size_bytes"] ?? info["size"];
      const bytes =
        size === undefined || size === null || size === ""
          ? "size unknown"
          : /^\d+$/.test(words(size))
            ? `${words(size)} ${Number(size) === 1 ? "byte" : "bytes"}`
            : words(size);
      const content = info["contentId"];
      // agent-default (not a user rule): 2026-12-29 — the card shows a short version label; the approval covers the whole attachment.
      const version =
        typeof content === "string" ? content.slice(0, 8) : (info["id"] ?? info["attachmentId"]);
      const details = [
        words(name),
        bytes,
        info["inline"] === true && "inline",
        "contents not shown",
      ];
      if (version) {
        details.push(`ref ${words(version)}`);
      }
      return details.filter(Boolean).join(" · ");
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

/**
 * `args` is all the call says; `draft` is the saved draft it names, as the service last returned it. Every argument is
 * shown, known or not.
 */
export function askView(tool: string, args: JsonObject, draft?: JsonObject): AskView {
  if (tool === "type_secret") {
    return typing(args);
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
      !(draft?.["mail"] !== undefined && ["htmlBody", "forwardText"].includes(key)),
  );
  const title = isSending
    ? name === "send_message"
      ? "Send this message?"
      : "Send this email?"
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
      ...others.map(([key, value]) => ({ name: sentence(key), value: words(value) })),
      ...(typeof asked["answers"] === "string" &&
      asked["answers"] !== "" &&
      !(GMAIL_ONCE.test(asked["answers"]) && isSaidByCard(message, args, draft))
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
  if (message !== "" && !isSaidByCard(message, args, draft)) {
    view.says = message;
    view.body =
      draft?.["mail"] !== undefined && view.body !== undefined
        ? `${sentence(service ?? "The service")} says:\n${message}\n\nOriginally requested:\n${view.body}`
        : [message, view.body].filter((part) => part !== undefined).join("\n\n");
  } else if (asked["revised"] === true) {
    view.warning = "The email changed after your approval. This is the new version.";
  } else if (isUnseen) {
    view.warning =
      "The text of this draft can’t be shown here. Read it in your drafts before you approve.";
  }
  if (typeof draft?.["open_url"] === "string" && /^https:\/\//.test(draft["open_url"])) {
    view.url = draft["open_url"];
  }
  return view;
}

/** What a card with the email on it asks by itself. */
const GMAIL_ONCE =
  /^Allow cloud-agents to use \w+ for (?:this recipient|these recipients)\? Allow once$/;

const GMAIL_NOTE =
  /\n\n\*Note: This preview shows full links for your review\.(?: The email will use clickable text\.)?\*$/;

// Gmail breaks addresses and links for display and escapes Markdown punctuation.
const shown = (value: string) =>
  value
    .replaceAll("＠", "@")
    .replaceAll(".\u2060", ".")
    .replaceAll(/\\([+*_`[\]()!#.-])/g, "$1");
const listed = (value: string) =>
  value === ""
    ? []
    : value
        .split(/[,;]/)
        .map((part) => part.trim())
        .toSorted();
const same = (preview: string, original: string) =>
  preview === original || shown(preview) === original;

/** Gmail lays an HTML letter out its own way, with Markdown's marks: only the characters that say something are left. */
const said = (value: string) =>
  shown(value)
    .replaceAll(/^\s*\d+[.)]\s+/gm, "")
    .replaceAll(/[\s*_#>|[\]()•\\~=+-]/g, "");

const fileNames = (files: JsonObject[string] | undefined): string =>
  (Array.isArray(files) ? files : [])
    .map((file) => words((isJsonObject(file) ? file["filename"] : file) ?? ""))
    .toSorted()
    .join("\n");

/** Whether the confirmation shows the same letter, not just a substring of it. */
export function isSaidByCard(message: string, args: JsonObject, draft?: JsonObject): boolean {
  const letter = { ...draft, ...args };
  const [, headings, text] =
    /^([\s\S]*?)^Body:[^\S\n]*\n([\s\S]*)$/m.exec(message.replaceAll("\r\n", "\n")) ?? [];
  if (
    headings === undefined ||
    text === undefined ||
    (bodyOf(letter) === undefined && !isJsonObject(letter["forwarded"]))
  ) {
    return false;
  }
  const body = completeBody(letter).replaceAll("\r\n", "\n");
  const bare = text.replace(GMAIL_NOTE, "");
  const isHtml = typeof letter["htmlBody"] === "string" && letter["htmlBody"] !== "";
  if (!same(text, body) && !same(bare, body) && !(isHtml && said(bare) === said(body))) {
    return false;
  }
  const seen = new Map<string, string>();
  for (const line of headings.split("\n").filter((line) => line.trim() !== "")) {
    const [, name, value] =
      /^(From|To|Cc|Bcc|Subject|Attachments): ?(.*?)(?:  )?$/.exec(line) ?? [];
    if (name === undefined || value === undefined || seen.has(name)) {
      return false;
    }
    seen.set(name, value);
  }
  if (!same(seen.get("Subject") ?? "", words(letter["subject"] ?? ""))) {
    return false;
  }
  if (
    seen.has("Attachments") &&
    listed(shown(seen.get("Attachments") ?? "")).join("\n") !== fileNames(letter["attachments"])
  ) {
    return false;
  }
  return (
    ["To", "Cc", "Bcc"].some((key) => seen.get(key)) &&
    ["To", "Cc", "Bcc", "From"].every((key) => {
      if (key === "From" && !seen.has(key)) {
        return true;
      }
      const addresses = listed(words(letter[key.toLowerCase()] ?? ""));
      const actual = listed(shown(seen.get(key) ?? ""));
      return (
        addresses.length === actual.length && addresses.every((address, i) => address === actual[i])
      );
    })
  );
}

/** `view` as plain lines, for where there is no page. */
export function askLines({ fields, body, warning }: AskView): string {
  return [
    ...fields.map(({ name, value }) => `${name}: ${value}`),
    ...(body === undefined ? [] : ["", body]),
    ...(warning === undefined ? [] : ["", warning]),
  ]
    .join("\n")
    .trim();
}

/** Gmail's own `get_draft` answer, under the names the other services use. */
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
  return {
    ...fields,
    draft_id: id,
    body: plaintextBody ?? "",
    to: toRecipients ?? [],
    cc: ccRecipients ?? [],
    bcc: bccRecipients ?? [],
    subject: subject ?? "",
    ...(sender !== undefined && { from: sender }),
    ...(viewUrl !== undefined && { open_url: viewUrl }),
  };
}

/** The draft `id` in what a service returned, however deep. */
export function draftIn(result: string, id: string): JsonObject | undefined {
  let found: JsonObject | undefined;
  const look = (value: JsonObject[string]): void => {
    if (found !== undefined || typeof value !== "object" || value === null) {
      return;
    }
    if (isJsonObject(value) && value["draft_id"] === id && value["body"] !== undefined) {
      found = value;
      return;
    }
    for (const inner of Object.values(value)) {
      look(inner);
    }
  };
  try {
    look(parseJsonObject(result));
  } catch {
    return undefined;
  }
  return found;
}

function typing({ secret, site, reason, part, ...others }: JsonObject): AskView {
  const what = `${words(secret ?? "a secret")}${part === undefined ? "" : ` (${words(part)})`}`;
  return {
    title: `Type ${what} into ${words(site ?? "a page")}?`,
    fields: Object.entries(others).map(([key, value]) => ({
      name: sentence(key),
      value: words(value),
    })),
    ...(reason !== undefined && { body: words(reason) }),
  };
}

function sentence(name: string): string {
  const said = name.replaceAll(/[_-]+/g, " ").trim();
  return said.charAt(0).toUpperCase() + said.slice(1);
}
