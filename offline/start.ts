import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { join } from "node:path";
import { isJsonObject } from "../src/parse.ts";
import { serveBuilt } from "./built.ts";

const ROOT = join(import.meta.dirname, "..");
const VP = join(ROOT, "node_modules/.bin/vp");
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
  /** Its `WORKER_ORIGIN`, of a build. */
  origin?: string;
}): Promise<OfflineWorker> {
  const url = `http://localhost:${of.port}`;
  const token = "offline";
  if (await isTaken(of.port)) {
    throw new Error(`Port ${of.port} is in use, perhaps by an offline Worker that still runs`);
  }
  const { hasEnded, stop, ready } =
    of.build === undefined
      ? develop(of)
      : {
          hasEnded: () => false,
          stop: await serveBuilt({ ...of, build: of.build }),
          ready: undefined,
        };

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
    ready?.();
    return { url, token, api, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Serves the source as it is, with every change to it. */
function develop(of: { port: number; state: string }) {
  // cf 1.0 starts vp in another process group before it can forward SIGTERM.
  // During startup vp itself can catch SIGTERM without exiting.
  const endings = ["SIGINT", "SIGTERM", "exit"];
  let group: number | undefined;
  let signal: NodeJS.Signals = "SIGKILL";
  const end = () => {
    if (group !== undefined) {
      process.kill(-group, signal);
      group = undefined;
    }
  };
  const remove = () => {
    group = undefined;
    for (const ending of endings) {
      process.off(ending, end);
    }
  };
  for (const ending of endings) {
    process.on(ending, end);
  }
  let server;
  try {
    server = spawn(
      VP,
      ["dev", "--mode", "offline", "--port", String(of.port), "--strictPort", "--bypass-lock"],
      {
        cwd: ROOT,
        env: { ...process.env, VITEST: "", CLOUD_AGENTS_OFFLINE: "1", OFFLINE_STATE: of.state },
        stdio: "inherit",
        detached: true,
      },
    );
  } catch (error) {
    remove();
    throw error;
  }
  group = server.pid;
  const ended = once(server, "close").then(remove, (error: unknown) => {
    remove();
    return new Error("Could not start vp dev", { cause: error });
  });
  const stop = async () => {
    end();
    const error = await ended;
    if (error !== undefined) {
      throw error;
    }
  };
  return {
    hasEnded: () => group === undefined,
    ready: () => {
      signal = "SIGTERM";
    },
    stop,
  };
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
             /schedule {"action":"list"}
             /tool_search {"query":"superhuman send email"}
             /superhuman__send_email {"to":"a@example.com","body":"Hello"}
Deploy:      when ready for Cloudflare, see docs/onboarding.md or run \`node cli/cloud-agents.ts doctor\`
`);
}
