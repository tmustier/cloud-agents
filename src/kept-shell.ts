import {
  attachTerminal,
  closeTerminal,
  listTerminals,
  openTerminal,
  RemoteError,
} from "@earendil-works/pi-env";
import type { Connection, TerminalOptions } from "@earendil-works/pi-env";
import { formatError } from "./parse";
import { REPLAY_BYTES } from "./terminal";
import type { ShellProcess } from "./terminal";

/** A dedicated daemon, so that a slow viewer does not stall tool calls on the same machine. */
type Connect = (drain: () => Promise<void>) => Connection;

async function forget(connection: Connection, scope: string, id: string): Promise<void> {
  try {
    await closeTerminal(connection, scope, id);
  } catch (error) {
    if (!(error instanceof RemoteError && error.code === "ENOENT")) {
      throw error;
    }
  }
}

/** Ends the CLI's shell when its grace period ran out in a different incarnation of its object. */
export async function expireShell(connection: Connection, scope: string): Promise<void> {
  try {
    for (const terminal of await listTerminals(connection, scope)) {
      await forget(connection, scope, terminal.id);
    }
  } finally {
    await connection.close();
  }
}

/** A shell whose process and recent output live in the sandbox, not in the agent's object. */
export async function openShell(
  connect: Connect,
  scope: string,
  resume: boolean,
  options: Omit<TerminalOptions, "onData" | "keep">,
): Promise<ShellProcess> {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const output = writable.getWriter();
  const connection = connect(() => output.ready);
  try {
    const all = await listTerminals(connection, scope);
    const previous = resume ? all.findLast((item) => item.exitCode === null) : undefined;
    for (const item of all) {
      if (item !== previous) {
        await forget(connection, scope, item.id);
      }
    }
    const end = previous?.end ?? 0;
    const replay: Array<Uint8Array> = [];
    const replayed = Promise.withResolvers<void>();
    let next = previous === undefined ? 0 : undefined;
    const onData = (bytes: Uint8Array, offset: number) => {
      // A pi-env holder skips ahead when a slow attachment falls outside its 4 MiB ring.
      if (next !== undefined && offset !== next) {
        void connection.close();
        return;
      }
      next = offset + bytes.byteLength;
      if (offset < end) {
        replay.push(bytes);
      } else {
        void output.write(bytes).catch(() => connection.close());
      }
      if (end > 0 && next >= end) {
        replayed.resolve();
      }
    };
    const remote =
      previous === undefined
        ? await openTerminal(connection, { ...options, keep: { scope }, onData })
        : await attachTerminal(connection, {
            scope,
            id: previous.id,
            from: Math.max(0, end - REPLAY_BYTES),
            onData,
          });
    if (end > 0) {
      await Promise.race([replayed.promise, remote.exited]);
    }
    const exitCode = (async () => {
      try {
        const code = await remote.exited.catch(() => undefined);
        if (code !== undefined && remote.kept !== undefined) {
          await forget(connection, scope, remote.kept).catch((error: unknown) => {
            // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
            console.log(
              JSON.stringify({ event: "shell_cleanup_failed", error: formatError(error) }),
            );
          });
        }
        return code;
      } finally {
        await connection.close();
        await output.close();
      }
    })();
    return {
      replay,
      stdout: readable,
      exitCode,
      write: (bytes) => remote.write(bytes),
      close: () => remote.close(),
      resize: (cols, rows) => remote.resize(cols, rows),
    };
  } catch (error) {
    await connection.close();
    throw error;
  }
}
