import type { NetworkMessage } from "./runner-protocol";
import { NetworkStream } from "./network";

export class RunnerNetwork {
  readonly #requests = new Map<
    string,
    {
      stream: NetworkStream;
      respond?: (response: Response) => void;
      stop: (status?: number) => void;
    }
  >();

  fetch(ws: WebSocket, request: Request): Promise<Response> {
    const id = `net:${crypto.randomUUID()}`;
    const { promise, resolve } = Promise.withResolvers<Response>();
    const stop = (status = 502) => {
      if (!this.#requests.delete(id)) {
        return;
      }
      clearTimeout(timer);
      stream.close();
      resolve(
        new Response(
          status === 403
            ? "Home route refuses non-public destinations or unsupported requests"
            : "Home route failed",
          { status },
        ),
      );
      if (ws.readyState === WebSocket.OPEN) {
        stream.send({ type: "cancel", id });
      }
    };
    // agent-default (not a user rule): 2026-12-26 — give up if a runner stops answering before headers.
    const timer = setTimeout(stop, 120_000);
    const stream = new NetworkStream(ws, id, stop);
    this.#requests.set(id, {
      stream,
      respond: (response) => {
        clearTimeout(timer);
        resolve(response);
      },
      stop,
    });
    stream.send({
      type: "request",
      id,
      url: request.url,
      method: request.method,
      headers: [...request.headers],
    });
    if (request.body === null) {
      stream.end();
    } else {
      void request.body
        .pipeTo(
          new WritableStream<Uint8Array>({
            write: (chunk: Uint8Array) => stream.write(chunk),
            close: () => stream.end(),
          }),
        )
        .catch(() => stop());
    }
    return promise;
  }

  control(message: NetworkMessage): void {
    const request = this.#requests.get(message.id);
    if (request === undefined) {
      return;
    }
    if (message.type === "credit") {
      request.stream.credit();
    }
    if (message.type === "failed" || message.type === "denied") {
      request.stop(message.type === "denied" ? 403 : 502);
    }
    if (message.type === "response") {
      const { status, headers } = message;
      try {
        const body = [204, 205, 304].includes(status) ? null : request.stream.body;
        request.respond?.(new Response(body, { status, headers, encodeBody: "manual" }));
        request.respond = undefined;
      } catch {
        request.stop();
      }
    }
  }

  data(id: string, bytes: Uint8Array): void {
    const request = this.#requests.get(id);
    if (request === undefined) {
      return;
    }
    if (request.respond) {
      request.stop();
      return;
    }
    try {
      request.stream.receive(bytes);
      if (bytes.length === 0) {
        request.stream.stopSending();
        this.#requests.delete(id);
      }
    } catch {
      request.stop();
    }
  }

  disconnect(): void {
    for (const request of this.#requests.values()) {
      request.stop();
    }
  }
}
