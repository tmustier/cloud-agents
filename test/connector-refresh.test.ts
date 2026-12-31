import { afterEach, expect, it, vi } from "vite-plus/test";
import type { EgressProps } from "../src/egress.ts";
import { Control, Egress, fake, nodeState, objects } from "./node-worker.ts";

async function calls() {
  const owner = "ada";
  const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC" });
  const control = new Control(nodeState("control"), env);
  const url = "https://mcp.example.test/server";
  await control.addConnector({
    id: "calendar",
    description: "Calendar",
    auth: "oauth",
    access: "read",
    url,
  });
  objects.Control.getByName.mockReturnValue(control);
  const egress = new Egress(
    fake<ExecutionContext<EgressProps>>({ props: { owner, target: "calendar" } }),
    env,
  );
  const current = vi.spyOn(control.connectors, "oauthAccessToken").mockResolvedValue("early");
  const refresh = vi.spyOn(control.connectors, "refreshOAuth").mockImplementation(async () => {
    current.mockResolvedValue("late");
    return "late";
  });
  const send = (body: string) => egress.fetch(new Request(url, { method: "POST", body }));
  return { send, refresh };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(["together", "delayed"])(
  "rotates once and retries each body once when two 401s arrive %s",
  async (order) => {
    const { send, refresh } = await calls();
    const pending = new Map<string, () => void>();
    const both = Promise.withResolvers<void>();
    const received: Array<string> = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      const body = await request.text();
      const token = request.headers.get("authorization");
      received.push(`${body}:${token}`);
      if (token === "Bearer early") {
        return new Promise<Response>((resolve) => {
          pending.set(body, () => resolve(new Response("retry", { status: 401 })));
          if (pending.size === 2) {
            both.resolve();
          }
        });
      }
      return new Response(body, { status: body === "a" ? 200 : 401 });
    });
    const first = send("a");
    const second = send("b");
    await both.promise;
    pending.get("a")?.();
    if (order === "delayed") {
      await first;
    }
    pending.get("b")?.();
    const responses = await Promise.all([first, second]);
    expect(responses.map((response) => response.status)).toEqual([200, 401]);
    expect(received.toSorted()).toEqual([
      "a:Bearer early",
      "a:Bearer late",
      "b:Bearer early",
      "b:Bearer late",
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
  },
);

it("allows a queued call to recover when the first refresh fails", async () => {
  const { send, refresh } = await calls();
  refresh.mockRejectedValueOnce(new Error("timeout"));
  vi.stubGlobal(
    "fetch",
    async (request: Request) =>
      new Response("answer", {
        status: request.headers.get("authorization") === "Bearer late" ? 200 : 401,
      }),
  );
  const settled = await Promise.allSettled([send("a"), send("b")]);
  expect(settled).toEqual(
    expect.arrayContaining([
      { status: "rejected", reason: new Error("timeout") },
      { status: "fulfilled", value: expect.objectContaining({ status: 200 }) },
    ]),
  );
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("says which connection to sign in to when it gets no other token", async () => {
  const { send, refresh } = await calls();
  refresh.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", async () => new Response("connect again", { status: 401 }));
  const response = await send("a");
  expect(response.status).toBe(401);
  expect(await response.text()).toContain(
    "calendar isn't signed in, or the service ended the sign-in.",
  );
});
