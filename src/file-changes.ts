import type { Context } from "@earendil-works/chord/context";
import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import type { ExecutionEnv, FileError, FileInfo, Result } from "@earendil-works/pi-durable/env";
import { ok } from "@earendil-works/pi-durable/env";
import { RemoteExecutionEnv } from "@earendil-works/pi-env";
import type { RemoteExecutionEnvOptions } from "@earendil-works/pi-env";

const READ_FILE = '[ -f "$1" ] && exec cat -- "$1"';

/** The environment of one `edit` or `write`, which asks a distant machine for as little as it can, one trip at a time. */
class FileChangeEnv extends RemoteExecutionEnv {
  /** What to wait for before looking up which file a path names; undefined when no other change is under way. */
  readonly #others: Promise<void> | undefined;
  #read: { path: string; text: Promise<string | undefined> } | undefined;

  constructor(options: RemoteExecutionEnvOptions, others: Promise<void> | undefined) {
    super(options);
    this.#others = others;
  }

  /** Pi asks this only to have changes of one file wait for each other, whatever path each was given. */
  override async canonicalPath(path: string, context: Context): Promise<Result<string, FileError>> {
    if (this.#others === undefined) {
      return ok(path);
    }
    const [found] = await Promise.all([super.canonicalPath(path, context), this.#others]);
    return found;
  }

  /** `edit` looks at a file right before it reads it, so the contents come along. */
  override async fileInfo(path: string, context: Context): Promise<Result<FileInfo, FileError>> {
    this.#read = { path, text: this.#contents(path, context) };
    return super.fileInfo(path, context);
  }

  override async readTextFile(path: string, context: Context): Promise<Result<string, FileError>> {
    const read = this.#read;
    this.#read = undefined;
    const text = read?.path === path ? await read.text : undefined;
    return text === undefined ? super.readTextFile(path, context) : ok(text);
  }

  async #contents(path: string, context: Context): Promise<string | undefined> {
    const chunks: Array<Uint8Array> = [];
    try {
      const { json } = await this.connection.request(
        "process",
        { cwd: "/", argv: ["sh", "-c", READ_FILE, "sh", path] },
        {
          ...(context.abortSignal !== undefined && { signal: context.abortSignal }),
          onEvent: (event, bytes) => {
            if (event.kind === "output" && event.stream === "stdout") {
              chunks.push(bytes);
            }
          },
        },
      );
      return json.exitCode === 0 ? Buffer.concat(chunks).toString("utf8") : undefined;
    } catch {
      return undefined;
    }
  }
}

/** The changes that `edit` and `write` make on one machine. */
export class FileChanges {
  #running = 0;
  #alone: Promise<void> | undefined;

  async run<T>(
    options: RemoteExecutionEnvOptions,
    change: (env: ExecutionEnv) => Promise<T>,
  ): Promise<T> {
    const isAlone = this.#running === 0;
    const ended = Promise.withResolvers<void>();
    const env = new FileChangeEnv(
      options,
      isAlone ? undefined : (this.#alone ?? Promise.resolve()),
    );
    if (isAlone) {
      this.#alone = ended.promise;
    }
    this.#running++;
    try {
      return await change(env);
    } finally {
      this.#running--;
      if (isAlone) {
        this.#alone = undefined;
      }
      ended.resolve();
    }
  }
}

/** `extension`, with each `edit` and `write` in the environment that `change` gives it. */
export function withFileChanges(
  extension: Extension<ToolRegistration>,
  change: <T>(work: (env: ExecutionEnv) => Promise<T>) => Promise<T>,
): Extension<ToolRegistration> {
  const tools = extension.tools?.map((tool): ToolRegistration =>
    tool.name === "edit" || tool.name === "write"
      ? {
          ...tool,
          execute: (args, api, context) =>
            change(async (env) => tool.execute(args, { ...api, env }, context)),
        }
      : tool,
  );
  return tools === undefined ? extension : { ...extension, tools };
}
