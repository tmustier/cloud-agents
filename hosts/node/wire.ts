import { request } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { deserialize, serialize } from "node:v8";
import { type Call, decoded, encoded, errorFromWire, errorToWire, isRefused, lostOnTheWay, NotThere } from "./calls.ts";
import type { Peer } from "./logged.ts";

type Any = any;

/**
 * Calls between two servers over one connection that stays open: each frame is its length, what it is, the call it
 * belongs to, and its bytes. A call costs its bytes and one trip, where a request over HTTP cost five times that.
 */
const CALL = 1;
const DATA = 2;
const RESPONSE = 3;
const STREAM = 4;
const CHUNK = 5;
const END = 6;
const ERROR = 7;
const NOT_THERE = 8;
const CANCEL = 9;
const BROKEN = 10;
const NONE = new Uint8Array();

const send = (socket: Duplex, type: number, id: number, bytes: Uint8Array = NONE): boolean => {
  const head = Buffer.allocUnsafe(9);
  head.writeUInt32BE(bytes.length + 5, 0);
  head.writeUInt8(type, 4);
  head.writeUInt32BE(id, 5);
  socket.cork();
  socket.write(head);
  const isRoom = socket.write(bytes);
  socket.uncork();
  return isRoom;
};

function receive(socket: Duplex, first: Buffer, frame: (type: number, id: number, bytes: Buffer) => void): void {
  let kept: Buffer = first;
  const take = (more: Buffer) => {
    kept = kept.length === 0 ? more : Buffer.concat([kept, more]);
    for (;;) {
      if (kept.length < 4) {
        return;
      }
      const length = kept.readUInt32BE(0);
      if (kept.length < 4 + length) {
        return;
      }
      frame(kept.readUInt8(4), kept.readUInt32BE(5), kept.subarray(9, 4 + length));
      kept = kept.subarray(4 + length);
    }
  };
  socket.on("data", take);
  take(Buffer.alloc(0));
}

type Waiting = { resolve(made: Any): void; reject(why: unknown): void; body?: ReadableStreamDefaultController<Uint8Array> };

/** The calls of this server to `peer`. */
export function wireTo(peer: Peer, key: string): { call(call: Call): Promise<Any>; end(): void } {
  let open: Promise<Duplex> | undefined;
  let hangUp = () => {};
  let next = 1;
  const waiting = new Map<number, Waiting>();
  const connect = () =>
    new Promise<Duplex>((resolve, reject) => {
      const asked = request(`${peer.address}/__host/wire`, { headers: { connection: "Upgrade", upgrade: "host-wire", "x-host-key": key } });
      hangUp = () => void asked.destroy(new Error("The server fell silent"));
      asked.once("upgrade", (_, socket, first) => {
        (socket as Socket).setNoDelay(true);
        const ended = (why?: unknown) => {
          open = undefined;
          for (const one of waiting.values()) {
            one.reject(lostOnTheWay(why));
            one.body?.error(lostOnTheWay(why));
          }
          waiting.clear();
        };
        socket.once("close", ended).once("error", ended);
        hangUp = () => void socket.destroy();
        const streamOf = (id: number) =>
          new ReadableStream<Uint8Array>({
            start: (body) => {
              const one = waiting.get(id);
              if (one !== undefined) {
                one.body = body;
              }
            },
            cancel: () => {
              waiting.delete(id);
              send(socket, CANCEL, id);
            },
          });
        receive(socket, first, (type, id, bytes) => {
          const one = waiting.get(id);
          if (one === undefined) {
            return;
          }
          if (type === CHUNK) {
            one.body?.enqueue(new Uint8Array(bytes));
            return;
          }
          if (type === RESPONSE) {
            const { status, headers, hasBody } = deserialize(bytes);
            if (!hasBody) {
              waiting.delete(id);
            }
            one.resolve(new Response(hasBody ? streamOf(id) : null, { status, headers }));
          } else if (type === STREAM) {
            one.resolve(streamOf(id));
          } else {
            waiting.delete(id);
            if (type === DATA) {
              one.resolve(deserialize(bytes));
            } else if (type === END) {
              one.body?.close();
            } else if (type === BROKEN) {
              one.body?.error(errorFromWire(deserialize(bytes)));
            } else if (type === NOT_THERE) {
              one.reject(new NotThere(false, deserialize(bytes) ?? undefined));
            } else {
              one.reject(errorFromWire(deserialize(bytes)));
            }
            return;
          }
        });
        resolve(socket);
      });
      asked.once("response", (answer) => reject(lostOnTheWay(new Error(`The server answered ${answer.statusCode}`))));
      asked.once("error", (error) => reject(isRefused(error) ? new NotThere(true) : lostOnTheWay(error)));
      asked.end();
    });
  return {
    call: async (call) => {
      const bytes = await encoded(call);
      const socket = await (open ??= connect().catch((error) => {
        open = undefined;
        throw error;
      }));
      const id = next++;
      return await new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        send(socket, CALL, id, bytes);
      });
    },
    /** Ends what waits for an answer of a server that gives none: a connection to a machine that vanished stays open. */
    end: () => hangUp(),
  };
}

/** The calls of another server to this one, over a connection it opened. */
export function serveWire(socket: Duplex, first: Buffer, serve: (call: Call) => Promise<Any>): void {
  (socket as Socket).setNoDelay(true);
  const sending = new Map<number, ReadableStreamDefaultReader<Uint8Array>>();
  const pump = async (id: number, body: ReadableStream<Uint8Array>) => {
    const reader = body.getReader();
    sending.set(id, reader);
    try {
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        if (!send(socket, CHUNK, id, part.value) && !socket.destroyed) {
          await new Promise((resolve) => void socket.once("drain", resolve).once("close", resolve));
        }
      }
      send(socket, END, id);
    } catch (error) {
      send(socket, BROKEN, id, serialize(errorToWire(error)));
    } finally {
      sending.delete(id);
    }
  };
  receive(socket, first, (type, id, bytes) => {
    if (type === CANCEL) {
      void sending.get(id)?.cancel().catch(() => {});
      return;
    }
    void (async () => {
      try {
        const made = await serve(decoded(bytes));
        if (made instanceof Response) {
          send(socket, RESPONSE, id, serialize({ status: made.status, headers: [...made.headers], hasBody: made.body !== null }));
          if (made.body !== null) {
            await pump(id, made.body);
          }
        } else if (made instanceof ReadableStream) {
          send(socket, STREAM, id);
          await pump(id, made);
        } else {
          send(socket, DATA, id, serialize(made));
        }
      } catch (error) {
        if (error instanceof NotThere) {
          send(socket, NOT_THERE, id, serialize(error.holder ?? null));
        } else {
          send(socket, ERROR, id, serialize(errorToWire(error)));
        }
      }
    })();
  });
  const ended = () => {
    for (const reader of sending.values()) {
      void reader.cancel().catch(() => {});
    }
  };
  socket.once("close", ended).once("error", ended);
}
