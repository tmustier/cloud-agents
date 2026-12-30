import type { Context } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { FileRecord } from "./protocol";

/** Beside the agent's folder, whose backups they would only make larger: they can be fetched again. */
const ATTACHMENTS = "/cloud/attachments";
const NAMED = /\/cloud\/attachments\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})/g;

/** Where an attached file is on an agent's sandbox, once something there names it. */
export const attachmentPath = ({ id, name }: Pick<FileRecord, "id" | "name">): string =>
  `${ATTACHMENTS}/${id}/${name.replaceAll(/[\p{Cc}/\\]/gu, "_")}`;

/** The ids of the attached files whose paths `text` names. */
export const attachmentsIn = (text: string): Array<string> => [
  ...new Set([...text.matchAll(NAMED)].flatMap(([, id]) => id ?? [])),
];

// agent-default (not a user rule): 2026-12-30 — how much of a file is written to a machine at a time, in bytes: the agent's
// object can't hold all of a large one, and holds two parts at once.
const PART_BYTES = 16_000_000;

type Stored = Pick<FileRecord, "id" | "name" | "size" | "r2Key">;
type Machine = Pick<ExecutionEnv, "writeFile" | "appendFile">;

/** Writes a stored file to `path` on a machine, and says why when it can't. */
export async function saveFile(
  files: Pick<R2Bucket, "get">,
  file: Stored,
  path: string,
  machine: Machine,
  context: Context,
): Promise<string | undefined> {
  const read = async (offset: number): Promise<Uint8Array | undefined> => {
    const length = Math.min(file.size - offset, PART_BYTES);
    if (length <= 0) {
      return new Uint8Array();
    }
    const object = await files.get(file.r2Key, { range: { offset, length } });
    return object === null ? undefined : new Uint8Array(await object.arrayBuffer());
  };
  let part = await read(0);
  for (let at = 0; at === 0 || at < file.size; at += PART_BYTES) {
    if (part === undefined) {
      return `File ${file.id} is missing from R2 storage.`;
    }
    const [written, next] = await Promise.all([
      at === 0 ? machine.writeFile(path, part, context) : machine.appendFile(path, part, context),
      read(at + PART_BYTES),
    ]);
    if (!written.ok) {
      return `Could not save to ${path}: ${written.error.message}`;
    }
    part = next;
  }
  return undefined;
}

/** Brings attached files to a sandbox, each once: another call that names one meanwhile waits for the same copy. */
export class Attachments {
  readonly #coming = new Map<string, Promise<string | undefined>>();

  /** Has `file` at its path, unless something is there already, which the agent may have changed. */
  async bring(
    files: Pick<R2Bucket, "get">,
    file: Stored,
    machine: Machine & Pick<ExecutionEnv, "exists" | "createDir" | "renameFile">,
    context: Context,
  ): Promise<string | undefined> {
    const known = this.#coming.get(file.id);
    if (known !== undefined) {
      return known;
    }
    const path = attachmentPath(file);
    const copy = async () => {
      const there = await machine.exists(path, context);
      if (there.ok && there.value) {
        return undefined;
      }
      await machine.createDir(`${ATTACHMENTS}/${file.id}`, { recursive: true }, context);
      const unfinished = `${ATTACHMENTS}/${file.id}/.unfinished`;
      const problem = await saveFile(files, file, unfinished, machine, context);
      if (problem !== undefined) {
        return problem;
      }
      const moved = await machine.renameFile(unfinished, path, context);
      return moved.ok ? undefined : `Could not save to ${path}: ${moved.error.message}`;
    };
    const coming = copy().finally(() => this.#coming.delete(file.id));
    this.#coming.set(file.id, coming);
    return coming;
  }
}
