import type { JsonObject } from "@earendil-works/pi-durable";
import type { CallResult } from "./connector-policy";
import { formatError, isJsonObject, parseJsonObject } from "./parse";

// agent-default (not a user rule): 2026-12-29 — a draft nobody sent for a month can be changed in Gmail itself.
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

const folder = (owner: string, connector: string) => `draft-files/${owner}/${connector}/`;

export async function forgetDraftFiles(
  bucket: R2Bucket,
  owner: string,
  connector: string,
  before?: number,
): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({
      prefix: folder(owner, connector),
      ...(cursor !== undefined && { cursor }),
    });
    const old = page.objects.filter(
      ({ uploaded }) => before === undefined || uploaded.getTime() < before,
    );
    if (old.length > 0) {
      await bucket.delete(old.map(({ key }) => key));
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
}

/**
 * Copies of the files agents put in Gmail drafts. Gmail's MCP server says neither which files a draft has nor what is in
 * them, and drops them all from a draft that is updated without them.
 */
export class DraftFiles {
  readonly #bucket: R2Bucket;
  readonly #owner: () => Promise<string>;

  constructor(bucket: R2Bucket, owner: () => Promise<string>) {
    this.#bucket = bucket;
    this.#owner = owner;
  }

  async #key(connector: string, draftId: string): Promise<string> {
    return `${folder(await this.#owner(), connector)}${encodeURIComponent(draftId)}.json`;
  }

  /** The files of a draft that is still as an agent left it: each version of a draft is another message. */
  async of(
    connector: string,
    draftId: string,
    messageId: JsonObject[string] | undefined,
  ): Promise<Array<JsonObject> | undefined> {
    const object = await this.#bucket.get(await this.#key(connector, draftId));
    if (object === null) {
      return undefined;
    }
    const kept = parseJsonObject(await object.text());
    const files = kept["files"];
    if (kept["messageId"] !== messageId || !Array.isArray(files)) {
      return undefined;
    }
    const whole = files.filter(isJsonObject);
    // Gmail gives the images in a text names of its own, which the text would no longer match.
    return whole.length === 0 || whole.some((file) => file["inline"] === true) ? undefined : whole;
  }

  /** Takes note of a call that Gmail has carried out. It never fails, as the draft is already saved or sent. */
  async note(connector: string, tool: string, args: JsonObject, result: CallResult): Promise<void> {
    if (result.isError || !["create_draft", "update_draft", "send_message"].includes(tool)) {
      return;
    }
    try {
      if (tool === "send_message") {
        if (typeof args["draftId"] === "string") {
          await this.#bucket.delete(await this.#key(connector, args["draftId"]));
        }
        return;
      }
      const files = args["attachments"];
      const isWithFiles = Array.isArray(files) && files.length > 0;
      if (!isWithFiles && tool === "create_draft") {
        return;
      }
      const said = result.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
      const { id, messageId } = parseJsonObject(said.join(""));
      if (typeof id !== "string") {
        return;
      }
      const key = await this.#key(connector, id);
      if (!isWithFiles || typeof messageId !== "string") {
        await this.#bucket.delete(key);
        return;
      }
      await this.#bucket.put(key, JSON.stringify({ messageId, files }));
      await forgetDraftFiles(this.#bucket, await this.#owner(), connector, Date.now() - KEPT_MS);
    } catch (error) {
      // oxlint-disable-next-line no-console -- without a copy the draft can be changed in Gmail alone.
      console.warn("Could not keep the files of a draft", formatError(error));
    }
  }
}
