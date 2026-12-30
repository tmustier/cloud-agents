import { execFileSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { ensureE2bTemplate, lookupE2bTemplate } from "../src/e2b-templates.ts";
import { RUNTIME_BAKE } from "../src/remote-runtime.ts";
import { Control, fake, nodeState } from "./node-worker.ts";

const key = "test-secret";
const template = { public: false, templateID: "team-template" };
const ready = { ...template, defaultBuild: { cpuCount: 2, memoryMB: 2048, status: "ready" } };
const failed = { ...template, buildStatus: "error" };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shares a cold build across launches, retries failed builds and skips ready aliases", async () => {
  const control = new Control(nodeState("control"), fake<Env>({ OWNER: "ada", TIME_ZONE: "UTC" }));
  control.putCredential("ada", "e2b", { type: "api_key", key });
  vi.useFakeTimers();
  const calls: Array<Request> = [];
  const responses = [
    new Response(null, { status: 404 }),
    Response.json({ ...template, buildID: "build-1" }),
    new Response(null, { status: 202 }),
    Response.json(failed),
    Response.json(failed),
    Response.json({ ...template, buildID: "build-2" }),
    new Response(null, { status: 202 }),
    Response.json({ ...template, buildStatus: "building" }),
    Response.json(ready),
    Response.json(ready),
  ];
  const send: typeof fetch = async (input, init) => {
    calls.push(new Request(input, init));
    const response = responses.shift();
    if (!response) {
      throw new Error("Unexpected E2B request");
    }
    return response;
  };
  vi.stubGlobal("fetch", send);
  const bake = () => control.ensureE2bTemplate(2048);
  const failure = expect(Promise.all([bake(), bake()])).rejects.toThrow(
    "E2B template build failed",
  );
  await vi.runAllTimersAsync();
  await failure;
  const retry = Promise.all([bake(), bake()]);
  await vi.runAllTimersAsync();
  await retry;
  await bake();
  expect(responses).toHaveLength(0);
  for (const call of calls) {
    expect(new URL(call.url).origin).toBe("https://api.e2b.dev");
    expect(call.headers.get("X-API-Key")).toBe(key);
    expect(call.redirect).toBe("manual");
    if (call.method === "GET") {
      expect(new URL(call.url).pathname).toBe("/v2/templates/cloud-agents-2cpu-2048-v2");
    }
  }
  const posts = calls.filter((r) => r.method === "POST");
  expect(posts.map((r) => new URL(r.url).pathname)).toEqual([
    "/v3/templates",
    "/v2/templates/team-template/builds/build-1",
    "/v3/templates",
    "/v2/templates/team-template/builds/build-2",
  ]);
  expect(await posts[0]?.json()).toEqual({
    name: "cloud-agents-2cpu-2048-v2",
    cpuCount: 2,
    memoryMB: 2048,
  });
  const build = await posts[1]?.json<{
    fromTemplate: string;
    steps: Array<{ type: string; args: Array<string> }>;
  }>();
  expect(build).toEqual({
    fromTemplate: "base",
    steps: [{ type: "RUN", args: [expect.any(String), "root"] }],
  });
  const command = build?.steps[0]?.args[0] ?? "";
  expect(command).not.toContain(key);
  expect(
    execFileSync("sh", ["-c", `bash() { printf '%s' "$2"; }; ${command}`], { encoding: "utf8" }),
  ).toBe(RUNTIME_BAKE);
});

it("adopts an existing build after a restart and rejects a swapped private alias", async () => {
  vi.useFakeTimers();
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ...template, buildStatus: "waiting" }))
    .mockResolvedValueOnce(Response.json({ ...ready, templateID: "swapped" }));
  const result = expect(ensureE2bTemplate(key, 2048, send)).rejects.toThrow("private, ready");
  await vi.runAllTimersAsync();
  await result;
  expect(send).toHaveBeenCalledTimes(2);
});

it.each([
  { ...template, public: true, buildID: "id" },
  { ...template, buildID: "../../bad" },
  { ...template, templateID: "../bad", buildID: "id" },
])("refuses invalid build metadata before posting a script", async (info) => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(info));
  await expect(ensureE2bTemplate(key, 2048, send)).rejects.toThrow("private, ready");
  expect(send).toHaveBeenCalledTimes(2);
});

it("keeps raw errors private and rejects unsupported shapes before contacting E2B", async () => {
  const send = vi.fn(async () => new Response(key));
  await expect(lookupE2bTemplate(key, 1234, send)).rejects.toThrow("Invalid E2B template size");
  expect(send).not.toHaveBeenCalled();
  await expect(lookupE2bTemplate(key, 3072, send)).rejects.toThrow(
    /^Expected a private, ready E2B template cloud-agents-2cpu-3072-v2 with 2 vCPUs and 3072 MiB\.$/,
  );
});
