import { spawn } from "node:child_process";
import { connect } from "node:net";
import { join } from "node:path";
import { isJsonObject } from "../src/parse.ts";
import { serveBuilt } from "./built.ts";

const ROOT = join(import.meta.dirname, "..");
const CF = join(ROOT, "node_modules/cf/bin/cf");
// agent-default (not a user rule): 2026-12-26 — a first start bundles every dependency.
const START_MS = 180_000;
// agent-default (not a user rule): 2026-12-26
const POLL_MS = 100;
// agent-default (not a user rule): 2026-12-26
const PORT = 8788;

export type OfflineWorker = {
  url: string;
  token: string;
  api: (method: string, path: string, body?: unknown) => Promise<{ json: unknown }>;
  stop: () => Promise<void>;
};

/** Runs the Worker and its page here without containers, signed in to the stand-ins in this folder. */
export async function startOffline(of: {
  port: number;
  state: string;
  /** A folder of `buildOffline`, to serve that instead of what the source is by now. */
  build?: string;
}): Promise<OfflineWorker> {
  const url = `http://localhost:${of.port}`;
  const token = "offline";
  if (await isTaken(of.port)) {
    throw new Error(`Port ${of.port} is in use, perhaps by an offline Worker that still runs`);
  }
  const { hasEnded, stop } =
    of.build === undefined
      ? develop(of)
      : { hasEnded: () => false, stop: await serveBuilt({ ...of, build: of.build }) };

  const api = async (method: string, path: string, body?: unknown): Promise<{ json: unknown }> => {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 500)}`);
    }
    return { json: text === "" ? undefined : JSON.parse(text) };
  };

  try {
    const deadline = Date.now() + START_MS;
    while (!(await api("GET", "/whoami").then(Boolean, () => false))) {
      if (hasEnded() || Date.now() > deadline) {
        throw new Error("The local Worker did not start");
      }
      await new Promise((resolve) => {
        setTimeout(resolve, POLL_MS);
      });
    }
    await api("PUT", "/credentials/anthropic", { type: "api_key", key: "offline" });
    const { json: connected } = await api("POST", "/connectors/superhuman");
    const signIn = isJsonObject(connected) ? connected["authUrl"] : undefined;
    if (typeof signIn === "string") {
      const state = new URL(signIn).searchParams.get("state") ?? "";
      await fetch(`${url}/connectors/callback?code=offline&state=${encodeURIComponent(state)}`);
    }
    return { url, token, api, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Serves the source as it is, with every change to it. */
function develop(of: { port: number; state: string }) {
  // cf ends only once the server it started has, which is in a process group of its own; npx would end before it.
  const server = spawn(
    process.execPath,
    [CF, "dev", "--mode", "offline"].concat([
      "--",
      "--port",
      String(of.port),
      "--strictPort",
      "--bypass-lock",
    ]),
    {
      cwd: ROOT,
      env: {
        ...process.env,
        VITEST: "",
        OFFLINE_STATE: of.state,
      },
      stdio: "inherit",
      detached: true,
    },
  );
  let hasEnded = false;
  const ended = new Promise<void>((resolve) => {
    server.once("exit", () => {
      hasEnded = true;
      resolve();
    });
  });
  const end = () => {
    if (!hasEnded && server.pid !== undefined) {
      process.kill(-server.pid, "SIGTERM");
    }
  };
  // The server has a process group of its own, which a Ctrl-C here doesn't reach.
  const ENDINGS = ["SIGINT", "SIGTERM", "exit"];
  for (const ending of ENDINGS) {
    process.on(ending, end);
  }
  const stop = async () => {
    end();
    await ended;
    for (const ending of ENDINGS) {
      process.off(ending, end);
    }
  };
  return { hasEnded: () => hasEnded, stop };
}

function isTaken(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "localhost" });
    const settle = (taken: boolean) => {
      socket.destroy();
      resolve(taken);
    };
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

if (import.meta.main) {
  const { url, token } = await startOffline({
    port: PORT,
    state: ".cloudflare/offline",
  });
  console.log(`
The page:    ${url}
The CLI:     CLOUD_AGENTS_URL=${url} CLOUD_AGENTS_TOKEN=${token} node cli/cloud-agents.ts ls
The model:   repeats what you write, and calls the tools you name on lines such as
             /work 600    (it is at work for ten minutes, for a picture of that)
             /schedule {"action":"list"}
             /tool_search {"query":"superhuman send email"}
             /superhuman__send_email {"to":"a@example.com","body":"Hello"}
`);
}
