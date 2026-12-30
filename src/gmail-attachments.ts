import type { JsonObject, ToolExecutionResult } from "@earendil-works/pi-durable";
import { bytesOf, fromBase64Url } from "./mail-links";
import { formatError, isJsonObject, parseJsonObject } from "./parse";

/** Google's server for agents lists the files of an email and hands out none, so this tool stands beside its own. */
export const SAVE_ATTACHMENTS = {
  name: "save_attachments",
  description:
    "Saves the files attached to an email, drafts included, to your machine and says where each one is, so that you can open them.",
  inputSchemaJson: JSON.stringify({
    type: "object",
    required: ["messageId"],
    properties: {
      messageId: {
        type: "string",
        description: "The email's id, as get_message or get_thread gives it.",
      },
      partIds: {
        type: "array",
        items: { type: "string" },
        description:
          "The partId of each file to save, from the email's `attachments`. Leave out for all of them.",
      },
      folder: {
        type: "string",
        description:
          "Where to put them, in a folder named after the messageId. Default: /tmp/gmail, which is not backed up; the files can be saved again.",
      },
    },
  }),
};

// agent-default (not a user rule): 2026-12-30 — outside the workspace, so that no private file ends up in a commit.
const FOLDER = "/tmp/gmail";

const MESSAGES = "https://gmail.googleapis.com/gmail/v1/users/me/messages";

/** A file in an email. Google puts what is in a small one in the email itself, as `data`. */
export type MailFile = {
  partId: string;
  name: string;
  mimeType: string;
  size: number;
} & ({ attachmentId: string } | { data: string });

export type MailFiles = { files: Array<MailFile> } | { problem: string };

const segment = (id: string) => encodeURIComponent(id);

export const messageAddress = (messageId: string) =>
  new URL(`${MESSAGES}/${segment(messageId)}?format=full&fields=payload`);

/** Asks for `data` alone, which `fileBytes` counts on. */
export const attachmentAddress = (messageId: string, attachmentId: string) =>
  new URL(`${MESSAGES}/${segment(messageId)}/attachments/${segment(attachmentId)}?fields=data`);

/** Every file in an email, those in an email attached to it included. */
export function filesIn(part: JsonObject[string] | undefined): Array<MailFile> {
  if (!isJsonObject(part)) {
    return [];
  }
  const { partId, filename, mimeType, parts } = part;
  const body = isJsonObject(part["body"]) ? part["body"] : {};
  const { attachmentId, data, size } = body;
  const about = {
    partId: typeof partId === "string" ? partId : "",
    name: typeof filename === "string" ? filename : "",
    mimeType: typeof mimeType === "string" ? mimeType : "application/octet-stream",
    size: typeof size === "number" ? size : 0,
  };
  const own: Array<MailFile> =
    typeof attachmentId === "string"
      ? [{ ...about, attachmentId }]
      : about.name !== "" && (typeof data === "string" || about.size === 0)
        ? [{ ...about, data: typeof data === "string" ? data : "" }]
        : [];
  return [...own, ...(Array.isArray(parts) ? parts.flatMap(filesIn) : [])];
}

export async function googleProblem(response: Response): Promise<string> {
  const text = await response.text();
  try {
    const { error } = parseJsonObject(text);
    if (isJsonObject(error) && typeof error["message"] === "string") {
      return error["message"];
    }
  } catch {
    // Google's own servers answer in HTML when they are overloaded.
  }
  return `Google answered ${response.status}`;
}

const START = /"data"\s*:\s*"/;

/** What is in a file, out of Google's JSON around it, without ever holding the whole of a large one. */
export function fileBytes(): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  let isInside = false;
  let isOver = false;
  let kept = "";
  return new TransformStream({
    transform(chunk, controller) {
      if (isOver) {
        return;
      }
      kept += decoder.decode(chunk, { stream: true });
      if (!isInside) {
        const start = START.exec(kept);
        if (start === null) {
          return;
        }
        isInside = true;
        kept = kept.slice(start.index + start[0].length);
      }
      const end = kept.search(/[^\w-]/);
      isOver = end !== -1;
      const length = isOver ? end : kept.length - (kept.length % 4);
      if (length > 0) {
        controller.enqueue(bytesOf(fromBase64Url(kept.slice(0, length))));
      }
      kept = kept.slice(length);
    },
    flush() {
      // An empty file comes without data.
      if (isInside && !isOver) {
        throw new Error("Google's answer was cut off");
      }
    },
  });
}

/** Names for files on disk: what an email calls its files can hold a way out of the folder, and be the same twice. */
export function namesOnDisk(files: ReadonlyArray<Pick<MailFile, "name" | "partId">>) {
  const plain = files.map(({ name, partId }) => {
    // oxlint-disable-next-line no-control-regex -- a sender can put these in a file's name.
    const safe = name.replaceAll(/[/\\\u0000-\u001F\u007F]/g, "-").trim();
    return /^\.*$/.test(safe) ? `part-${partId}` : safe;
  });
  return plain.map((name, index) =>
    plain.some((other, at) => at !== index && other.toLowerCase() === name.toLowerCase())
      ? `${files[index]?.partId ?? index}-${name}`
      : name,
  );
}

/** What the tool needs of the agent it belongs to. */
type Machine = {
  list: (messageId: string) => Promise<MailFiles>;
  /** Google's answer without its sign-in: the file, or why there is none. */
  fetch: (messageId: string, attachmentId: string) => Promise<Response>;
  /** Returns why it failed. */
  write: (path: string, bytes: Uint8Array) => Promise<string | undefined>;
};

const said = (text: string, isError = false): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  ...(isError && { isError }),
});

export async function saveAttachments(
  args: JsonObject,
  { list, fetch, write }: Machine,
): Promise<ToolExecutionResult> {
  const messageId = typeof args["messageId"] === "string" ? args["messageId"].trim() : "";
  if (!/^[\w-]+$/.test(messageId)) {
    return said(
      "messageId is required: the email's id, as get_message or get_thread gives it.",
      true,
    );
  }
  const given = typeof args["folder"] === "string" ? args["folder"].trim() : "";
  const folder = `${(given === "" ? FOLDER : given).replace(/(?<=.)\/+$/, "")}/${messageId}`;
  const asked = Array.isArray(args["partIds"]) ? args["partIds"].map(String) : undefined;
  const listed = await list(messageId);
  if ("problem" in listed) {
    return said(`Gmail did not open this email: ${listed.problem}`, true);
  }
  const names = namesOnDisk(listed.files);
  const files = listed.files.map((file, index) => ({ file, name: names[index] ?? file.partId }));
  const wanted = files.filter(({ file }) => asked === undefined || asked.includes(file.partId));
  const missing = asked?.filter((id) => !files.some(({ file }) => file.partId === id)) ?? [];
  const lines: Array<string> = [];
  let isFailed = missing.length > 0;
  for (const { file, name } of wanted) {
    const path = `${folder}/${name}`;
    let problem: string | undefined;
    let size = 0;
    try {
      const answer =
        "data" in file
          ? new Response(bytesOf(fromBase64Url(file.data)))
          : await fetch(messageId, file.attachmentId);
      if (answer.ok) {
        const bytes = new Uint8Array(await answer.arrayBuffer());
        size = bytes.byteLength;
        problem = await write(path, bytes);
      } else {
        problem = await answer.text();
      }
    } catch (error) {
      problem = formatError(error);
    }
    isFailed ||= problem !== undefined;
    lines.push(
      problem === undefined
        ? `Saved ${path} (${file.mimeType}, ${size} bytes, part ${file.partId})`
        : `Could not save ${name} (part ${file.partId}): ${problem}`,
    );
  }
  if (missing.length > 0) {
    const there = files.map(({ file, name }) => `${file.partId} (${name})`).join(", ");
    lines.push(`No file in part ${missing.join(", ")}. This email has: ${there || "no files"}.`);
  }
  return said(lines.join("\n") || "This email has no files attached.", isFailed);
}
