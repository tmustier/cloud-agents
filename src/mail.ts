import type { HookApi, JsonObject } from "@earendil-works/pi-durable";
import { plain } from "../clients/pi-roam/shared/letter.ts";
import { digest } from "./approvals";
import { gmailDraft } from "./ask-view";
import type { CallResult, CatalogTool } from "./connector-policy";
import type { ConnectorProxyPool } from "./connectors";
import { draftToSend } from "./mail-edit";
import type { MailEdit } from "./mail-edit";
import { isJsonObject, parseJsonObject } from "./parse";

type JsonValue = JsonObject[string];

type MailSource = Pick<ConnectorProxyPool, "call"> &
  Partial<Pick<ConnectorProxyPool, "drafts" | "sendsAsOwner">>;

const textOf = (result: CallResult) =>
  result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");

function ordered(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(ordered);
  }
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, ordered(value[key] ?? null)]),
    );
  }
  return value;
}

export function sameMail(approved: JsonObject, current: JsonObject): boolean {
  const [before, now] = [approved, current].map(
    ({ question: _question, relinked: _relinked, isOwnSend: _isOwnSend, ...mail }) =>
      JSON.stringify(ordered(mail)),
  );
  return before === now;
}

function hasAddresses(value: JsonValue | undefined): boolean {
  const addresses = Array.isArray(value) ? value : [value];
  return (
    addresses.length > 0 &&
    addresses.every((item) => {
      const address = isJsonObject(item) ? item["email"] : item;
      return typeof address === "string" && address.trim() !== "";
    })
  );
}

const single = (address: JsonValue | undefined): address is string =>
  typeof address === "string" && /^[^@\s<>,;]+@[^@\s<>,;]+$/.test(address);

function mailbox(message: JsonObject): string | undefined {
  const link = message["viewUrl"];
  if (typeof link !== "string" || !URL.canParse(link)) {
    return undefined;
  }
  const url = new URL(link);
  const account = url.searchParams.get("authuser");
  return url.origin === "https://mail.google.com" && single(account) ? account : undefined;
}

const lower = (address: string) => address.toLowerCase();
const needsCc = (args: JsonObject) => args["replyAll"] === true && !hasAddresses(args["cc"]);

function replyAddresses(
  connector: string,
  original: JsonObject,
  args: JsonObject,
  account?: string,
): JsonObject {
  const sender = original["replyTo"] ?? original["sender"];
  const missingTo = !hasAddresses(args["to"]);
  const fallback = new Error(
    `Gmail didn't identify every address. ${connector}__get_message({"messageId":${JSON.stringify(original["id"])},"messageFormat":"FULL_CONTENT"}) shows the sender and visible recipients. ${connector}__reply with the same messageId and body, explicit to and cc, and replyAll:false sends to just those addresses. Nothing sent.`,
  );
  if (!needsCc(args)) {
    if (!missingTo) {
      return {};
    }
    if (!single(sender)) {
      throw fallback;
    }
    return { to: [sender] };
  }
  if (!account) {
    throw fallback;
  }
  const listed = (addresses: JsonValue | undefined): Array<string> => {
    if (addresses === undefined) {
      return [];
    }
    if (!Array.isArray(addresses) || !addresses.every(single)) {
      throw fallback;
    }
    return [...addresses];
  };
  const seen = new Set([lower(account), ...listed(args["bcc"]).map(lower)]);
  const fresh = (address: string) => {
    const key = lower(address);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  };
  const targets = listed(original["toRecipients"]);
  const copies = listed(original["ccRecipients"]);
  const to = listed(args["to"]);
  if (missingTo) {
    if (!single(sender)) {
      throw fallback;
    }
    if (fresh(sender)) {
      to.push(sender);
    }
  } else {
    to.forEach((address) => seen.add(lower(address)));
  }
  if (to.length === 0) {
    to.push(...targets.filter(fresh));
  }
  const cc = [...targets, ...copies].filter(fresh);
  if (to.length === 0) {
    const first = cc.shift();
    if (!first) {
      throw fallback;
    }
    to.push(first);
  }
  return { to, cc };
}

function superhumanDraft(text: string): JsonObject {
  const result = parseJsonObject(text);
  const { draft, ...fields } = result;
  return isJsonObject(draft) ? { ...fields, ...draft } : result;
}

async function attachmentsOf(attachments: Array<JsonValue>): Promise<Array<JsonValue>> {
  return Promise.all(
    attachments.map(async (file) => {
      if (!isJsonObject(file) || typeof file["content"] !== "string") {
        return file;
      }
      const { content, ...metadata } = file;
      const encoded = content.replaceAll(/\s/g, "").replace(/={1,2}$/, "");
      const bytes =
        /^[A-Za-z0-9+/_-]*$/.test(encoded) && encoded.length % 4 !== 1
          ? Math.floor((encoded.length * 3) / 4)
          : undefined;
      return {
        ...metadata,
        ...(bytes !== undefined && { sizeBytes: bytes }),
        contentId: await digest("attachment", content),
      };
    }),
  );
}

/** What the service resolved by reference that an edit leaves alone, independent of its new revision ID. */
export function sameMailContext(before: JsonObject, now: JsonObject, edit: MailEdit): boolean {
  const alternative = now["body"];
  if (
    now["mail"] === "gmail" &&
    edit.html !== undefined &&
    typeof alternative === "string" &&
    alternative !== "" &&
    alternative.trimEnd() !== plain(edit.html).trimEnd()
  ) {
    return false;
  }
  const context = (mail: JsonObject) => ({
    from: mail["from"] ?? null,
    account: mail["acting_email"] ?? null,
    thread: mail["threadId"] ?? mail["thread_id"] ?? null,
    attachments: mail["attachments"] ?? [],
    attachmentIds: mail["attachmentIds"] ?? [],
    quoted: mail["quoted_content"] ?? mail["quoted_body"] ?? null,
    ...(edit.subject === undefined && {
      ...(now["subject"] !== undefined && { subject: mail["subject"] ?? "" }),
      forwarded: mail["forwarded"] ?? null,
    }),
    ...(edit.body === undefined &&
      edit.html === undefined && {
        body: mail["body"] ?? "",
        htmlBody: mail["htmlBody"] ?? "",
      }),
  });
  return sameMail(context(before), context(now));
}

/** Whether a draft has files. Gmail gives them no place in a draft, but only one without any can be read as it stands. */
async function hasUnnamedFiles(
  pool: MailSource,
  connector: string,
  draftId: string,
): Promise<boolean> {
  const { isError } = await pool.call(
    connector,
    "get_draft",
    { draftId, messageFormat: "RAW" },
    { retryable: true },
  );
  return isError;
}

/** The files of a saved Gmail draft: from the copy kept when an agent put them there, or that there are some. */
async function draftFiles(
  pool: MailSource,
  connector: string,
  draftId: string,
  draft: JsonObject,
): Promise<JsonObject> {
  const files = await pool.drafts?.of(connector, draftId, draft["messageId"]);
  if (files !== undefined) {
    return { attachments: await attachmentsOf(files), keptFiles: true };
  }
  return draft["attachments"] === undefined && (await hasUnnamedFiles(pool, connector, draftId))
    ? { hasUnnamedFiles: true }
    : {};
}

/** The data the server resolves by reference. Read once for the card and again before using the decision. */
export async function mailSnapshot(
  pool: MailSource,
  tool: CatalogTool,
  args: JsonObject,
): Promise<JsonObject> {
  const { connector, name, mail } = tool;
  const read = async (method: string, parameters: JsonObject): Promise<string> => {
    const result = await pool.call(connector, method, parameters, {
      retryable: true,
    });
    if (result.isError) {
      throw new Error(
        `${connector} could not read the current email with ${method}. Nothing sent.`,
      );
    }
    return textOf(result);
  };
  const draftId = mail === "gmail" ? args["draftId"] : args["draft_id"];
  let letter: JsonObject = {};
  if (draftId !== undefined || name === "send_draft") {
    if (typeof draftId !== "string" || !draftId) {
      throw new Error("Missing the draft ID. Nothing sent.");
    }
    // Gmail ignores the other fields of send_message when it receives a draftId.
    if (mail === "gmail" && Object.keys(args).some((key) => key !== "draftId")) {
      throw new Error(
        "Gmail sends a saved draft as is. Use draftId alone, or update the draft first. Nothing sent.",
      );
    }
    if (
      ["body", "subject", "to", "cc", "bcc", "from", "htmlBody", "attachments"].some(
        (key) => args[key] !== undefined,
      )
    ) {
      throw new Error(
        "Update the draft before sending it. Send the saved draft by its ID. Nothing sent.",
      );
    }
    const acting = args["acting_email"];
    const draft =
      mail === "gmail"
        ? gmailDraft(await read("get_draft", { draftId, messageFormat: "FULL_CONTENT" }))
        : superhumanDraft(
            await read("get_draft", {
              draft_id: draftId,
              ...(acting !== undefined && { acting_email: acting }),
            }),
          );
    if (draft === undefined || draft["draft_id"] !== draftId || typeof draft["body"] !== "string") {
      throw new Error(
        `${connector} did not return the requested draft with its full text. Nothing sent.`,
      );
    }
    if (
      mail === "superhuman" &&
      acting !== undefined &&
      draft["acting_email"] !== undefined &&
      acting !== draft["acting_email"]
    ) {
      throw new Error("The draft is in another account. Nothing sent.");
    }
    letter =
      mail === "gmail"
        ? { ...draft, ...(await draftFiles(pool, connector, draftId, draft)) }
        : draft;
  } else if (mail === "gmail" && (name === "reply" || name === "forward")) {
    const messageId = args["messageId"];
    if (typeof messageId !== "string" || !messageId) {
      throw new Error("Missing the source message ID. Nothing sent.");
    }
    const forward = name === "forward";
    const original = parseJsonObject(
      await read("get_message", {
        messageId,
        messageFormat: forward ? "FULL_CONTENT" : "PLAIN_TEXT",
      }),
    );
    if (original["id"] !== messageId) {
      throw new Error("Gmail did not return the requested message. Nothing sent.");
    }
    const subject = typeof original["subject"] === "string" ? original["subject"] : "";
    if (forward) {
      if (
        typeof original["plaintextBody"] !== "string" &&
        typeof original["htmlBody"] !== "string"
      ) {
        throw new Error("Gmail did not return the forwarded text. Nothing sent.");
      }
      letter = { subject: `Fwd: ${subject}`, forwarded: original };
    } else {
      let account = mailbox(original);
      if (needsCc(args) && account === undefined && typeof original["threadId"] === "string") {
        const thread = parseJsonObject(
          await read("get_thread", { threadId: original["threadId"], messageFormat: "MINIMAL" }),
        );
        if (thread["id"] === original["threadId"]) {
          const entries = thread["messages"];
          const message = Array.isArray(entries)
            ? entries.find((item) => isJsonObject(item) && item["id"] === messageId)
            : undefined;
          account = mailbox(thread) ?? (isJsonObject(message) ? mailbox(message) : undefined);
        }
      }
      letter = {
        subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
        ...replyAddresses(connector, original, args, account),
      };
    }
  }
  if (mail === "gmail" && args["includeSignature"] === true) {
    throw new Error(
      `${connector}__create_draft with includeSignature:true saves the signed text. ${connector}__send_message with just its draftId shows the full message. Nothing sent.`,
    );
  }
  const fields: JsonObject = {
    ...letter,
    ...args,
    ...(letter["to"] !== undefined && { to: letter["to"] }),
  };
  if (![fields["to"], fields["cc"], fields["bcc"]].some(hasAddresses)) {
    throw new Error("No recipients to show for this email. Nothing sent.");
  }
  const files = fields["attachments"];
  const ownAddress =
    mail === "gmail" &&
    (draftId !== undefined || draftToSend(name, args, { ...letter, mail }) !== undefined) &&
    (await pool.sendsAsOwner?.(connector));
  return {
    ...letter,
    connection: connector,
    ...(typeof ownAddress === "string" && {
      isOwnSend: true,
      ...(ownAddress !== "" && { from: letter["from"] ?? ownAddress }),
    }),
    ...(mail !== undefined && { mail }),
    ...(Array.isArray(files) &&
      files.some((item) => isJsonObject(item) && item["content"] !== undefined) && {
        attachmentInfo: await attachmentsOf(files),
      }),
  };
}

/** Pin the reply address or acting account on the card, rather than resolve it again on send. */
export function mailArguments(
  tool: CatalogTool,
  args: JsonObject,
  snapshot: JsonObject,
): JsonObject {
  if (
    tool.mail === "superhuman" &&
    tool.name === "send_draft" &&
    typeof snapshot["acting_email"] === "string"
  ) {
    return { ...args, acting_email: snapshot["acting_email"] };
  }
  if (tool.mail === "gmail" && tool.name === "reply") {
    return {
      ...args,
      ...(snapshot["to"] !== undefined && { to: snapshot["to"] }),
      ...(snapshot["cc"] !== undefined && { cc: snapshot["cc"] }),
      ...(args["replyAll"] === true && { replyAll: false }),
    };
  }
  return args;
}

export type SignedGmailMemoState =
  | { readonly kind: "unstarted" }
  | { readonly kind: "started" }
  | { readonly kind: "saved"; readonly draftId: string };

type StoredSignedGmailSaved = string | { readonly kind: "saved"; readonly draftId: string };

export type SignedGmailTransition =
  | { readonly kind: "create"; readonly next: { readonly kind: "started" } }
  | {
      readonly kind: "ready";
      readonly draftId: string;
      readonly next: { readonly kind: "saved"; readonly draftId: string };
    }
  | { readonly kind: "uncertain"; readonly next: SignedGmailMemoState };

/** Pure state transition for the write-once Gmail signed-draft memo protocol. */
export function transitionSignedGmail(
  state: SignedGmailMemoState,
  canPrepare: boolean,
): SignedGmailTransition {
  switch (state.kind) {
    case "saved":
      return { kind: "ready", draftId: state.draftId, next: state };
    case "started":
      return { kind: "uncertain", next: state };
    case "unstarted":
      return canPrepare
        ? { kind: "create", next: { kind: "started" } }
        : { kind: "uncertain", next: state };
  }
}

function parseSavedDraftId(value: unknown): string | undefined {
  if (typeof value === "string" && value !== "") {
    return value;
  }
  if (
    isJsonObject(value) &&
    value["kind"] === "saved" &&
    typeof value["draftId"] === "string" &&
    value["draftId"] !== ""
  ) {
    return value["draftId"];
  }
  return undefined;
}

/**
 * Reads the Gmail signed-draft memo state from pi-durable's write-once memo slots,
 * lazily accepting legacy bare string values under `key` and boolean values under `${key}.started`.
 */
export async function readSignedGmailMemo(
  api: Pick<HookApi, "memo">,
  context: Parameters<HookApi["memo"]>[2],
  key: string,
): Promise<SignedGmailMemoState> {
  const saved = parseSavedDraftId(await api.memo<StoredSignedGmailSaved>(key, context));
  if (saved !== undefined) {
    return { kind: "saved", draftId: saved };
  }
  const started = await api.memo<JsonValue>(`${key}.started`, context);
  return started !== undefined ? { kind: "started" } : { kind: "unstarted" };
}

/** With no signature read in Gmail MCP, prepare once in Drafts. Execution can only recover the saved ID. */
export async function signedGmail(
  tool: CatalogTool,
  args: JsonObject,
  catalog: ReadonlyArray<CatalogTool>,
  api: Pick<HookApi, "memo">,
  context: Parameters<HookApi["memo"]>[2],
  prepare?: MailSource,
): Promise<{ tool: CatalogTool; args: JsonObject }> {
  if (
    tool.mail !== "gmail" ||
    tool.gate !== "approve" ||
    args["includeSignature"] !== true ||
    args["draftId"] !== undefined
  ) {
    return { tool, args };
  }
  const { connector } = tool;
  const route = (name: string) =>
    catalog.find((entry) => entry.connector === connector && entry.name === name);
  const send = route("send_message");
  if (send?.mail !== "gmail" || send.gate !== "approve" || route("create_draft")?.gate !== "run") {
    throw new Error(
      `Gmail can't add a signature in the preview. ${connector}__create_draft with includeSignature:true saves a signed draft. ${connector}__send_message with just its draftId shows the complete card. Nothing sent.`,
    );
  }
  const key = `gmail.signed.${await digest(`${connector}__${tool.name}`, JSON.stringify(args))}`;
  const uncertain = new Error(
    `Gmail may have saved a signed draft. ${connector}__list_drafts({"view":"DRAFT_VIEW_FULL"}) shows recent drafts. Check the intended version with ${connector}__get_draft, then ${connector}__send_message with just its draftId. Nothing sent.`,
  );
  const state = await readSignedGmailMemo(api, context, key);
  const decision = transitionSignedGmail(state, prepare !== undefined);
  if (decision.kind === "ready") {
    return { tool: send, args: { draftId: decision.draftId } };
  }
  if (decision.kind === "uncertain" || prepare === undefined) {
    throw uncertain;
  }
  if (tool.name === "forward") {
    throw new Error(
      `Gmail only forwards the original and its attachments with ${connector}__forward. ${connector}__create_draft with body set to the forwardText (or the same htmlBody) and includeSignature:true, then ${connector}__get_draft with its draftId and messageFormat:"FULL_CONTENT" gives the signed text. Retry ${connector}__forward with its plaintextBody as forwardText (or its htmlBody), the original messageId, recipients and attachments, and includeSignature:false. Nothing sent.`,
    );
  }
  const { messageId, replyAll: _replyAll, replyThreadId, ...fields } = args;
  let draft = fields;
  if (tool.name === "reply") {
    const reply = await mailSnapshot(prepare, tool, { ...args, includeSignature: false });
    if (typeof messageId !== "string" || typeof reply["subject"] !== "string") {
      throw new Error("Missing the Gmail reply target. Nothing sent.");
    }
    draft = {
      ...fields,
      subject: reply["subject"],
      replyToMessageId: messageId,
      ...(reply["to"] !== undefined && { to: reply["to"] }),
      ...(reply["cc"] !== undefined && { cc: reply["cc"] }),
    };
  } else if (replyThreadId !== undefined) {
    const result = await prepare.call(
      connector,
      "get_thread",
      { threadId: replyThreadId, messageFormat: "MINIMAL" },
      { retryable: true },
    );
    const thread = result.isError ? {} : parseJsonObject(textOf(result));
    const messages = thread["messages"];
    const last = Array.isArray(messages) ? messages.at(-1) : undefined;
    if (thread["id"] !== replyThreadId || !isJsonObject(last) || typeof last["id"] !== "string") {
      throw new Error(
        `Gmail drafts take a message ID. ${connector}__get_thread({"threadId":${JSON.stringify(replyThreadId)},"messageFormat":"MINIMAL"}) gives the latest message ID. Retry ${connector}__send_message with that replyToMessageId instead of replyThreadId, keeping includeSignature:true. Nothing sent.`,
      );
    }
    draft = { ...fields, replyToMessageId: last["id"] };
  }
  if (![draft["to"], draft["cc"], draft["bcc"]].some(hasAddresses)) {
    throw new Error("No recipients to show for this email. Nothing sent.");
  }
  // pi-durable memos are write-once, so `started` and `saved` occupy two write-once slots.
  await api.memo(`${key}.started`, { kind: "started" }, context);
  let id: JsonValue | undefined;
  try {
    const result = await prepare.call(connector, "create_draft", draft);
    id = result.isError ? undefined : parseJsonObject(textOf(result))["id"];
  } catch {
    throw uncertain;
  }
  if (typeof id !== "string" || !id) {
    throw uncertain;
  }
  const winner = await api.memo<StoredSignedGmailSaved>(
    key,
    { kind: "saved", draftId: id },
    context,
  );
  const draftId = parseSavedDraftId(winner) ?? id;
  return { tool: send, args: { draftId } };
}
