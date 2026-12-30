import { plain, words } from "../clients/pi-roam/shared/letter.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { DRAFT_IDS } from "./ask-view.ts";
import { isJsonObject } from "./parse.ts";

/** What an owner can write over on the card of an email. Its text is `body` when it is plain, and else `html`. */
export type MailEdit = {
  to?: Array<string>;
  cc?: Array<string>;
  bcc?: Array<string>;
  subject?: string;
  body?: string;
  html?: string;
};

/** The email on a card as its owner finds it. */
export type EditableMail = Required<Pick<MailEdit, "to" | "cc" | "bcc" | "body">> &
  Pick<MailEdit, "subject" | "html">;

const PEOPLE = ["to", "cc", "bcc"] as const;

type JsonValue = JsonObject[string];

/** The address alone, also of "Ada <ada@example.com>"; undefined for what is none. */
function addressOf(text: string): string | undefined {
  const found = (/<([^<>]*)>\s*$/.exec(text)?.[1] ?? text).trim();
  return /^[^@\s<>,;]+@[^@\s<>,;]+$/.test(found) ? found : undefined;
}

const address = (text: string) => addressOf(text) ?? text;

export function splitPeople(text: string): Array<string> {
  const people: Array<string> = [];
  let start = 0;
  for (const match of text.matchAll(/"(?:[^"\\\n]|\\.)*"|[,;\n]/g)) {
    if (!match[0].startsWith('"')) {
      people.push(text.slice(start, match.index).trim());
      start = match.index + 1;
    }
  }
  people.push(text.slice(start).trim());
  return people.filter((one) => one !== "");
}

const peopleIn = (value: JsonValue | undefined): Array<string> => {
  if (value === undefined || value === null) {
    return [];
  }
  return typeof value === "string"
    ? splitPeople(value)
    : (Array.isArray(value) ? value : [value]).map((one) => words(one));
};

const nameOf = (tool: string): string => tool.split("__").at(-1) ?? tool;

const hasItems = (value: JsonValue | undefined) => Array.isArray(value) && value.length > 0;

/** Whether what goes along with the text can only be sent by the service itself. */
const hasFiles = (mail: JsonObject) =>
  hasItems(mail["attachments"]) ||
  hasItems(mail["attachmentIds"]) ||
  /\bcid:/i.test(words(mail["htmlBody"] ?? ""));

const isSaved = (args: JsonObject) => DRAFT_IDS.some((key) => args[key] !== undefined);

/** Whether this is a saved draft whose files an edit would lose: neither service hands them out, and there is no copy. */
export const losesFiles = (args: JsonObject, draft: JsonObject | undefined): boolean =>
  draft?.["mail"] !== undefined &&
  isSaved(args) &&
  draft["keptFiles"] !== true &&
  (draft["hasUnnamedFiles"] === true ||
    hasItems(draft["attachments"]) ||
    hasItems(draft["attachmentIds"]));

const filled = (value: JsonValue | undefined): value is string =>
  typeof value === "string" && value !== "";

/** The email that a card shows, as far as it can be written over there; undefined for what is none, or can't be. */
export function editableMail(
  args: JsonObject,
  draft: JsonObject | undefined,
): EditableMail | undefined {
  const service = draft?.["mail"];
  if (draft === undefined || service === undefined || losesFiles(args, draft)) {
    return undefined;
  }
  const isGmail = service === "gmail";
  // A reply shows the addresses it was resolved to, which stand in the draft.
  const letter = { ...draft, ...args };
  const people = (key: (typeof PEOPLE)[number]) =>
    peopleIn(isGmail ? (draft[key] ?? args[key]) : letter[key]);
  const text = words(letter["forwardText"] ?? letter["body"] ?? "");
  // Superhuman takes one text, which can be either.
  const html = isGmail ? letter["htmlBody"] : text === plain(text) ? undefined : text;
  const original = draft["forwarded"];
  const isFixed = isJsonObject(original) && hasFiles(original);
  return {
    to: people("to"),
    cc: people("cc"),
    bcc: people("bcc"),
    ...(!isFixed && { subject: words(letter["subject"] ?? "") }),
    body: filled(html) ? plain(html) : text,
    ...(filled(html) && { html }),
  };
}

const sameList = (one: ReadonlyArray<string>, other: ReadonlyArray<string>) =>
  one.length === other.length && one.every((item, index) => item === other[index]);

/** What of `edit` differs from the email the card shows. Throws an Error that says what can't be sent. */
export function mailChanges(
  args: JsonObject,
  draft: JsonObject | undefined,
  edit: MailEdit,
): MailEdit | undefined {
  const shown = editableMail(args, draft);
  if (shown === undefined) {
    throw new Error("This one can’t be edited here.");
  }
  const changes: MailEdit = {};
  for (const key of PEOPLE) {
    const wanted = edit[key];
    if (wanted === undefined || sameList(wanted, shown[key])) {
      continue;
    }
    changes[key] = wanted.map((one) => {
      const address = addressOf(one);
      if (address === undefined) {
        throw new Error(`“${one}” is not an email address.`);
      }
      return address;
    });
    if (changes[key].length === 0 && isSaved(args)) {
      throw new Error(`A saved draft can’t lose all of its ${key}. Send it back with the change.`);
    }
  }
  if (PEOPLE.every((key) => (changes[key] ?? shown[key]).length === 0)) {
    throw new Error("Nobody to send it to.");
  }
  if (edit.subject !== undefined && edit.subject.trim() !== (shown.subject ?? "").trim()) {
    if (shown.subject === undefined) {
      throw new Error("The subject of a forward with files can’t be changed here.");
    }
    changes.subject = edit.subject.trim();
  }
  if (edit.html !== undefined) {
    if (edit.html !== shown.html) {
      changes.html = edit.html;
    }
  } else if (edit.body !== undefined && edit.body.trimEnd() !== shown.body.trimEnd()) {
    changes.body = edit.body.trimEnd();
  }
  const isEmptied =
    changes.subject === "" ||
    changes.body === "" ||
    (changes.html !== undefined && plain(changes.html).trim() === "");
  if (isSaved(args) && isEmptied) {
    throw new Error("The subject and the text of a saved draft can’t be empty.");
  }
  return Object.keys(changes).length === 0 ? undefined : changes;
}

/** The words alone, as a service writes HTML its own way. */
const spaced = (text: string) => text.replaceAll(/\s+/g, " ").trim();

/** Whether the email as it now stands is `before` with its owner's `changes`, and nothing else. */
export function isEdited(before: EditableMail, now: EditableMail, changes: MailEdit): boolean {
  const { html, ...others } = changes;
  const wanted = { ...before, ...others, ...(html !== undefined && { body: plain(html) }) };
  return (
    PEOPLE.every((key) => sameList(wanted[key].map(address), now[key].map(address))) &&
    (wanted.subject ?? "").trim() === (now.subject ?? "").trim() &&
    spaced(wanted.body) === spaced(now.body)
  );
}

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** What was forwarded, below `text`, as Gmail writes it. */
function forwarded(text: Pick<MailEdit, "body" | "html">, original: JsonObject): JsonObject {
  const head = [
    "---------- Forwarded message ---------",
    ...(
      [
        ["From", "sender"],
        ["Date", "date"],
        ["Subject", "subject"],
        ["To", "toRecipients"],
        ["Cc", "ccRecipients"],
      ] as const
    ).flatMap(([label, key]) => {
      const value = words(original[key] ?? "");
      return value === "" ? [] : [`${label}: ${value}`];
    }),
  ];
  const { html, body = "" } = text;
  const source = original["htmlBody"];
  if (html === undefined && !filled(source)) {
    return { body: `${body}\n\n${head.join("\n")}\n\n${words(original["plaintextBody"] ?? "")}` };
  }
  const lines = (plainText: string) => escaped(plainText).replaceAll("\n", "<br>");
  const quoted = filled(source) ? source : lines(words(original["plaintextBody"] ?? ""));
  return {
    htmlBody: `${html ?? `<div>${lines(body)}</div>`}<br><div class="gmail_quote">${head.map(escaped).join("<br>")}<br><br>${quoted}</div>`,
  };
}

/** A call of the service that has the email. */
export type MailCall = { name: string; args: JsonObject };

/** The call that sends `args` as its owner changed it. `name` is its tool's in the same service. */
export function editedCall(
  tool: string,
  args: JsonObject,
  draft: JsonObject,
  changes: MailEdit,
): MailCall {
  const shown = editableMail(args, draft);
  const name = nameOf(tool);
  if (shown === undefined) {
    return { name, args };
  }
  const isGmail = draft["mail"] === "gmail";
  const { subject, body, html } = changes;
  const text = html === undefined && body === undefined ? undefined : { html, body };
  const people = (key: (typeof PEOPLE)[number], isAlways: boolean) => {
    const value = changes[key] ?? (isAlways && shown[key].length > 0 ? shown[key] : undefined);
    return value === undefined
      ? {}
      : { [key]: isGmail || Array.isArray(args[key] ?? draft[key]) ? value : value.join(", ") };
  };
  const textIn = (key: "body" | "forwardText", hadPlain: boolean): JsonObject => {
    if (html === undefined) {
      return body === undefined ? {} : { [key]: body };
    }
    return isGmail ? { htmlBody: html, ...(hadPlain && { [key]: plain(html) }) } : { [key]: html };
  };
  const { body: oldBody, forwardText, htmlBody, messageId, replyAll, ...rest } = args;
  const kept: JsonObject =
    text === undefined
      ? {
          ...(oldBody !== undefined && { body: oldBody }),
          ...(forwardText !== undefined && { forwardText }),
          ...(htmlBody !== undefined && { htmlBody }),
        }
      : {};
  const isAnswer = name === "reply" || name === "forward";
  // Gmail's reply fills an empty To with the original sender. Neither reply nor forward takes a subject.
  if ((isAnswer && subject !== undefined) || (name === "reply" && changes.to?.length === 0)) {
    const everyone = { ...people("to", true), ...people("cc", true), ...people("bcc", true) };
    const original = draft["forwarded"];
    return {
      name: "send_message",
      args: {
        ...rest,
        ...everyone,
        subject: subject ?? shown.subject ?? "",
        ...(isJsonObject(original)
          ? forwarded(
              text ?? { body: shown.body, ...(shown.html !== undefined && { html: shown.html }) },
              original,
            )
          : {
              ...kept,
              ...textIn("body", oldBody !== undefined),
              ...(messageId !== undefined && { replyToMessageId: messageId }),
            }),
      },
    };
  }
  // Everyone is named on the card, so that nobody is left for the service to add.
  const isNamed = name === "reply";
  return {
    name,
    args: {
      ...rest,
      ...(messageId !== undefined && { messageId }),
      ...(replyAll !== undefined && { replyAll: false }),
      ...people("to", isNamed),
      ...people("cc", isNamed),
      ...people("bcc", false),
      ...(subject !== undefined && { subject }),
      ...kept,
      ...textIn(
        name === "forward" ? "forwardText" : "body",
        (name === "forward" ? forwardText : oldBody) !== undefined,
      ),
    },
  };
}

/**
 * The call that writes its owner's changes into the saved draft that `args` name, or none for an email that is no draft.
 * `files` are the ones the draft has.
 */
export function draftUpdate(
  args: JsonObject,
  draft: JsonObject,
  changes: MailEdit,
  files?: Array<JsonObject>,
): MailCall | undefined {
  const { html, body, ...others } = changes;
  if (typeof args["draftId"] === "string") {
    return {
      name: "update_draft",
      args: {
        ...others,
        ...(html !== undefined ? { htmlBody: html } : body !== undefined && { body }),
        // Gmail drops the files that an update doesn't bring along.
        ...(files !== undefined && { attachments: files }),
        draftId: args["draftId"],
      },
    };
  }
  if (typeof args["draft_id"] !== "string") {
    return undefined;
  }
  const shown = editableMail(args, draft);
  if (shown === undefined) {
    return undefined;
  }
  const { cc, bcc, html: oldHtml, body: oldBody, ...rest } = shown;
  const isTextNew = html !== undefined || body !== undefined;
  // It is not said whether an update keeps what it isn't given.
  const { args: whole } = editedCall("send_draft", {}, draft, {
    ...rest,
    ...(cc.length > 0 && { cc }),
    ...(bcc.length > 0 && { bcc }),
    ...(!isTextNew && (oldHtml === undefined ? { body: oldBody } : { html: oldHtml })),
    ...changes,
  });
  const account = args["acting_email"] ?? draft["acting_email"];
  return {
    name: "create_or_update_draft",
    args: {
      ...whole,
      draft_id: args["draft_id"],
      ...(account !== undefined && { acting_email: account }),
    },
  };
}

const DRAFTED = new Set([
  "to",
  "cc",
  "bcc",
  "subject",
  "body",
  "htmlBody",
  "attachments",
  "replyToMessageId",
]);

/**
 * What to give Gmail's `create_draft` for the email that a call of `tool` would send, so that its owner's own sign-in can
 * send it; undefined for one that Gmail has no such draft of.
 */
export function draftToSend(
  tool: string,
  args: JsonObject,
  draft: JsonObject,
): JsonObject | undefined {
  let wanted = args;
  if (tool === "forward") {
    const subject = editableMail(args, draft)?.subject;
    if (subject === undefined) {
      return undefined;
    }
    wanted = editedCall(tool, args, draft, { subject }).args;
  } else if (tool === "reply") {
    const { messageId, replyAll: _replyAll, ...rest } = args;
    wanted = {
      ...rest,
      ...Object.fromEntries(
        ["to", "cc", "subject"].flatMap((key) =>
          draft[key] === undefined ? [] : [[key, draft[key]]],
        ),
      ),
      ...(messageId !== undefined && { replyToMessageId: messageId }),
    };
  } else if (tool !== "send_message") {
    return undefined;
  }
  return Object.keys(wanted).every((key) => DRAFTED.has(key)) ? wanted : undefined;
}

const list = (people: ReadonlyArray<string>) =>
  people.length === 0 ? "nobody" : people.join(", ");

/** What the agent is told of its owner's changes to the email it wrote. */
export function editedNote(
  { to, cc, bcc, subject, body, html }: MailEdit,
  hasFailed: boolean | undefined,
): string {
  return [
    `Your owner edited this email on the card. ${hasFailed === true ? "What they changed:" : "What they changed, as it was sent:"}`,
    ...(to === undefined ? [] : [`To: ${list(to)}`]),
    ...(cc === undefined ? [] : [`Cc: ${list(cc)}`]),
    ...(bcc === undefined ? [] : [`Bcc: ${list(bcc)}`]),
    ...(subject === undefined ? [] : [`Subject: ${subject}`]),
    ...(body === undefined ? [] : [`Text:\n${body}`]),
    ...(html === undefined ? [] : [`Text, as HTML:\n${html}`]),
  ].join("\n");
}

/** Reads an edit from outside. Throws an Error that says what is wrong with its form. */
export function readMailEdit(value: unknown): MailEdit | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isJsonObject(value)) {
    throw new Error("edit is an email’s to, cc, bcc, subject, and body or html");
  }
  const edit: MailEdit = {};
  for (const key of PEOPLE) {
    const people = value[key];
    if (people === undefined) {
      continue;
    }
    if (!Array.isArray(people)) {
      throw new Error(`edit.${key} is a list of addresses`);
    }
    edit[key] = people.map((one) => {
      if (typeof one !== "string") {
        throw new Error(`edit.${key} is a list of addresses`);
      }
      return one;
    });
  }
  for (const key of ["subject", "body", "html"] as const) {
    const text = value[key];
    if (text === undefined) {
      continue;
    }
    if (typeof text !== "string") {
      throw new Error(`edit.${key} is text`);
    }
    edit[key] = text;
  }
  return edit;
}
