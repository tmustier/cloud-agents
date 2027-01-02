import { readFileSync } from "node:fs";
import type { Mock } from "vite-plus/test";
import { parseSync, Visitor } from "rolldown/utils";
import type { ESTree } from "rolldown/utils";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { webRefusal, webRequest } from "../src/web.ts";
import { routes } from "./access-routes.ts";
import type { Route } from "./access-routes.ts";
import { Control, Directory, fake, nodeState, objects, worker } from "./node-worker.ts";
import type { Agent } from "./node-worker.ts";
import { mayCall } from "../src/sharing.ts";
import { fc } from "./property.ts";

const origin = "https://agents.example";
const env = fake<Env>({
  OWNER: "ada",
  TIME_ZONE: "UTC",
  FILES: { get: async (key: string) => ({ body: key }) },
  API_TOKEN: "test-bootstrap",
  DOMAIN: "agents.example",
  PORTAL_DOMAIN: "portals.example",
  ACCESS_TEAM_DOMAIN: "",
  ACCESS_AUD: "",
  ACCESS_EMAILS: "",
});
const ctx = fake<ExecutionContext>({});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function pageRequest(route: Route, from: string | undefined, socket: boolean) {
  const url = new URL(`/api${route.path}`, origin);
  const page = webRequest(url, true);
  if (page?.kind !== "api") {
    throw new Error(`${url} does not reach the API`);
  }
  const request = new Request(url, {
    method: route.method,
    headers: {
      ...(from !== undefined && { origin: from }),
      ...(socket && { upgrade: "websocket" }),
    },
  });
  return webRefusal(request, page.url);
}

it("keeps every account route behind sign-in, including a page left open by another member", async () => {
  vi.stubGlobal("fetch", () => {
    throw new Error("Unexpected network access before sign-in");
  });
  for (const { method, path } of routes) {
    for (const [url, headers] of [
      [path, {}],
      [`/api${path}`, { origin }],
      [`/api${path}`, { origin, authorization: "Bearer test-bootstrap", "x-page-owner": "bob" }],
    ] as const) {
      const answer = await worker.fetch(
        new Request(new URL(url, origin), { method, headers }),
        env,
        ctx,
      );
      expect(answer.status, `${method} ${url}`).toBe(401);
    }
  }
  expect(objects.Agent.getByName).not.toHaveBeenCalled();
  expect(objects.Control.getByName).not.toHaveBeenCalled();
});

const isSideEffectingGet = (route: (typeof routes)[number]) =>
  route.method === "GET" &&
  (/^\/(?:voice\/voices|agents\/[^/]+\/files)$/.test(route.path) ||
    (route.path.startsWith("/drafts/") && route.path.includes("revision=")));

it("offers the page just its own routes, and only from its own origin for changes, sockets, and side-effecting GETs", async () => {
  for (const route of routes) {
    for (const socket of [true, false]) {
      const offered = route.via === (socket ? "socket" : "page");
      const label = `${route.method} ${route.path}${socket ? " (socket)" : ""}`;
      expect(pageRequest(route, origin, socket) === undefined, label).toBe(offered);
      expect(pageRequest(route, undefined, socket) === undefined, label).toBe(
        offered && !socket && route.method === "GET" && !isSideEffectingGet(route),
      );
    }
  }
  await fc.assert(
    fc.property(
      fc.constantFrom(...routes),
      fc.oneof(
        fc.webUrl(),
        fc.constantFrom("null", "http://agents.example", `${origin}:8080`, `${origin}.example`),
      ),
      (route, from) => {
        const socket = route.via === "socket";
        const allowed =
          route.via !== "token" &&
          (from === origin || (!socket && route.method === "GET" && !isSideEffectingGet(route)));
        expect(pageRequest(route, from, socket) === undefined).toBe(allowed);
      },
    ),
  );
});

const examples = routes.map(({ method, path }) => {
  const { pathname } = new URL(path, origin);
  const parts = pathname.slice(1).split("/");
  const fields = new Map<string, string | number | undefined>([
    ["request.method", method],
    ["method", method],
    ["url.pathname", pathname],
    ["action", parts[2]],
    ["parts.length", parts.length],
    ["path[0]", parts[1]],
    ["step", parts[2]],
    ["path.length", parts.length - 1],
  ]);
  for (const [at, value] of parts.entries()) {
    fields.set(`parts[${at}]`, value);
  }
  return { fields, parts, method };
});

it("has an access example for each path and method compared by the dispatcher", () => {
  for (const [file, root] of [
    ["index", ""],
    ["jobs-api", "jobs"],
    ["secrets-api", "secrets"],
    ["uploads", "files"],
  ] as const) {
    const source = readFileSync(`src/${file}.ts`, "utf8");
    const { program, errors } = parseSync(`${file}.ts`, source);
    expect(errors).toEqual([]);
    const text = ({ start, end }: { start: number; end: number }) => source.slice(start, end);
    const within: Array<typeof examples> = [
      examples.filter(({ parts }) => !root || parts[0] === root),
    ];
    const known = new Set(examples.flatMap(({ fields }) => Array.from(fields.keys())));
    const accountRoutes = source.indexOf("async function answerApi(");
    const matches = (
      expr: ESTree.Expression,
      fields: (typeof examples)[number]["fields"],
    ): boolean => {
      if (expr.type === "LogicalExpression") {
        const left = matches(expr.left, fields);
        const right = matches(expr.right, fields);
        return expr.operator === "&&" ? left && right : left || right;
      }
      return (
        expr.type !== "BinaryExpression" ||
        expr.operator !== "===" ||
        expr.right.type !== "Literal" ||
        !known.has(text(expr.left)) ||
        fields.get(text(expr.left)) === expr.right.value
      );
    };
    const current = () => within.at(-1) ?? [];
    const guards: Array<string> = [];
    new Visitor({
      IfStatement({ test }) {
        guards.push(text(test));
        within.push(current().filter(({ fields }) => matches(test, fields)));
      },
      "IfStatement:exit"() {
        within.pop();
        guards.pop();
      },
      BinaryExpression(test) {
        if (
          test.operator !== "===" ||
          test.right.type !== "Literal" ||
          !known.has(text(test.left))
        ) {
          return;
        }
        if (file === "index" && test.start < accountRoutes) {
          if (text(test.left) === "url.pathname") {
            expect(["/connectors/callback", "/slack/events", "/slack/interactions"]).toContain(
              test.right.value,
            );
          }
          return;
        }
        expect(
          current().some(({ fields }) => matches(test, fields)),
          `Add to test/access-routes.ts: ${file}: ${[...guards, text(test)].join(" → ")}`,
        ).toBe(true);
      },
      SwitchCase({ test }) {
        if (file === "jobs-api" && test?.type === "Literal") {
          expect(
            current().some(({ method, parts }) => `${method} ${parts[2] ?? ""}` === test.value),
            `Add job route ${text(test)}`,
          ).toBe(true);
        }
      },
    }).visit(program);
  }
});

function sharedAgent() {
  const directory = new Directory(nodeState("directory"), env);
  directory.upsertUser({ owner: "bob" });
  directory.addSharer("bob");
  const own = new Control(nodeState("control"), env);
  const state = nodeState("owner:bob");
  const other = new Control(state, env);
  other.spawnAgent({
    id: "one",
    owner: "bob",
    requester: "bob",
    name: "One",
    model: "test",
    task: "Check",
    status: "idle",
  });
  const remote = fake<Control>({
    agentForRoute: other.agentForRoute.bind(other),
    fileRefs: other.fileRefs.bind(other),
    agentFile: other.agentFile.bind(other),
    bindFiles: other.bindFiles.bind(other),
    sharedChanges: other.sharedChanges.bind(other),
    sentFiles: async (owner: string, id: string) => other.sentFiles(owner, id),
    approvalOutcomes: other.approvalOutcomes.bind(other),
  });
  objects.Directory.getByName.mockReturnValue(directory);
  objects.Control.getByName.mockImplementation((name) => (name === "control" ? own : remote));
  const deliver = vi.fn((message: unknown) => message);
  objects.Agent.getByName.mockReturnValue(
    fake<Agent>({
      status: () => ({ id: "one" }),
      transcript: () => [],
      timelineStream: () => null,
      timelineSnapshot: () => ({ type: "snapshot" }),
      changes: () => ({}),
      usage: () => ({}),
      timelinePage: () => ({}),
      timelineEntries: () => [],
      timelineEntry: () => ({}),
      entryImage: () => new Response(null),
      resultTaskId: () => "task",
      wait: () => ({}),
      files: () => [],
      deliver,
      setVoiceMode: () => undefined,
      abort: () => [],
      retry: () => true,
    }),
  );
  return { other, directory, sql: state.storage.sql, deliver };
}

/** Each object fails its first call as Cloudflare does when a deploy reaches it, and so does every later call on that stub. */
function resetOnce<T extends object>(getByName: Mock<(name: string) => T>) {
  const before = getByName.getMockImplementation();
  if (before === undefined) {
    throw new Error("The object has no stand-in");
  }
  const reset = new Set<string>();
  getByName.mockImplementation((name) =>
    reset.has(name)
      ? before(name)
      : new Proxy(before(name), {
          get: () => async () => {
            reset.add(name);
            throw new Error("Durable Object reset because its code was updated.");
          },
        }),
  );
}

it("answers a request whose sign-in and agent were being looked up when a deploy reset those objects", async () => {
  const { other, directory } = sharedAgent();
  other.shareAgentTree("bob", "one", "view");
  directory.upsertUser({ owner: "eve" });
  const made = directory.createToken("eve", "device");
  if (!made) {
    throw new Error("Missing token for eve");
  }
  resetOnce(objects.Directory.getByName);
  resetOnce(objects.Control.getByName);
  const answer = await ask("GET", "/agents/one/snapshot", undefined, made.token);
  expect(answer.status, await answer.text()).toBe(200);
});

const ask = (method: string, path: string, body?: unknown, token = env.API_TOKEN) =>
  worker.fetch(
    new Request(new URL(path, origin), {
      method,
      headers: { authorization: `Bearer ${token}`, origin },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    ctx,
  );

it("enforces every agent route before dispatch, even when a reader is an admin", async () => {
  const { other } = sharedAgent();
  for (const sharing of ["prompt", "view", "private"] as const) {
    other.shareAgentTree("bob", "one", sharing);
    for (const { method, path, need, via } of routes) {
      if (!path.startsWith("/agents/")) {
        continue;
      }
      const canSee = sharing !== "private";
      const allowed = canSee && (need === "read" || (need === "prompt" && sharing === "prompt"));
      const label = `${sharing}: ${method} ${path}`;
      const action = new URL(path, origin).pathname.split("/")[3];
      expect(mayCall("owner", method, action), label).toBe(true);
      objects.Agent.getByName.mockClear();
      const answer = await ask(
        method,
        path,
        method === "GET" ? undefined : { text: "Hello", active: true },
      );
      expect(answer.status, label).toBe(
        !canSee ? 404 : !allowed ? 403 : via === "socket" ? 426 : 200,
      );
      expect(objects.Agent.getByName.mock.calls, label).toEqual(allowed ? [["one"]] : []);
    }
  }
});

it("keeps the owner's attention out of both list and status while showing the same run state", async () => {
  const { other, sql, directory } = sharedAgent();
  const made = directory.createToken("bob", "device");
  if (!made) {
    throw new Error("Missing token for bob");
  }
  const { token } = made;
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("view", "prompt"),
      fc.nat(8),
      fc.boolean(),
      async (sharing, waiting, asked) => {
        vi.clearAllMocks();
        const status = waiting ? "waiting_approval" : "idle";
        sql.exec(
          "UPDATE agents SET pending_approvals = ?, status = ?, needs_answer = ? WHERE id = 'one'",
          waiting,
          status,
          Number(asked),
        );
        other.shareAgentTree("bob", "one", sharing);
        const owner = await (await ask("GET", "/agents/one", undefined, token)).json();
        expect(owner).toMatchObject({ status, pendingApprovals: waiting });
        const member = await (await ask("GET", "/agents/one")).json();
        const list = await (await ask("GET", "/list")).json<{ agents: Array<unknown> }>();
        expect(list.agents).toHaveLength(1);
        for (const row of [member, ...list.agents]) {
          expect(row).toMatchObject({ status, pendingApprovals: 0 });
          expect(row).not.toHaveProperty("needsYou");
        }
      },
    ),
  );
});

it("attributes a shared prompt to its writer, scoped to this agent's files and outside owner decisions", async () => {
  const { other, deliver } = sharedAgent();
  for (const [id, agentId, targetAgentId] of [
    ["made", "one"],
    ["received", "", "one"],
    ["elsewhere", "two"],
    ["unbound", ""],
  ] as const) {
    other.registerFile({
      id,
      owner: "bob",
      requester: "bob",
      agentId,
      targetAgentId,
      name: id,
      contentType: "text/plain",
      size: 1,
      r2Key: id,
      createdAt: 1,
    });
  }
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("private", "view", "prompt"),
      fc.constantFrom("made", "received", "unbound", "elsewhere", "unknown"),
      fc.constantFrom("ask", "suggestion", "message", "message"),
      fc.constantFrom("user", "schedule", "agent", "webhook"),
      fc.string({ unit: "grapheme", maxLength: 5 }),
      async (sharing, file, what, source, name) => {
        vi.clearAllMocks();
        other.shareAgentTree("bob", "one", sharing);
        const attached = file === "made" || file === "received";
        const answer = await ask("GET", `/files/${file}?agent=one`);
        expect(answer.status).toBe(sharing !== "private" && attached ? 200 : 404);
        const sent = await ask("POST", "/api/agents/one/messages", {
          text: "Hello",
          files: [file],
          requester: "bob",
          author: name,
          source,
          ...(what === "ask" && { answers: [{ id: "q", text: "Yes" }] }),
          ...(what === "suggestion" && { suggestedFor: 12 }),
        });
        const expected =
          sharing === "private"
            ? 404
            : sharing === "view" || what !== "message"
              ? 403
              : !attached
                ? 400
                : 200;
        expect(sent.status).toBe(expected);
        expect(deliver).toHaveBeenCalledTimes(expected === 200 ? 1 : 0);
        if (sent.ok) {
          expect(await sent.json()).toMatchObject({
            owner: "bob",
            requester: "ada",
            author: "ada",
            source: "user",
            files: [{ id: file }],
          });
        }
      },
    ),
  );
});
