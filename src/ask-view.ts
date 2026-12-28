import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "./parse.ts";

/** What a call that waits for a yes would do, in the words and the order a person decides by. */
export type AskView = {
  /** The question a yes answers. */
  title: string;
  fields: ReadonlyArray<{ name: string; value: string }>;
  /** What would be sent, as plain text. */
  body?: string;
  /** What this view can't show, and so what to look at first. */
  warning?: string;
  /** Where to read it in the service's own page. */
  url?: string;
};

const HEAD: ReadonlyArray<readonly [key: string, name: string]> = [
  ["from", "From"],
  ["to", "To"],
  ["cc", "Cc"],
  ["bcc", "Bcc"],
  ["subject", "Subject"],
  ["attachments", "Attached"],
];
/** The names services give the argument that says which saved draft to send. */
export const DRAFT_IDS: ReadonlyArray<string> = ["draft_id", "draftId"];
const SAID = new Set([...HEAD.map(([key]) => key), "body"]);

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
  const letter = { ...draft, ...args };
  const isLetter = letter["to"] !== undefined && letter["body"] !== undefined;
  const isSeen = draft?.["body"] !== undefined;
  const isUnseen = DRAFT_IDS.some((key) => args[key] !== undefined) && !isSeen;
  const asked = isJsonObject(draft?.["question"]) ? draft["question"] : {};
  const message = typeof asked["message"] === "string" ? asked["message"].trim() : "";
  const others = Object.entries(args).filter(
    ([key]) => !(isLetter && SAID.has(key)) && !(isSeen && DRAFT_IDS.includes(key)),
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
        const value = letter[key] === undefined ? "" : words(letter[key]);
        return value === "" ? [] : [{ name: label, value }];
      }),
      ...others.map(([key, value]) => ({ name: sentence(key), value: words(value) })),
      ...(typeof asked["answers"] === "string" && asked["answers"] !== ""
        ? [{ name: `${sentence(service ?? "The service")} asks`, value: asked["answers"] }]
        : []),
    ],
  };
  if (isLetter) {
    view.body = plain(words(letter["body"] ?? ""));
  }
  if (message !== "" && !repeats(message, view.body)) {
    view.body = [message, view.body].filter((part) => part !== undefined).join("\n\n");
  } else if (isUnseen) {
    view.warning =
      "The text of this draft can’t be shown here. Read it in your drafts before you approve.";
  }
  if (typeof draft?.["open_url"] === "string" && /^https:\/\//.test(draft["open_url"])) {
    view.url = draft["open_url"];
  }
  return view;
}

const flat = (text: string) =>
  text.normalize("NFKC").replaceAll(/[\s\\\u200B-\u200D\u2060\uFEFF]+/g, "");

/** Whether a service's question only says again what the letter says, in which Gmail breaks up addresses and links. */
function repeats(message: string, body: string | undefined): boolean {
  return body !== undefined && body !== "" && flat(message).includes(flat(body));
}

const GMAIL_NOTE = /\s*\*Note: This preview shows full links for your review\.[^*]*\*\s*$/;

const listed = (value: string): string => value.split(/[,;]/).map(flat).toSorted().join(",");

/**
 * Whether a service's question only says again what the card for `args` and `draft` said, so that a yes to the card answers
 * it too. Gmail puts headings above the text. A reply's subject is not in its arguments, but follows from the message
 * they name.
 */
export function isSaidByCard(message: string, args: JsonObject, draft?: JsonObject): boolean {
  const letter = { ...draft, ...args };
  const parts = /^([\s\S]*?)^Body:[^\S\n]*\n([\s\S]*)$/m.exec(message);
  const [, headings, text] = parts ?? [];
  if (headings === undefined || text === undefined || letter["body"] === undefined) {
    return false;
  }
  const lines = headings.split("\n").filter((line) => line.trim() !== "");
  return (
    lines.some((line) => line.startsWith("To:")) &&
    flat(text.replace(GMAIL_NOTE, "")) === flat(plain(words(letter["body"]))) &&
    lines.every((line) => {
      const [, name = "", value = ""] = /^(From|To|Cc|Bcc|Subject):(.*)$/.exec(line) ?? [];
      const said = letter[name.toLowerCase()];
      if (name === "Subject") {
        return said === undefined
          ? args["messageId"] !== undefined
          : flat(value) === flat(words(said));
      }
      return name !== "" && said !== undefined && listed(value) === listed(words(said));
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
  const { id, plaintextBody, subject, sender, viewUrl } = said;
  if (typeof id !== "string" || typeof plaintextBody !== "string") {
    return undefined;
  }
  return {
    draft_id: id,
    body: plaintextBody,
    to: said["toRecipients"] ?? [],
    cc: said["ccRecipients"] ?? [],
    bcc: said["bccRecipients"] ?? [],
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

/** Text as it is, people by their addresses, and anything else as JSON. */
function words(value: JsonObject[string]): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value) && value.every((one) => typeof one === "string" || isPerson(one))) {
    return value.map((one) => (typeof one === "string" ? one : person(one))).join(", ");
  }
  if (isPerson(value)) {
    return person(value);
  }
  return typeof value === "object" && value !== null
    ? JSON.stringify(value, null, 2)
    : String(value);
}

const isPerson = (value: JsonObject[string]): value is JsonObject =>
  isJsonObject(value) && typeof value["email"] === "string";

function person(value: JsonObject[string]): string {
  if (!isPerson(value)) {
    return "";
  }
  const { name, email } = value;
  return typeof name === "string" && name !== "" && name !== email
    ? `${name} <${String(email)}>`
    : String(email);
}

const ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["#39", "'"],
  ["nbsp", " "],
]);

/** A tag, but not an address in angle brackets. */
const TAG = /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?\/?>/i;

/** The text of an HTML letter, with where its links lead. Text that holds no HTML stays as it is. */
function plain(html: string): string {
  if (!TAG.test(html)) {
    return html;
  }
  return html
    .replaceAll(
      /<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_link, url: string, text: string) => (text.trim() === url ? url : `${text} (${url})`),
    )
    .replaceAll(/<li\b[^>]*>/gi, "• ")
    .replaceAll(/<br\s*\/?>\s*(?=<\/(?:p|div|li)>)/gi, "")
    .replaceAll(/<\/p>/gi, "\n\n")
    .replaceAll(/<br\s*\/?>|<\/(?:div|li|h\d|tr|blockquote)>/gi, "\n")
    .replaceAll(new RegExp(TAG, "gi"), "")
    .replaceAll(/&(#?\w+);/g, (whole, name: string) => ENTITIES.get(name.toLowerCase()) ?? whole)
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
}
