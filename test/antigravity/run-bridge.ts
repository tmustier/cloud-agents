import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { afterEach, expect, onTestFinished } from "vite-plus/test";
import { isJsonObject, parseJsonObject } from "../../src/parse.ts";

const BRIDGE = join(import.meta.dirname, "../../src/antigravity/bridge.mjs");
const STAND_IN = join(import.meta.dirname, "agy-stand-in.mjs");
export const TOKEN = "a-token-for-the-test";

type Received = { method: string; params: JsonObject };

const started: Array<ChildProcess> = [];
const folders: Array<string> = [];

afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill("SIGKILL");
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => {
        if (address !== null && typeof address === "object") {
          resolve(address.port);
        } else {
          reject(new Error("no port"));
        }
      });
    });
  });
}

/** A folder that is gone after the test. */
export function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "antigravity-bridge-"));
  folders.push(made);
  return made;
}

/** The real bridge with the stand-in for `agy`, until the test ends. */
export async function bridge(dir: string, env: Record<string, string> = {}) {
  const port = await freePort();
  const child = spawn("node", [BRIDGE], {
    env: {
      ...process.env,
      BRIDGE_TOKEN: TOKEN,
      BRIDGE_PORT: String(port),
      BRIDGE_HOST: "127.0.0.1",
      BRIDGE_DIR: join(dir, ".antigravity-bridge"),
      BRIDGE_CWD: dir,
      AGY_BIN: STAND_IN,
      HOME: dir,
      STAND_IN_DIR: dir,
      HTTPS_PROXY: "http://127.0.0.1:7421",
      ...env,
    },
    stdio: "inherit",
  });
  started.push(child);
  const url = `http://127.0.0.1:${port}`;

  async function call(method: string, path: string, body?: unknown, token = TOKEN) {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, json: text === "" ? {} : parseJsonObject(text) };
  }

  async function events(after = 0, wait = 0): Promise<Array<JsonObject>> {
    const { json } = await call("GET", `/events?after=${after}&wait=${wait}`);
    const list = json["events"];
    if (!Array.isArray(list)) {
      throw new TypeError("no events");
    }
    return list.filter(isJsonObject);
  }

  async function until(
    isThere: (event: JsonObject) => boolean,
    after = 0,
  ): Promise<Array<JsonObject>> {
    const seen: Array<JsonObject> = [];
    for (;;) {
      seen.push(...(await events(after + seen.length, 5000)));
      if (seen.some(isThere)) {
        return seen;
      }
    }
  }

  async function turn(id: string, steps: Array<JsonObject> | string, more: JsonObject = {}) {
    const text = typeof steps === "string" ? steps : JSON.stringify(steps);
    const { status, json } = await call("POST", "/turns", {
      id,
      prompt: [{ type: "text", text }],
      tools: [],
      ...more,
    });
    expect(status).toBe(200);
    return json;
  }

  for (let attempt = 0; ; attempt += 1) {
    try {
      const { json } = await call("GET", "/health");
      if (json["agy"] !== null) {
        break;
      }
    } catch (error) {
      if (attempt > 200) {
        throw error;
      }
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }

  return {
    url,
    child,
    call,
    events,
    until,
    turn,
    untilEnd: (after = 0) => until((event) => event["type"] === "end", after),
  };
}

/** Stands in for the place outside the sandbox where a session's memory is kept. */
export async function memoryStore() {
  let kept: Buffer | undefined;
  let copies = 0;
  let isOpen = true;
  const server = createHttpServer((request, response) => {
    void (async () => {
      const chunks: Array<Uint8Array> = [];
      request.on("data", (chunk: Uint8Array) => chunks.push(chunk));
      await once(request, "end");
      if (isOpen && request.method === "PUT") {
        kept = Buffer.concat(chunks);
        copies++;
      }
      response.writeHead(isOpen ? 204 : 403).end();
    })();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  onTestFinished(() => {
    server.close();
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("no port");
  }
  return {
    env: { BRIDGE_MEMORY_URL: `http://127.0.0.1:${address.port}/antigravity/memory` },
    copies: () => copies,
    close: () => {
      isOpen = false;
    },
    /** Leaves in `dir` what a new machine starts with. */
    replaceMachine(dir: string) {
      for (const name of [".gemini", ".antigravity-bridge", "sessions.json"]) {
        rmSync(join(dir, name), { recursive: true, force: true });
      }
      if (kept !== undefined) {
        execFileSync("tar", ["--zstd", "-xf", "-", "-C", dir], { input: kept });
      }
    },
  };
}

/** What the stand-in was asked. */
export function received(dir: string, method: string): Array<Received> {
  const file = join(dir, "received.jsonl");
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map(parseJsonObject)
    .flatMap((entry) => {
      const { params } = entry;
      return entry["method"] === method && isJsonObject(params) ? [{ method, params }] : [];
    });
}
