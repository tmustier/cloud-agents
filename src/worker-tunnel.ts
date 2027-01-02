import { FRAME_BYTES, WINDOW } from "./network";

export type TunnelSocket = {
  readonly opened: Promise<unknown>;
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  close(): Promise<void>;
};

export type TunnelProxy = {
  send(data: string | Uint8Array): void;
  close(): void;
};

export type Tunnel = {
  received(data: string | ArrayBuffer): void;
  stop(): void;
};

type WorkerTunnelPhase = "connecting" | "connected" | "closed";

export function relayTunnel(
  proxy: TunnelProxy,
  socket: TunnelSocket,
  done: (status: number, bytes: number) => void,
): Tunnel {
  let bytes = 0;
  let credits = WINDOW;
  let wake: (() => void) | undefined;
  let phase: WorkerTunnelPhase = "connecting";
  const writer = socket.writable.getWriter();
  let uploaded = Promise.resolve();
  const stop = (isProxyThere: boolean) => {
    if (phase === "closed") {
      return;
    }
    const wasConnected = phase === "connected";
    phase = "closed";
    wake?.();
    done(wasConnected ? 200 : 502, bytes);
    void socket.close().catch(() => {});
    if (isProxyThere) {
      if (!wasConnected) {
        proxy.send(JSON.stringify({ status: 502 }));
      }
      proxy.close();
    }
  };
  const download = async () => {
    await socket.opened;
    if (phase !== "connecting") {
      return;
    }
    phase = "connected";
    proxy.send(JSON.stringify({ status: 200, window: WINDOW, frameBytes: FRAME_BYTES }));
    const reader = socket.readable.getReader();
    for (;;) {
      const { done: ended, value } = await reader.read();
      if (ended || phase !== "connected") {
        return;
      }
      for (let offset = 0; offset < value.length; offset += FRAME_BYTES) {
        while (credits === 0 && phase === "connected") {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        if (phase !== "connected") {
          return;
        }
        credits--;
        const frame = value.subarray(offset, offset + FRAME_BYTES);
        bytes += frame.length;
        proxy.send(frame);
      }
    }
  };
  void download()
    .catch(() => {})
    .finally(() => stop(true));
  return {
    received(data) {
      if (phase === "closed") {
        return;
      }
      if (data === "credit") {
        if (credits < WINDOW) {
          credits++;
        }
        wake?.();
      } else if (
        typeof data === "string" ||
        phase !== "connected" ||
        data.byteLength === 0 ||
        data.byteLength > FRAME_BYTES
      ) {
        stop(true);
      } else {
        bytes += data.byteLength;
        uploaded = uploaded
          .then(async () => {
            await writer.write(new Uint8Array(data));
            if (phase === "connected") {
              proxy.send("credit");
            }
          })
          .catch(() => stop(true));
      }
    },
    stop: () => stop(false),
  };
}

export function webSocketTunnel(
  socket: TunnelSocket,
  done: (status: number, bytes: number) => void,
  waitUntil: (promise: Promise<void>) => void,
): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.binaryType = "arraybuffer";
  const { promise: closed, resolve } = Promise.withResolvers<void>();
  const tunnel = relayTunnel(
    {
      send: (data) => server.send(data),
      close: () => server.close(1000),
    },
    socket,
    (status, bytes) => {
      done(status, bytes);
      resolve();
    },
  );
  server.addEventListener("message", ({ data }: { data: string | ArrayBuffer }) =>
    tunnel.received(data),
  );
  server.addEventListener("close", () => tunnel.stop());
  server.addEventListener("error", () => tunnel.stop());
  waitUntil(closed);
  return new Response(null, { status: 101, webSocket: client });
}
