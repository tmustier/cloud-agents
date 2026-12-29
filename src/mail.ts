import type { JsonObject } from "@earendil-works/pi-durable";
import { digest } from "./approvals";
import { gmailDraft } from "./ask-view";
import type { CatalogTool } from "./connector-policy";
import type { ConnectorProxyPool } from "./connectors";
import { isJsonObject, parseJsonObject } from "./parse";

type JsonValue = JsonObject[string];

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
  const { question: _question, ...mail } = approved;
  return JSON.stringify(ordered(mail)) === JSON.stringify(ordered(current));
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

/** The data the server resolves by reference. Read once for the card and again before using the decision. */
export async function mailSnapshot(
  pool: Pick<ConnectorProxyPool, "call">,
  tool: CatalogTool,
  args: JsonObject,
): Promise<JsonObject> {
  const { connector, name, mail } = tool;
  const read = async (method: string, parameters: JsonObject): Promise<string> => {
    const { content, isError } = await pool.call(connector, method, parameters, {
      retryable: true,
    });
    if (isError) {
      throw new Error(
        `${connector} could not read the current email with ${method}. Nothing sent.`,
      );
    }
    return content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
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
    letter = draft;
  } else if (mail === "gmail" && (name === "reply" || name === "forward")) {
    const messageId = args["messageId"];
    if (typeof messageId !== "string" || !messageId) {
      throw new Error("Missing the source message ID. Nothing sent.");
    }
    const forward = name === "forward";
    const original = parseJsonObject(
      await read("get_message", { messageId, messageFormat: forward ? "FULL_CONTENT" : "MINIMAL" }),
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
      letter = { subject: /^re:/i.test(subject) ? subject : `Re: ${subject}` };
      if (args["replyAll"] === true && (!hasAddresses(args["to"]) || !hasAddresses(args["cc"]))) {
        throw new Error(
          "Gmail resolves reply-all recipients at send time. Specify the intended to and cc lists, or use reply with explicit addresses and replyAll off. Nothing sent.",
        );
      }
      if (!hasAddresses(args["to"])) {
        const to = original["replyTo"] ?? original["sender"];
        if (typeof to !== "string" || !/^[^@\s<>,;]+@[^@\s<>,;]+$/.test(to)) {
          throw new Error(
            "Gmail did not give a single reply address. Specify to for this reply. Nothing sent.",
          );
        }
        letter["to"] = [to];
      }
    }
  }
  if (mail === "gmail" && args["includeSignature"] === true) {
    throw new Error(
      "Gmail adds its signature after the preview. Include it in the text or create a draft with the signature first. Nothing sent.",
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
  return {
    ...letter,
    connection: connector,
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
  return tool.mail === "gmail" && tool.name === "reply" && snapshot["to"] !== undefined
    ? { ...args, to: snapshot["to"] }
    : args;
}
