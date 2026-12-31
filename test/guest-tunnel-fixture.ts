import type { BrokenRequest } from "../src/guest-tunnel";
import { guestTunnel } from "../src/guest-tunnel";

function frame(id: number, type: string, bytes = Buffer.alloc(0)) {
  const header = Buffer.alloc(9);
  header.writeUInt32BE(5 + bytes.length);
  header.writeUInt32BE(id, 4);
  header.write(type, 8);
  return Buffer.concat([header, bytes]);
}
const ready = frame(0, "Y");
function start(
  id: number,
  override: {
    method?: string;
    body?: boolean;
    url?: string;
    headers?: Array<[string, string | boolean]>;
  } = {},
) {
  return frame(
    id,
    "Q",
    Buffer.from(
      JSON.stringify({
        url: `https://example.org/${id}`,
        headers: [],
        method: "GET",
        body: false,
        ...override,
      }),
    ),
  );
}
function fixture(
  send: (request: Request) => Promise<Response>,
  drain?: () => Promise<void>,
  budget?: Parameters<typeof guestTunnel>[3],
) {
  const input = new TransformStream<Uint8Array, Uint8Array>();
  const messages: Array<{ id: number; type: string; data: Buffer }> = [];
  const writes: Array<number> = [];
  let notify = Promise.withResolvers<void>();
  const output = new WritableStream<Uint8Array>({
    async write(chunk: Uint8Array) {
      const bytes = Buffer.from(chunk);
      writes.push(bytes.length);
      for (let offset = 0; offset < bytes.length;) {
        const end = offset + 4 + bytes.readUInt32BE(offset);
        if (end > bytes.length || end < offset + 9) {
          throw new Error("Split output frame");
        }
        messages.push({
          id: bytes.readUInt32BE(offset + 4),
          type: bytes.toString("latin1", offset + 8, offset + 9),
          data: bytes.subarray(offset + 9, end),
        });
        offset = end;
      }
      notify.resolve();
      notify = Promise.withResolvers<void>();
      await drain?.();
    },
  });
  const broken: Array<BrokenRequest> = [];
  const tunnel = guestTunnel(input.readable, output, send, budget, (request) =>
    broken.push(request),
  );
  const guest = input.writable.getWriter();
  return {
    ...tunnel,
    guest,
    broken,
    writes,
    messages,
    async wait(id: number, type: string) {
      while (!messages.some((m) => m.id === id && m.type === type)) {
        await notify.promise;
      }
      return messages.filter((m) => m.id === id);
    },
    async close() {
      await guest.close();
      await tunnel.closed;
    },
  };
}

export { frame, ready, start, fixture };
