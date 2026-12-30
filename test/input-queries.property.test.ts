import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { Bills } from "../src/bills.ts";
import type { TimelineCursor } from "../src/timeline-view.ts";
import { api, env } from "./input-request.ts";
import { Control, Directory, fake, nodeState, objects } from "./node-worker.ts";
import { fc } from "./property.ts";

let control: Control;
let directory: Directory;

beforeEach(() => {
  control = new Control(nodeState("control"), env);
  directory = new Directory(nodeState("directory"), env);
  objects.Directory.getByName.mockReturnValue(directory);
  objects.Control.getByName.mockReturnValue(control);
  control.spawnAgent({
    id: "one",
    owner: env.OWNER,
    requester: env.OWNER,
    task: "Find directions",
    name: "Montréal",
    model: "test",
  });
});

const query = fc.oneof(
  fc.string({ unit: "grapheme" }),
  fc.constantFrom(
    "",
    "a/b,c:d",
    "&after=1",
    "Montréal",
    "direction",
    "𠮷",
    "a+%0D",
    "%",
    "__proto__",
    "1e999",
    "9".repeat(100),
  ),
);

it("foreign list cursors fall back to the full list; search receives the words once, without interpreting URL syntax", async () => {
  directory.addSaid("one", [{ entry: 1, at: 1, text: "Directions to Montréal" }]);
  await fc.assert(
    fc.asyncProperty(query, fc.boolean(), async (text, page) => {
      const route = page ? "/api" : "";
      const since = `unknown${text}`;
      const q = new URLSearchParams({ since, all: "1", changes: "1" });
      const list = await api("GET", `${route}/list?${q}`);
      const agents = await api("GET", `${route}/agents?${q}`);
      for (const response of [list, agents]) {
        expect(await response.json()).toMatchObject({ agents: [{ id: "one" }], approvals: [] });
      }
      const words = new URLSearchParams({ q: text });
      const messages = await api("GET", `${route}/search?${words}`);
      expect(await messages.json()).toEqual(directory.searchThreads(text, ["one"], false).found);
      const tasks = await api("GET", `${route}/search?tasks=only&${words}`);
      expect(await tasks.json()).toEqual({
        found: [],
        ids: control.matchingAgents(env.OWNER, text),
      });
    }),
  );
});

const read = (cursor?: TimelineCursor) => ({ cursor: cursor ?? null });

it("a snapshot and stream resume from the same next entry, or both start fresh", async () => {
  objects.Agent.getByName.mockReturnValue(
    fake({
      timelineSnapshot: read,
      timelineStream: (deltas: boolean, cursor?: TimelineCursor) =>
        JSON.stringify({ ...read(cursor), deltas }),
    }),
  );
  const decimal = fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }).map(String);
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(query, decimal, fc.constantFrom("9007199254740991", "0", "-1", "1.5", "001")),
      query,
      fc.boolean(),
      async (after, revision, deltas) => {
        const params = new URLSearchParams({ after, revision, deltas: deltas ? "1" : "0" });
        const entry = Number(after);
        const cursor =
          revision &&
          entry > 0 &&
          Number.isSafeInteger(entry) &&
          String(entry) === after &&
          Number.isSafeInteger(entry + 1)
            ? { from: entry + 1, revision }
            : null;
        const snapshot = await api("GET", `/api/agents/one/snapshot?${params}`);
        const stream = await api("GET", `/api/agents/one/stream?${params}`);
        expect(await snapshot.json()).toEqual({ cursor });
        expect(await stream.json()).toEqual({ cursor, deltas });
      },
    ),
  );
});

it("usage and billing keep the requested day count and month, without accepting a malformed period", async () => {
  vi.spyOn(control, "bills").mockImplementation(async (_owner, month, kept) =>
    fake<Bills>({ month, kept }),
  );
  const calendar = fc.integer({ min: 0, max: 15 }).map((n) => `2025-${String(n).padStart(2, "0")}`);
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(query, fc.integer({ min: 0, max: 1001 }).map(String)),
      fc.oneof(query, calendar),
      fc.boolean(),
      async (days, month, kept) => {
        const usage = await api("GET", `/usage-report?${new URLSearchParams({ days })}`);
        if (/^[1-9]\d{0,2}$/.test(days)) {
          expect((await usage.json<{ days: Array<string> }>()).days).toHaveLength(Number(days));
        } else {
          expect(usage.status).toBe(400);
        }
        const bill = await api(
          "GET",
          `/api/bills?${new URLSearchParams({ month })}${kept ? "&kept" : ""}`,
        );
        const number = Number(month.slice(5));
        if (/^\d{4}-\d\d$/.test(month) && number >= 1 && number <= 12) {
          expect(await bill.json()).toEqual({ month, kept });
        } else {
          expect(bill.status).toBe(400);
        }
      },
    ),
  );
});

it("map requests preserve x and y in the provider's order and stop out-of-grid coordinates locally", async () => {
  const asked = vi.fn(
    async (url: string) => new Response(url, { headers: { "content-type": "image/png" } }),
  );
  vi.stubGlobal("fetch", asked);
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 19 }),
        fc.nat(),
        fc.nat(),
        fc.constantFrom("dark", "light"),
        async (z, a, b, style) => {
          asked.mockClear();
          const edge = 2 ** z;
          const x = a % edge;
          const y = b % edge;
          const path = `/api/tiles/${style}/${z}`;
          expect((await api("GET", `${path}/${edge}/${y}`)).status).toBe(400);
          expect((await api("GET", `${path}/${x}/${edge}`)).status).toBe(400);
          expect(asked).not.toHaveBeenCalled();
          const tile = await api("GET", `${path}/${x}/${y}`);
          expect(tile.status).toBe(200);
          expect(await tile.text()).toMatch(new RegExp(`/${z}/${x}/${y}\\.png$`));
          expect(asked).toHaveBeenCalledTimes(1);
        },
      ),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
