import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { afterEach, expect, onTestFinished } from "vite-plus/test";
import { isJsonObject, parseJsonObject } from "../../src/parse.ts";

const BRIDGE = join(import.meta.dirname, "../../src/antigravity/bridge.mjs");
const STAND_IN = join(import.meta.dirname, "agy-stand-in.mjs");

type Received = { method: string; params: JsonObject };

const started = new Set<ChildProcess>();
const folders: Array<string> = [];

async function stopMachine(child: ChildProcess) {
  if (!started.delete(child) || child.pid === undefined) {
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) {
      throw error;
    }
  }
  if (child.exitCode === null && child.signalCode === null) {
    await once(child, "exit");
  }
}

afterEach(async () => {
  await Promise.all(Array.from(started, stopMachine));
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

export function freePort(): Promise<number> {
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

/** The bridge's process, once it and the stand-in for `agy` answer; undefined when something else has taken `port`. */
async function start(dir: string, env: Record<string, string>, port: number, token: string) {
  const child = spawn("node", [BRIDGE], {
    env: {
      ...process.env,
      BRIDGE_TOKEN: token,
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
    detached: true,
    stdio: ["inherit", "inherit", "pipe"],
  });
  started.add(child);
  let complaint = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    complaint += text;
  });
  let isOver = false;
  child.on("close", () => {
    isOver = true;
  });
  for (;;) {
    if (isOver) {
      if (complaint.includes("EADDRINUSE")) {
        return undefined;
      }
      throw new Error(`The bridge ended as it started: ${complaint}`);
    }
    const health = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { authorization: `Bearer ${token}` },
    }).catch(() => undefined);
    const said = await health?.text().catch(() => undefined);
    if (health?.ok === true && said !== undefined && parseJsonObject(said)["agy"] !== null) {
      return child;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
}

/** The real bridge with the stand-in for `agy`, until the test ends. */
export async function bridge(dir: string, env: Record<string, string> = {}, pickPort = freePort) {
  const token = randomBytes(8).toString("hex");
  let port = await pickPort();
  let child = await start(dir, env, port, token);
  while (child === undefined) {
    port = await pickPort();
    child = await start(dir, env, port, token);
  }
  const url = `http://127.0.0.1:${port}`;

  async function call(method: string, path: string, body?: unknown, as = token) {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${as}`, "content-type": "application/json" },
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

  return {
    url,
    token,
    child,
    stopMachine: () => stopMachine(child),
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
    const chunks: Array<Uint8Array> = [];
    request.on("data", (chunk: Uint8Array) => chunks.push(chunk));
    request.on("error", (error) => {
      if (!("code" in error && error.code === "ECONNRESET")) {
        throw error;
      }
    });
    request.once("end", () => {
      if (isOpen && request.method === "PUT") {
        kept = Buffer.concat(chunks);
        copies++;
      }
      response.writeHead(isOpen ? 204 : 403).end();
    });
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
