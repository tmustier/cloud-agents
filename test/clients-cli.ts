import { vi } from "vite-plus/test";
import { main } from "../cli/cloud-agents.ts";
import { formatError } from "../src/parse.ts";

type Call = { method: string; path: string; body?: unknown };

/** Runs one invocation against a stand-in Worker and captures the two output streams separately. */
export async function cli(
  argv: Array<string>,
  answer: (call: Call) => Response = () => Response.json({}),
) {
  const origin = "https://worker.example";
  const requests: Array<Call> = [];
  const out: Array<string> = [];
  const err: Array<string> = [];
  vi.stubEnv("CLOUD_AGENTS_URL", origin);
  vi.stubEnv("CLOUD_AGENTS_TOKEN", "example");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const call = { method: init.method ?? "GET", path: url.slice(origin.length), body };
    requests.push(call);
    return answer(call);
  });
  const stdout = vi.spyOn(console, "log").mockImplementation((line) => void out.push(String(line)));
  const stderr = vi
    .spyOn(console, "error")
    .mockImplementation((line) => void err.push(String(line)));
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
    stdout.mockRestore();
    stderr.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
}
