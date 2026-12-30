import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vite-plus/test";
import { main } from "../cli/cloud-agents.ts";
import { formatError } from "../src/parse.ts";

type Call = { method: string; path: string; body?: unknown };

const signal = new AbortController().signal;

/** Runs one invocation against a stand-in Worker and captures the two output streams separately. */
export async function cli(
  argv: Array<string>,
  answer: (call: Call) => Response = () => Response.json({}),
) {
  const origin = "https://worker.example";
  const configDir = mkdtempSync(join(tmpdir(), "clients-cli-config-"));
  const requests: Array<Call> = [];
  const out: Array<string> = [];
  const err: Array<string> = [];
  vi.stubEnv("CLOUD_AGENTS_URL", origin);
  vi.stubEnv("CLOUD_AGENTS_TOKEN", "example");
  vi.stubEnv("CLOUD_AGENTS_CONFIG_DIR", configDir);
  vi.stubGlobal("AbortSignal", { timeout: () => signal });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const call = { method: init.method ?? "GET", path: url.slice(origin.length), body };
    requests.push(call);
    return answer(call);
  });
  vi.stubGlobal("console", {
    ...console,
    log: (line: unknown) => out.push(String(line)),
    error: (line: unknown) => err.push(String(line)),
  });
  const previous = process.exitCode;
  process.exitCode = 0;
  try {
    await main(argv);
    return { requests, out, err, code: process.exitCode };
  } catch (error) {
    err.push(formatError(error));
    return { requests, out, err, code: 1 };
  } finally {
    process.exitCode = previous;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(configDir, { recursive: true, force: true });
  }
}
