import { plain, words } from "../clients/pi-roam/letter.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { DRAFT_IDS } from "./ask-view.ts";
import { isJsonObject } from "./parse.ts";

/** What an owner can write over on the card of an email. */
export type MailEdit = {
  to?: Array<string>;
  cc?: Array<string>;
  bcc?: Array<string>;
  subject?: string;
  body?: string;
};

const PEOPLE = ["to", "cc", "bcc"] as const;

type JsonValue = JsonObject[string];

/** The address alone, also of "Ada <ada@example.com>"; undefined for what is none. */
function addressOf(text: string): string | undefined {
  const found = (/<([^<>]*)>\s*$/.exec(text)?.[1] ?? text).trim();
  return /^[^@\s<>,;]+@[^@\s<>,;]+$/.test(found) ? found : undefined;
}

const address = (text: string) => addressOf(text) ?? text;

export const splitPeople = (text: string): Array<string> =>
  text
    .split(/[,;\n]/)
    .map((one) => one.trim())
    .filter((one) => one !== "");

const peopleIn = (value: JsonValue | undefined): Array<string> => {
  if (value === undefined || value === null) {
    return [];
  }
  return typeof value === "string"
    ? splitPeople(value)
    : (Array.isArray(value) ? value : [value]).map((one) => words(one));
};

/** The argument that holds the text its owner reads. */
const textKey = (tool: string): "body" | "forwardText" =>
  tool.endsWith("__forward") ? "forwardText" : "body";

/**
 * The email that a card shows, as far as it can be written over there; undefined where it can't. Gmail drops the
 * attachments of a saved draft that it updates, and what a service has asked about goes out as it was asked about.
 */
export function editableMail(
  tool: string,
  args: JsonObject,
  draft: JsonObject | undefined,
): (Required<Pick<MailEdit, "to" | "cc" | "body">> & MailEdit) | undefined {
  const service = draft?.["mail"];
  if (draft === undefined || service === undefined) {
    return undefined;
  }
  const question = draft["question"];
  if (isJsonObject(question) && question["revised"] !== true) {
    return undefined;
  }
  const isSaved = DRAFT_IDS.some((key) => args[key] !== undefined);
  const files = [draft["attachments"], draft["attachmentIds"]];
  if (
    isSaved &&
    (service !== "gmail" || files.some((some) => Array.isArray(some) && some.length > 0))
  ) {
    return undefined;
  }
  // A reply shows the addresses it was resolved to, which stand in the draft.
  const letter = { ...draft, ...args };
  const people = (key: (typeof PEOPLE)[number]) =>
    peopleIn(service === "gmail" ? (draft[key] ?? args[key]) : letter[key]);
  const html = letter["htmlBody"];
  const text = letter[textKey(tool)];
  const bcc = people("bcc");
  return {
    to: people("to"),
    cc: people("cc"),
    ...(bcc.length > 0 && { bcc }),
    ...(!/__(?:reply|forward)$/.test(tool) && { subject: words(letter["subject"] ?? "") }),
    body: typeof html === "string" && html !== "" ? plain(html) : words(text ?? ""),
  };
}

const sameList = (one: ReadonlyArray<string>, other: ReadonlyArray<string>) =>
  one.length === other.length && one.every((item, index) => item === other[index]);

/** What of `edit` differs from the email the card shows. Throws an Error that says what can't be sent. */
export function mailChanges(
  tool: string,
  args: JsonObject,
  draft: JsonObject | undefined,
  edit: MailEdit,
): MailEdit | undefined {
  const shown = editableMail(tool, args, draft);
  if (shown === undefined) {
    throw new Error("This one can’t be edited here.");
  }
  const changes: MailEdit = {};
  for (const key of PEOPLE) {
    const wanted = edit[key];
    if (wanted === undefined || sameList(wanted, shown[key] ?? [])) {
      continue;
    }
    changes[key] = wanted.map((one) => {
      const address = addressOf(one);
      if (address === undefined) {
        throw new Error(`“${one}” is not an email address.`);
      }
      return address;
    });
    if (changes[key].length === 0 && args["draftId"] !== undefined) {
      throw new Error(`Gmail can’t empty a saved draft’s ${key}. Send it back with the change.`);
    }
  }
  if (PEOPLE.every((key) => (changes[key] ?? shown[key] ?? []).length === 0)) {
    throw new Error("Nobody to send it to.");
  }
  if (
    edit.subject !== undefined &&
    shown.subject !== undefined &&
    edit.subject.trim() !== shown.subject
  ) {
    changes.subject = edit.subject.trim();
  }
  if (edit.body !== undefined && edit.body.trimEnd() !== shown.body.trimEnd()) {
    changes.body = edit.body.trimEnd();
  }
  if (args["draftId"] !== undefined && (changes.subject === "" || changes.body === "")) {
    throw new Error("Gmail can’t empty the subject or text of a saved draft.");
  }
  return Object.keys(changes).length === 0 ? undefined : changes;
}

const spaced = (text: string | undefined) => text?.replaceAll("\r\n", "\n").trimEnd();

/** Whether the email as it now stands is what its owner made of it. */
export function isEdited(
  tool: string,
  args: JsonObject,
  draft: JsonObject,
  changes: MailEdit,
): boolean {
  const now = editableMail(tool, args, draft);
  return (
    now !== undefined &&
    PEOPLE.every(
      (key) => changes[key] === undefined || sameList(changes[key], (now[key] ?? []).map(address)),
    ) &&
    (changes.subject === undefined || changes.subject === now.subject) &&
    (changes.body === undefined || spaced(changes.body) === spaced(now.body))
  );
}

/** The arguments that send `args` as its owner changed it. */
export function editedArguments(
  tool: string,
  args: JsonObject,
  draft: JsonObject | undefined,
  changes: MailEdit,
): JsonObject {
  const { body, subject, ...people } = changes;
  const { htmlBody, ...rest } = args;
  const shown = editableMail(tool, args, draft);
  const isList = draft?.["mail"] === "gmail";
  const listed = (key: (typeof PEOPLE)[number]) => {
    const value = people[key];
    return value === undefined
      ? {}
      : { [key]: isList || Array.isArray(args[key]) ? value : value.join(", ") };
  };
  return {
    ...rest,
    ...(htmlBody !== undefined && body === undefined && { htmlBody }),
    // Everyone is named on the card, so that nobody is left for the service to add.
    ...(args["replyAll"] === true &&
      shown !== undefined && { to: shown.to, cc: shown.cc, replyAll: false }),
    ...listed("to"),
    ...listed("cc"),
    ...listed("bcc"),
    ...(subject !== undefined && { subject }),
    ...(body !== undefined && { [textKey(tool)]: body }),
  };
}

const list = (people: ReadonlyArray<string>) =>
  people.length === 0 ? "nobody" : people.join(", ");

/** What the agent is told of its owner's changes to the email it wrote. */
export function editedNote(
  { to, cc, bcc, subject, body }: MailEdit,
  hasFailed: boolean | undefined,
): string {
  return [
    `Your owner edited this email on the card. ${hasFailed === true ? "What they changed:" : "What they changed, as it was sent:"}`,
    ...(to === undefined ? [] : [`To: ${list(to)}`]),
    ...(cc === undefined ? [] : [`Cc: ${list(cc)}`]),
    ...(bcc === undefined ? [] : [`Bcc: ${list(bcc)}`]),
    ...(subject === undefined ? [] : [`Subject: ${subject}`]),
    ...(body === undefined ? [] : [`Text:\n${body}`]),
  ].join("\n");
}

/** Reads an edit from outside. Throws an Error that says what is wrong with its form. */
export function readMailEdit(value: unknown): MailEdit | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isJsonObject(value)) {
    throw new Error("edit is an email’s to, cc, bcc, subject and body");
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
  for (const key of ["subject", "body"] as const) {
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
