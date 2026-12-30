import { rejects } from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { runOutboundRunner } from "../cli/runner.ts";
import { fc } from "./property.ts";

const home = mkdtempSync(join(tmpdir(), "cli-home-"));
const dir = join(home, ".config", "cloud-agents");
vi.mock(import("node:os"), async (original) => ({
  ...(await original()),
  homedir: () => home,
}));
vi.mock("../cli/runner.ts", () => ({ runOutboundRunner: vi.fn() }));
const { main } = await import("../cli/cloud-agents.ts");

beforeEach(() => {
  const signal = new AbortController().signal;
  vi.stubGlobal("AbortSignal", { timeout: () => signal });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

function saved(path: string) {
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  return data;
}

it("a request uses one complete worker login, never a partial override or a mix", async () => {
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const calls: Array<[string, string | null]> = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push([url, new Headers(init.headers).get("authorization")]);
    return Response.json({});
  });
  await fc.assert(
    fc.asyncProperty(
      fc.uuid(),
      fc.constantFrom(undefined, "", "https://other.example/"),
      fc.constantFrom(undefined, "", "other-token"),
      async (token, envUrl, envToken) => {
        output.mockClear();
        calls.length = 0;
        await main(["config", "https://saved.example/", token]);
        expect(saved(join(dir, "config.json"))).toEqual({ url: "https://saved.example", token });
        expect(statSync(dir).mode & 0o777).toBe(0o700);
        vi.stubEnv("CLOUD_AGENTS_URL", envUrl);
        vi.stubEnv("CLOUD_AGENTS_TOKEN", envToken);
        const run = main(["stop", "a"]);
        if (envUrl && envToken) {
          await run;
          expect(calls).toEqual([["https://other.example/agents/a/stop", "Bearer other-token"]]);
        } else if (envUrl === undefined && envToken === undefined) {
          await run;
          expect(calls).toEqual([["https://saved.example/agents/a/stop", `Bearer ${token}`]]);
        } else {
          await rejects(run, /Set both/);
          expect(calls).toEqual([]);
        }
        expect(output.mock.calls.flat().join("\n")).not.toContain(token);
      },
    ),
  );
});

it("a saved runner starts by its registered name, and the saved token stays with that Worker", async () => {
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const start = vi.mocked(runOutboundRunner);
  await fc.assert(
    fc.asyncProperty(
      fc.nat(1000),
      fc.boolean(),
      fc.constantFrom(undefined, "https://saved.example:443/", "https://other.example"),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      async (n, mixedCase, override, fromEnv, fromFlag, customDir) => {
        const id = `laptop-${n}`;
        const typed = mixedCase ? `Laptop-${n}` : id;
        const token = `rnr_sample-${n}`;
        const cwd = `/work/${n}`;
        output.mockClear();
        start.mockClear();
        vi.stubEnv("CLOUD_AGENTS_URL", "https://saved.example");
        vi.stubEnv("CLOUD_AGENTS_TOKEN", "api-token");
        const requests: Array<string> = [];
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
          requests.push(`${init.method} ${url}`);
          if (init.method === "POST") {
            vi.stubEnv("CLOUD_AGENTS_URL", "https://new-config.example");
            return Response.json({ runner: { id }, token });
          }
          return Response.json({});
        });
        await main(["runners", "add", typed, "--cwd", cwd, "--save"]);
        const runners = join(dir, "runners");
        expect(saved(join(runners, `${id}.json`))).toEqual({
          id,
          token,
          url: "https://saved.example",
          cwd,
        });
        expect(statSync(runners).mode & 0o777).toBe(0o700);
        vi.stubEnv("CLOUD_AGENTS_URL", override);
        vi.stubEnv("CLOUD_AGENTS_TOKEN", undefined);
        vi.stubEnv("CLOUD_AGENTS_RUNNER_TOKEN", fromEnv ? "rnr_env" : undefined);
        const launch = main([
          "runner",
          "start",
          typed,
          ...(fromFlag ? ["--token", "rnr_flag"] : []),
          ...(customDir ? ["--cwd", "/changed"] : []),
        ]);
        if (!fromEnv && !fromFlag && override === "https://other.example") {
          await rejects(launch, /token/i);
          expect(start).not.toHaveBeenCalled();
        } else {
          await launch;
          expect(start).toHaveBeenCalledExactlyOnceWith({
            runnerId: id,
            workerUrl: override ?? "https://saved.example",
            token: fromFlag ? "rnr_flag" : fromEnv ? "rnr_env" : token,
            cwd: customDir ? "/changed" : cwd,
            shareNetwork: false,
          });
        }
        vi.stubEnv("CLOUD_AGENTS_URL", "https://saved.example");
        vi.stubEnv("CLOUD_AGENTS_TOKEN", "api-token");
        await main(["runners", "revoke", typed]);
        expect(requests).toEqual([
          "POST https://saved.example/runners",
          `DELETE https://saved.example/runners/${id}`,
        ]);
        expect(output.mock.calls.flat().join("\n")).not.toContain(token);
      },
    ),
  );
});

it("an incomplete registration cannot replace a paired runner's saved token", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubEnv("CLOUD_AGENTS_URL", "https://worker.example");
  vi.stubEnv("CLOUD_AGENTS_TOKEN", "api-token");
  const runner = { id: "laptop" };
  const registration = { runner, token: "rnr_saved" };
  type Registration = { runner: { id: string }; token: string | null | boolean | undefined };
  const register = async (reply: Registration) => {
    vi.stubGlobal("fetch", async () => Response.json(reply));
    await main(["runners", "add", runner.id, "--save"]);
  };
  await register(registration);
  const path = join(dir, "runners", "laptop.json");
  const before = saved(path);
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(
        fc.record({
          runner: fc.constant(runner),
          token: fc.constantFrom("", null, false, undefined),
        }),
        fc.record({ runner: fc.record({ id: fc.uuid() }), token: fc.uuid() }),
      ),
      async (reply) => {
        await rejects(register(reply), /registration/);
        expect(saved(path)).toEqual(before);
      },
    ),
  );
});
