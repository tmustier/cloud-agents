import { createServer, STATUS_CODES } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";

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
  connections.add(browser);
  // agent-default (not a user rule): 2026-12-26 — intercepted TEST-NET-1 address, never a public relay.
  const relay = new WebSocket("ws://192.0.2.1/browser-connect", {
    headers: { "x-browser-connect": authority },
  });
  relay.binaryType = "arraybuffer";
  let ready = false;
  let direct = false;
  let credits = 0;
  let wake: (() => void) | undefined;
  function refuse(status: number) {
    if (ready) {
      browser.destroy();
    } else if (!browser.writableEnded) {
      browser.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`);
    }
  }
  function established() {
    ready = true;
    browser.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) browser.unshift(head);
  }
  browser.on("error", () => browser.destroy());
  browser.on("end", () => browser.destroy());
  browser.on("close", () => {
    connections.delete(browser);
    relay.close();
    wake?.();
  });
  relay.onclose = () => {
    if (!direct && !browser.writableEnded) {
      if (ready) browser.end();
      else refuse(502);
    }
  };
  relay.onerror = () => refuse(502);
  relay.onmessage = ({ data }: { data: unknown }) => {
    if (browser.destroyed) return;
    if (data === "direct") {
      direct = true;
      const url = new URL(`https://${authority}`);
      const socket = connect(Number(url.port || 443), url.hostname.replaceAll(/^\[|\]$/g, ""));
      socket.on("error", () => refuse(502));
      browser.on("close", () => socket.destroy());
      socket.once("connect", () => {
        established();
        browser.pipe(socket).pipe(browser);
      });
    } else if (data === "credit") {
      credits++;
      wake?.();
    } else if (typeof data === "string") {
      const { status, window, frameBytes }: { status: number; window: number; frameBytes: number } =
        JSON.parse(data);
      if (status !== 200) {
        refuse(status);
        return;
      }
      established();
      credits = window;
      const upload = async () => {
        for await (const chunk of browser) {
          if (!Buffer.isBuffer(chunk)) throw new Error("Expected TCP data");
          for (let offset = 0; offset < chunk.length; offset += frameBytes) {
            while (!credits && !browser.destroyed) {
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
            }
            if (browser.destroyed) return;
            credits--;
            relay.send(chunk.subarray(offset, offset + frameBytes));
          }
        }
      };
      void upload().catch(() => browser.destroy());
    } else if (data instanceof ArrayBuffer) {
      browser.write(new Uint8Array(data), () => {
        if (relay.readyState === WebSocket.OPEN) relay.send("credit");
      });
    }
  };
});
// agent-default (not a user rule): 2026-12-26 — loopback only, next to the desktop gateway.
proxy.listen(7421, "127.0.0.1");
