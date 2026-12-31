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

// agent-default (not a user rule): 2026-12-29 — pi-env times out its hello after 60 s, but pings can keep
// a daemon that never answers a terminal request alive indefinitely.
const HANDSHAKE_MS = 60_000;

async function handshake<T>(connection: Connection, request: () => Promise<T>): Promise<T> {
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => timeout.reject(new Error("The sandbox terminal did not respond in time")),
    HANDSHAKE_MS,
  );
  try {
    return await Promise.race([request(), timeout.promise]);
  } catch (error) {
    // Connection.close waits for its transport, which may itself be the stalled request.
    void connection.close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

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
  await handshake(connection, async () => {
    for (const terminal of await listTerminals(connection, scope)) {
      await forget(connection, scope, terminal.id);
    }
    await connection.close();
  });
}

type ReplayCutoverPhase =
  | { readonly kind: "replaying"; readonly end: number; next: number | undefined }
  | { readonly kind: "live"; next: number | undefined }
  | { readonly kind: "closed" };

/** A shell whose process and recent output live in the sandbox, not in the agent's object. */
export async function openShell(
  connect: Connect,
  scope: string,
  resume: boolean,
  options: Omit<TerminalOptions, "onData" | "keep">,
): Promise<ShellProcess> {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const output = writable.getWriter();
  let opened = false;
  const connection = connect(() => (opened ? output.ready : Promise.resolve()));
  return handshake(connection, async () => {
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
    let phase: ReplayCutoverPhase =
      end > 0
        ? { kind: "replaying", end, next: undefined }
        : { kind: "live", next: previous === undefined ? 0 : undefined };
    const onData = (bytes: Uint8Array, offset: number) => {
      if (phase.kind === "closed") {
        return;
      }
      // A pi-env holder skips ahead when a slow attachment falls outside its 4 MiB ring.
      if (phase.next !== undefined && offset !== phase.next) {
        phase = { kind: "closed" };
        void connection.close();
        return;
      }
      const after = offset + bytes.byteLength;
      if (phase.kind === "replaying") {
        if (after <= phase.end) {
          replay.push(bytes);
          if (after === phase.end) {
            phase = { kind: "live", next: after };
            replayed.resolve();
          } else {
            phase.next = after;
          }
          return;
        }
        const split = phase.end - offset;
        phase = { kind: "live", next: after };
        if (split > 0) {
          replay.push(bytes.subarray(0, split));
          replayed.resolve();
          void output.write(bytes.subarray(split)).catch(() => connection.close());
        } else {
          replayed.resolve();
          void output.write(bytes).catch(() => connection.close());
        }
        return;
      }
      phase.next = after;
      void output.write(bytes).catch(() => connection.close());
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
        phase = { kind: "closed" };
        await connection.close();
        await output.close();
      }
    })();
    opened = true;
    return {
      replay,
      stdout: readable,
      exitCode,
      write: (bytes) => remote.write(bytes),
      close: () => remote.close(),
      resize: (cols, rows) => remote.resize(cols, rows),
    };
  });
}
