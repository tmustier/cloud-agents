import type { NetworkMessage, NetworkRoute } from "./runner-protocol";
import { encodeRunnerDataFrame, isTunnelPort } from "./runner-protocol";
import { NetworkStream, FRAME_BYTES, WINDOW } from "./network";

// agent-default (not a user rule): 2026-12-26 — give up if a runner stops answering before headers or CONNECT.
const OPEN_MS = 120_000;

export async function selectTunnel<T extends { sharesNetwork(tunnel: boolean): Promise<boolean> }>(
  route: NetworkRoute,
  runners: Array<string>,
  port: number,
  getRunner: (id: string) => T,
): Promise<T | 403 | 503 | "direct"> {
  if (route === "off") {
    return "direct";
  }
  const candidates = runners.map((id) => getRunner(id));
  const ready = await Promise.all(candidates.map((runner) => runner.sharesNetwork(true)));
  const index = ready.indexOf(true);
  if (index !== -1) {
    const runner = candidates[index];
    if (runner !== undefined) {
      return isTunnelPort(port) ? runner : 403;
    }
  }
  return route === "on" ? "direct" : 503;
}

type TunnelPhase = "connecting" | "connected" | "closed";
type RequestPhase = "awaitingResponse" | "streaming" | "closed";

export class RunnerNetwork {
  readonly #tunnels = new Map<
    string,
    {
      agentId: string;
      control: (message: NetworkMessage) => void;
      data: (bytes: Uint8Array) => void;
      stop: (status?: number) => void;
    }
  >();
  readonly #requests = new Map<
    string,
    {
      stream: NetworkStream;
      phase: RequestPhase;
      respond: (response: Response) => void;
      stop: (status?: number) => void;
    }
  >();

  fetch(ws: WebSocket, request: Request): Promise<Response> {
    const id = `net:${crypto.randomUUID()}`;
    const { promise, resolve } = Promise.withResolvers<Response>();
    const stop = (status = 502) => {
      const entry = this.#requests.get(id);
      if (entry === undefined) {
        return;
      }
      this.#requests.delete(id);
      entry.phase = "closed";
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
    const timer = setTimeout(stop, OPEN_MS);
    const stream = new NetworkStream(ws, id, stop);
    this.#requests.set(id, {
      stream,
      phase: "awaitingResponse",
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

  tunnel(
    daemon: WebSocket,
    browser: WebSocket,
    agentId: string,
    authority: string,
    log: (status: number, bytes: number) => void,
  ): void {
    const id = `net:${crypto.randomUUID()}`;
    let bytes = 0;
    let phase: TunnelPhase = "connecting";
    let upload = WINDOW;
    let download = WINDOW;
    const stop = (status = 502) => {
      if (phase === "closed" || !this.#tunnels.delete(id)) {
        return;
      }
      const wasConnected = phase === "connected";
      phase = "closed";
      clearTimeout(timer);
      log(wasConnected ? 200 : status, bytes);
      if (daemon.readyState === WebSocket.OPEN) {
        daemon.send(JSON.stringify({ type: "cancel", id }));
      }
      if (browser.readyState === WebSocket.OPEN) {
        if (!wasConnected) {
          browser.send(JSON.stringify({ status }));
        }
        browser.close(1000);
      }
    };
    const timer = setTimeout(stop, OPEN_MS);
    this.#tunnels.set(id, {
      agentId,
      stop,
      control(message) {
        if (message.type === "response" && message.status === 200 && phase === "connecting") {
          clearTimeout(timer);
          phase = "connected";
          browser.send(JSON.stringify({ status: 200, window: WINDOW, frameBytes: FRAME_BYTES }));
        } else if (message.type === "credit" && phase === "connected" && upload < WINDOW) {
          upload++;
          browser.send("credit");
        } else {
          stop(message.type === "denied" ? 403 : 502);
        }
      },
      data(chunk) {
        if (phase !== "connected" || !download || !chunk.length || chunk.length > FRAME_BYTES) {
          stop();
          return;
        }
        bytes += chunk.length;
        download--;
        browser.send(chunk);
      },
    });
    browser.binaryType = "arraybuffer";
    browser.addEventListener("message", ({ data }: { data: string | ArrayBuffer }) => {
      if (phase !== "connected" || !this.#tunnels.has(id) || daemon.readyState !== WebSocket.OPEN) {
        stop();
      } else if (data === "credit" && download < WINDOW) {
        download++;
        daemon.send(JSON.stringify({ type: "credit", id }));
      } else if (
        typeof data !== "string" &&
        upload &&
        data.byteLength &&
        data.byteLength <= FRAME_BYTES
      ) {
        upload--;
        bytes += data.byteLength;
        daemon.send(encodeRunnerDataFrame(id, new Uint8Array(data)));
      } else {
        stop();
      }
    });
    browser.addEventListener("close", () => stop());
    browser.addEventListener("error", () => stop());
    daemon.send(JSON.stringify({ type: "connect", id, authority }));
  }

  closeTunnels(agentId?: string): void {
    for (const tunnel of this.#tunnels.values()) {
      if (agentId === undefined || agentId === tunnel.agentId) {
        tunnel.stop();
      }
    }
  }

  control(message: NetworkMessage): void {
    const request = this.#requests.get(message.id);
    if (request === undefined) {
      this.#tunnels.get(message.id)?.control(message);
      return;
    }
    if (message.type === "credit") {
      request.stream.credit();
    }
    if (message.type === "failed" || message.type === "denied") {
      request.stop(message.type === "denied" ? 403 : 502);
    }
    if (message.type === "response" && request.phase === "awaitingResponse") {
      const { status, headers } = message;
      try {
        request.phase = "streaming";
        const body = [204, 205, 304].includes(status) ? null : request.stream.body;
        request.respond(new Response(body, { status, headers, encodeBody: "manual" }));
      } catch {
        request.stop();
      }
    }
  }

  data(id: string, bytes: Uint8Array): void {
    const request = this.#requests.get(id);
    if (request === undefined) {
      this.#tunnels.get(id)?.data(bytes);
      return;
    }
    if (request.phase !== "streaming") {
      request.stop();
      return;
    }
    try {
      request.stream.receive(bytes);
      if (bytes.length === 0) {
        request.phase = "closed";
        request.stream.stopSending();
        this.#requests.delete(id);
      }
    } catch {
      request.stop();
    }
  }

  disconnect(): void {
    this.closeTunnels();
    for (const request of this.#requests.values()) {
      request.stop();
    }
  }
}
