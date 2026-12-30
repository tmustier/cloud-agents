import { relayTunnel } from "../src/worker-tunnel.ts";

function tunnel(opened: Promise<unknown> = Promise.resolve()) {
  const sent: Array<string | Uint8Array> = [];
  const fromRemote = new TransformStream<Uint8Array, Uint8Array>();
  const written: Array<Uint8Array> = [];
  const ended: Array<[number, number]> = [];
  const closed = { proxy: false, socket: false };
  const relay = relayTunnel(
    {
      send: (data) => void sent.push(typeof data === "string" ? data : data.slice()),
      close: () => {
        closed.proxy = true;
      },
    },
    {
      opened,
      readable: fromRemote.readable,
      writable: new WritableStream({ write: (chunk: Uint8Array) => void written.push(chunk) }),
      close: async () => {
        closed.socket = true;
      },
    },
    (status, bytes) => ended.push([status, bytes]),
  );
  return {
    sent,
    frames: () => sent.filter((data) => typeof data !== "string"),
    says: (data: string | ArrayBuffer) => relay.received(data),
    leaves: () => relay.stop(),
    remote: fromRemote.writable.getWriter(),
    written,
    ended,
    closed,
  };
}

export { tunnel };
