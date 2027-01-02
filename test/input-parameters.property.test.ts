import { beforeEach, expect, it, vi } from "vite-plus/test";
import { routes } from "./access-routes.ts";
import { api, env } from "./input-request.ts";
import { Agent, Control, Directory, fake, nodeState, objects } from "./node-worker.ts";
import { fc } from "./property.ts";

const stop = vi.fn();
const session = vi.fn(({ id }: { id: string }) => ({
  owner: env.OWNER,
  requester: env.OWNER,
  id,
  name: "Session",
  task: "Work",
  model: "test",
}));
const agent = "/agents/one";
const queryNumber = fc.oneof(
  fc.nat().map(String),
  fc.integer({ min: 1, max: 499 }).map((n) => `${n}.5`),
  fc.string({ unit: "grapheme", maxLength: 8 }),
  fc.constantFrom("", "0", "-1", "1e2", "1e999", "9007199254740993", "9".repeat(400)),
);

beforeEach(() => {
  const control = new Control(nodeState("control"), env);
  control.spawnAgent(session({ id: "one" }));
  session.mockClear();
  objects.Control.getByName.mockReturnValue(control);
  objects.Directory.getByName.mockReturnValue(new Directory(nodeState("directory"), env));
  objects.Agent.getByName.mockReturnValue(
    fake({
      stop,
      open: session,
      adopt: session,
      fetch: (request: Request) => Response.json({ path: new URL(request.url).pathname }),
      wait: (op: string, timeout: number) => ({ op, timeout }),
      timelinePage: (entry: number) => ({ entry }),
      timelineEntries: (ids: ReadonlyArray<number>) => ids,
      timelineEntry: (entry: number) => ({ entry }),
      entryImage: (entry: number, image: number) => Response.json({ entry, image }),
    }),
  );
});

it("an unrecognised subpath is not a command, even on an agent the caller owns", async () => {
  for (const { path, method } of routes) {
    const address = path.split("?")[0];
    for (const wrong of [`${address}/unrecognised/extra/part/end`, `${address}//extra`]) {
      const response = await api(method, wrong, method === "GET" ? undefined : "{}");
      expect(response.status, `${method} ${wrong}`).toBeGreaterThanOrEqual(400);
      expect(response.status, `${method} ${wrong}`).toBeLessThan(500);
    }
  }
  for (const path of ["/agents/one//stop", "/agents/one/stop/extra"]) {
    expect((await api("POST", path)).status).toBe(404);
  }
  expect(stop).not.toHaveBeenCalled();
  expect((await api("POST", "/agents/one/stop")).ok).toBe(true);
  expect(stop).toHaveBeenCalledExactlyOnceWith(env.OWNER, env.OWNER, ["one"]);
});

it("a session with a bad idle period never opens, adopts or registers an agent", async () => {
  const control = objects.Control.getByName("control");
  await fc.assert(
    fc.asyncProperty(
      fc.uuid(),
      fc.option(fc.uuid(), { nil: undefined }),
      fc.constantFrom("connect", "machine"),
      queryNumber,
      async (id, adopted, channel, idle) => {
        const query = new URLSearchParams({ idle, token: id.replaceAll("-", "") });
        if (adopted !== undefined) {
          query.set("agent", adopted);
        }
        session.mockClear();
        const response = await api("GET", `/sessions/${id}/${channel}?${query}`, undefined, {
          upgrade: "websocket",
        });
        if (/^\d{1,15}$/.test(idle)) {
          expect(response.ok).toBe(true);
          expect(session).toHaveBeenCalledExactlyOnceWith({ id: adopted ?? id, owner: env.OWNER });
        } else {
          expect(response.status).toBe(400);
          expect(session).not.toHaveBeenCalled();
          expect(control.agent(env.OWNER, adopted ?? id)).toBeUndefined();
        }
      },
    ),
  );
});

it("the CLI can wait for exactly the operation it names, with a bounded whole-millisecond timeout", async () => {
  await fc.assert(
    fc.asyncProperty(fc.string({ unit: "grapheme" }), queryNumber, async (word, time) => {
      const op = `send:/#${word}`;
      const response = await api(
        "GET",
        `${agent}/wait/${encodeURIComponent(op)}?${new URLSearchParams({ timeout: time })}`,
      );
      if (!/^\d+$/.test(time) || !Number.isSafeInteger(Number(time))) {
        expect(response.status).toBe(400);
      } else {
        expect(await response.json()).toEqual({ op, timeout: Math.min(25_000, Number(time)) });
      }
    }),
  );
});

it("an undecodable operation or job name is a bad address, not a Worker failure", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.string({ unit: "grapheme" }),
      fc.constantFrom("%", "%f", "%zz", "%c0%af", "%ff"),
      async (word, broken) => {
        const id = `${encodeURIComponent(word)}${broken}`;
        for (const path of [`${agent}/wait/${id}`, `/jobs/${id}`, `/jobs/one/${id}`]) {
          expect((await api("GET", path)).status, path).toBe(400);
        }
      },
    ),
  );
});

it("a request for several entries names each once, and is refused whole for one bad id", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.oneof(queryNumber, fc.integer({ min: 1, max: 150 }).map(String)), {
        maxLength: 110,
      }),
      async (values) => {
        const named = new Set(values.length === 0 ? [""] : values.join(",").split(","));
        const isRight =
          named.size <= 100 &&
          [...named].every((one) => /^[1-9]\d*$/.test(one) && Number.isSafeInteger(Number(one)));
        const params = new URLSearchParams({ ids: values.join(",") });
        const response = await api("GET", `${agent}/entries?${params}`);
        if (isRight) {
          expect(await response.json()).toEqual([...named].map(Number));
        } else {
          expect(response.status).toBe(400);
        }
      },
    ),
  );
});

it("entry and image numbers stay exact, and a bad image index never returns an entry", async () => {
  await fc.assert(
    fc.asyncProperty(queryNumber, async (value) => {
      const numeric = /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
      const id = encodeURIComponent(value);
      fc.pre(id !== "." && id !== "..");
      const paths = [
        { path: `${agent}/entries?through=${id}`, want: { entry: Number(value) } },
        { path: `${agent}/entries/3/images/${id}`, want: { entry: 3, image: Number(value) } },
      ];
      for (const { path, want } of paths) {
        const response = await api("GET", path);
        if (numeric) {
          expect(await response.json(), path).toEqual(want);
        } else {
          expect(response.status, path).toBe(400);
        }
      }
    }),
  );
});

it("an egress limit is usable by SQLite or refused, both per agent and for the whole account", async () => {
  await fc.assert(
    fc.asyncProperty(queryNumber, async (limit) => {
      for (const prefix of [agent, ""]) {
        const response = await api("GET", `${prefix}/egress?${new URLSearchParams({ limit })}`);
        if (/^\d+$/.test(limit) && Number.isSafeInteger(Number(limit))) {
          expect(await response.json()).toEqual([]);
        } else {
          expect(response.status).toBe(400);
        }
      }
    }),
  );
});

it("a missing or malformed Pi daemon token never registers or adopts a session before rejecting the socket", async () => {
  const worker = new Agent(nodeState("one"), env);
  const control = objects.Control.getByName("control");
  vi.spyOn(worker, "open").mockImplementation(async ({ id }) => session({ id }));
  vi.spyOn(worker, "adopt").mockImplementation(async ({ id }) => session({ id }));
  objects.Agent.getByName.mockReturnValue(worker);
  const token = fc.option(
    fc.oneof(
      fc.uuid(),
      fc.string({ unit: "grapheme" }),
      fc.constantFrom("0".repeat(31), "f".repeat(33), "G".repeat(32)),
    ),
  );
  await fc.assert(
    fc.asyncProperty(fc.uuid(), fc.option(fc.uuid()), token, async (id, adopted, value) => {
      const query = new URLSearchParams();
      if (value !== null) {
        query.set("token", value);
      }
      if (adopted !== null) {
        query.set("agent", adopted);
      }
      session.mockClear();
      const response = await api("GET", `/sessions/${id}/machine?${query}`, undefined, {
        upgrade: "websocket",
      });
      expect(response.status).toBe(400);
      expect(session).not.toHaveBeenCalled();
      expect(control.agent(env.OWNER, adopted ?? id)).toBeUndefined();
    }),
  );
});
