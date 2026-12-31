import { createServer, STATUS_CODES } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

export type ProxyConnectionPhase =
  | "connecting"
  | "directConnecting"
  | "direct"
  | "relayed"
  | "closed";

type RelaySocket = Pick<WebSocket, "binaryType" | "readyState" | "send" | "close"> & {
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
};

export function attachBrowserProxyConnection(
  authority: string,
  browser: Duplex,
  head: Buffer,
  connections: Set<Duplex>,
  deps: {
    openRelay?: (authority: string) => RelaySocket;
    openDirect?: (port: number, host: string) => Duplex;
  } = {},
) {
  connections.add(browser);
  const openRelay =
    deps.openRelay ??
    ((target: string) =>
      // agent-default (not a user rule): 2026-12-26 — intercepted TEST-NET-1 address, never a public relay.
      new WebSocket("ws://192.0.2.1/browser-connect", {
        headers: { "x-browser-connect": target },
      }));
  const openDirect = deps.openDirect ?? ((port: number, host: string) => connect(port, host));
  const relay = openRelay(authority);
  relay.binaryType = "arraybuffer";
  let phase: ProxyConnectionPhase = "connecting";
  let credits = 0;
  let wake: (() => void) | undefined;

  function refuse(status: number) {
    const establishedAlready = phase === "direct" || phase === "relayed";
    phase = "closed";
    wake?.();
    if (establishedAlready) {
      browser.destroy();
    } else if (!browser.writableEnded) {
      browser.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`);
    }
    relay.close();
  }

  function established(next: "direct" | "relayed") {
    phase = next;
    browser.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) browser.unshift(head);
  }

  browser.on("error", () => browser.destroy());
  browser.on("end", () => browser.destroy());
  browser.on("close", () => {
    phase = "closed";
    connections.delete(browser);
    relay.close();
    wake?.();
  });
  relay.onclose = () => {
    if (phase === "direct" || phase === "directConnecting" || phase === "closed") {
      return;
    }
    const wasRelayed = phase === "relayed";
    phase = "closed";
    wake?.();
    if (!browser.writableEnded) {
      if (wasRelayed) browser.end();
      else browser.end(`HTTP/1.1 502 ${STATUS_CODES[502]}\r\nConnection: close\r\n\r\n`);
    }
  };
  relay.onerror = () => refuse(502);
  relay.onmessage = ({ data }: { data: unknown }) => {
    if (browser.destroyed || phase === "closed") return;
    if (data === "direct") {
      if (phase !== "connecting") {
        refuse(502);
        return;
      }
      phase = "directConnecting";
      const url = new URL(`https://${authority}`);
      const socket = openDirect(Number(url.port || 443), url.hostname.replaceAll(/^\[|\]$/g, ""));
      socket.on("error", () => refuse(502));
      browser.on("close", () => socket.destroy());
      socket.once("connect", () => {
        if (phase !== "directConnecting" || browser.destroyed) {
          socket.destroy();
          return;
        }
        established("direct");
        browser.pipe(socket).pipe(browser);
      });
    } else if (data === "credit") {
      if (phase !== "relayed") {
        refuse(502);
        return;
      }
      credits++;
      wake?.();
    } else if (typeof data === "string") {
      if (phase !== "connecting") {
        refuse(502);
        return;
      }
      let parsed: { status?: unknown; window?: unknown; frameBytes?: unknown };
      try {
        parsed = JSON.parse(data);
      } catch {
        refuse(502);
        return;
      }
      if (
        typeof parsed.status !== "number" ||
        parsed.status !== 200 ||
        typeof parsed.window !== "number" ||
        typeof parsed.frameBytes !== "number" ||
        parsed.frameBytes <= 0
      ) {
        refuse(typeof parsed.status === "number" ? parsed.status : 502);
        return;
      }
      const { window, frameBytes } = parsed;
      established("relayed");
      credits = window;
      const upload = async () => {
        for await (const chunk of browser) {
          if (!Buffer.isBuffer(chunk)) throw new Error("Expected TCP data");
          for (let offset = 0; offset < chunk.length; offset += frameBytes) {
            while (!credits && phase === "relayed" && !browser.destroyed) {
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
            }
            if (phase !== "relayed" || browser.destroyed) return;
            credits--;
            relay.send(chunk.subarray(offset, offset + frameBytes));
          }
        }
      };
      void upload().catch(() => browser.destroy());
    } else if (data instanceof ArrayBuffer) {
      if (phase !== "relayed") {
        refuse(502);
        return;
      }
      browser.write(new Uint8Array(data), () => {
        if (phase === "relayed" && relay.readyState === WebSocket.OPEN) relay.send("credit");
      });
    }
  };
  return {
    get phase(): ProxyConnectionPhase {
      return phase;
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const connections = new Set<Duplex>();
  process.on("SIGUSR2", () => {
    for (const browser of connections) browser.destroy();
  });

  const proxy = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/ready") {
      response.end(`browser-proxy:${process.pid}`);
    } else {
      response.writeHead(405).end();
    }
  });
  proxy.on("connect", (request, browser, head) => {
    const authority = request.url;
    if (!authority) {
      browser.destroy();
      return;
    }
    attachBrowserProxyConnection(authority, browser, head, connections);
  });
  // agent-default (not a user rule): 2026-12-26 — loopback only, next to the desktop gateway.
  proxy.listen(7421, "127.0.0.1");
}
