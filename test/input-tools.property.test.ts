import { rejects } from "node:assert/strict";
import { expect, it } from "vite-plus/test";
import type { PiHarnessOptions, PiHarnessContext } from "agents/harness/pi";
import type {
  ToolRegistration,
  ToolExecutionApi,
  ToolExecutionResult,
} from "@earendil-works/pi-durable";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import { compile } from "@earendil-works/pi-schema";
import { ok } from "@earendil-works/pi-durable/env";
import { Agent, fake, nodeState, objects } from "./node-worker.ts";
import { NO_PROVIDERS } from "../src/own-providers.ts";
import { isJsonObject } from "../src/parse.ts";
import { openAsksOf, writeAskSet } from "../src/asks.ts";
import { parseMapView } from "../src/map-view.ts";
import type { FileRecord } from "../src/protocol.ts";
import { fc } from "./property.ts";

const SERVICE_REPO = "example/cloud-agents";

const none = async () => [];
const refusal = async () => ({ error: "Not connected" });
const samePath = async (value: string) => ok(value);

async function setup() {
  const state = nodeState("self");
  const record = {
    owner: "owner",
    id: "self",
    repo: SERVICE_REPO,
    model: "openai-codex/gpt-6.3-astra",
    name: "One",
  };
  state.storage.kv.put("record", record);
  const files = new Map<string, FileRecord>();
  const saved = new Map<string, Uint8Array>();
  const FILES = {
    put: async (key: string, bytes: Uint8Array) => {
      saved.set(key, bytes);
    },
    get: async (key: string) => {
      const bytes = saved.get(key);
      return bytes ? { arrayBuffer: async () => bytes.buffer } : null;
    },
  };
  const agent = new Agent(
    state,
    fake<Env>({
      OWNER: "owner",
      TIME_ZONE: "UTC",
      PORTAL_DOMAIN: "portal.test",
      SERVICE_REPO,
      FILES,
    }),
  );
  const effects: Array<string> = [];
  const change = (what: string) => async () => {
    effects.push(what);
  };
  const control = {
    connectorCatalog: none,
    connectorList: none,
    connectorProblems: none,
    ownProviders: async () => NO_PROVIDERS,
    credentialInfo: none,
    antigravityPlan: async () => undefined,
    fleetText: async () => "One",
    agentDetails: async () => "Owner",
    howOwnerDecides: async () => ({ text: "", weekly: true }),
    editHowOwnerDecides: async () => ({ text: "" }),
    agent: async (_owner: string, id: string) =>
      id === "self" ? record : id === "other" ? { ...record, id } : undefined,
    agentTree: async () => ["other"],
    archivePlan: async () => ({ members: [], waiting: [] }),
    archiveAtRest: async () => ({ archived: ["other"], busy: [], waiting: [] }),
    spawnAgent: async () => {
      effects.push("spawn");
      return { record: { ...record, id: "other" } };
    },
    openProject: refusal,
    profile: async () => undefined,
    profiles: none,
    getRunner: async () => undefined,
    sandboxProvider: async () => ({}),
    setSandboxTrial: refusal,
    sandboxReport: async () => "Report",
    agentSecrets: none,
    givenOnceProblem: async () => "Expired",
    keepTicket: refusal,
    askToSignIn: refusal,
    signInAbout: refusal,
    lendTestLogin: async () => ({ ok: false, error: "Unavailable" }),
    alertOwner: change("alert"),
    watchGitHub: async () => ({ text: "Watching" }),
    unwatchGitHub: none,
    gitHubWatches: none,
    runnerWatches: none,
    watchWorker: async () => true,
    workerWatches: none,
    unwatchWorkers: none,
    workerFailures: async () => ({ text: "None" }),
    siteVisits: async () => ({ text: "None" }),
    setSchedules: change("schedule"),
    setPortals: async () => true,
    network: async () => ({ route: "off" }),
    setNetwork: async () => ({ route: "on" }),
    registerFile: async (file: FileRecord) => {
      files.set(file.id, file);
    },
    getFile: async (_owner: string, id: string) => files.get(id),
    querySessions: async () => ({ columns: ["one"], rows: [[1]], notCopied: [] }),
  };
  objects.Control.getByName.mockReturnValue(fake(control));
  objects.Agent.getByName.mockReturnValue(
    fake({
      start: change("start"),
      deliver: change("deliver"),
      stop: change("stop"),
      configure: change("configure"),
      transcript: none,
    }),
  );
  objects.Sessions.getByName.mockReturnValue(
    fake({ copy: none, exportSchema: none, listArchive: none }),
  );
  objects.Egress.mockReturnValue(
    fake({
      enrichPlaces: none,
      fetchPublicImage: refusal,
      fetchPagePreviewImage: async () => undefined,
      claudeArtifact: async () => ({ ok: false, error: "Not signed in" }),
      radiusArtifact: async () => ({ ok: false, error: "Not signed in" }),
    }),
  );
  const env = {
    id: "fixture",
    cwd: "/workspace",
    absolutePath: samePath,
    canonicalPath: samePath,
    exists: async () => ok(true),
    fileInfo: async () => ok({ kind: "file" }),
    openBinaryReader: async (name: string) =>
      name === "missing.png"
        ? { ok: false, error: { code: "not_found", message: "File missing" } }
        : ok({ close: async () => {} }),
    readTextFile: async () => ok("abc"),
    readBinaryFile: async (name: string) =>
      name === "missing.png"
        ? { ok: false, error: { code: "not_found", message: "File missing" } }
        : ok(new TextEncoder().encode("abc")),
    writeFile: async () => {
      effects.push("write");
      return ok(undefined);
    },
    appendFile: async () => ok(undefined),
    createDir: async () => ok(undefined),
    exec: async () => ok({ exitCode: 0 }),
  };
  Object.assign(agent.sandbox, {
    ready: async () => {},
    env: () => env,
    envForCommand: () => env,
    changeFile: async <T>(change: (machine: typeof env) => Promise<T>) => change(env),
    checkMemory: async () => {},
    enableRouting: async () => {},
    stopForAgent: change("stop"),
    run: async () => "started",
    read: async () => ({ structuredOutput: "abc", output: [{ type: "text", text: "abc" }] }),
    desktopPicture: async () => new Uint8Array([1]),
  });
  Object.assign(agent, { transcript: none });
  Object.assign(agent.harness, { session: () => ({ entries: async () => ({ items: [] }) }) });
  const { options } = fake<{ options: PiHarnessOptions }>(agent.harness);
  const ready = new Error("tools installed");
  await rejects(
    async () =>
      options.harness(
        fake<PiHarnessContext>({
          instrument() {
            throw ready;
          },
        }),
      ),
    (error: unknown) => error === ready,
  );
  const tools = agent.registry
    .snapshot()
    .tools()
    .map(({ tool }) => tool);
  const call = async (tool: ToolRegistration, args: unknown) => {
    const memos = new Map<string, unknown>();
    const api = fake<ToolExecutionApi>({
      caller: "model",
      callId: "call",
      taskId: 1,
      env,
      now: Date.now,
      snapshot: async () => undefined,
      readSignal: async () => undefined,
      memo: async (key: string, value: unknown, context?: unknown) => {
        if (context && !memos.has(key)) {
          memos.set(key, value);
        }
        return memos.get(key);
      },
      agent: async () => ({
        tools,
        deferred: [],
        model: { provider: "openai-codex", modelId: "gpt-6.3-astra" },
        thinkingLevel: "high",
      }),
      models: { getModel: () => undefined },
      retainedOutput: () => ({ text: "", truncated: false }),
      diagnostic: () => {},
    });
    return tool.execute(args, api, fake({}));
  };
  const named = async (name: string, args: unknown) => {
    const tool = tools.find((one) => one.name === name);
    if (!tool) {
      throw new Error(`Missing tool ${name}`);
    }
    return call(tool, args);
  };
  return { tools, call, named, files, saved, effects, kv: state.storage.kv };
}

const strings = fc.oneof(
  fc.string({ unit: "grapheme", maxLength: 10 }),
  fc.constantFrom(
    "",
    " ",
    "abc",
    "other",
    "test.png",
    "example.com",
    "__proto__",
    "constructor",
    "\ud800",
    "a\nb",
    "2025-01-02T00:00Z",
    "cloud-agents-test-a",
  ),
);
const json = fc.jsonValue({ maxDepth: 2 });
const odd = fc.dictionary(
  fc.oneof(fc.string(), fc.constantFrom("toString", "__proto__", "constructor")),
  json,
  { maxKeys: 2 },
);
function values(schema: unknown): fc.Arbitrary<unknown> {
  if (!isJsonObject(schema)) {
    throw new Error("Missing field schema");
  }
  const { type, anyOf, properties, required, items, minimum, minLength } = schema;
  if (Array.isArray(schema.enum)) {
    return fc.constantFrom(...schema.enum);
  }
  if (Array.isArray(anyOf)) {
    return fc.oneof(...anyOf.map(values));
  }
  switch (type) {
    case "object": {
      if (!isJsonObject(properties)) {
        return odd;
      }
      const fields = Object.fromEntries(
        Object.entries(properties).map(([key, field]) => [key, values(field)]),
      );
      const requiredKeys = Array.isArray(required)
        ? required.filter((name): name is string => typeof name === "string")
        : [];
      return fc.record(fields, { requiredKeys, noNullPrototype: true });
    }
    case "array":
      return fc.array(values(items), { maxLength: 3 });
    case "number":
      return fc.oneof(fc.integer(), fc.double({ noNaN: true, noDefaultInfinity: true }));
    case "integer":
      return fc.oneof(
        fc.integer({ min: typeof minimum === "number" ? minimum : undefined }),
        fc.integer({ min: typeof minimum === "number" ? minimum : 0, max: 4 }),
      );
    case "boolean":
      return fc.boolean();
    case "null":
      return fc.constant(null);
    case "string":
      return minLength === 1 ? strings.filter(Boolean) : strings;
    default:
      throw new Error(`Unhandled tool schema ${JSON.stringify(schema)}`);
  }
}

function argumentsOf(tool: ToolRegistration) {
  const shape = values(tool.parameters).map((value) => {
    if (!isJsonObject(value)) {
      throw new Error("Tool arguments must be objects");
    }
    return value;
  });
  const keys =
    isJsonObject(tool.parameters) && isJsonObject(tool.parameters.properties)
      ? Object.keys(tool.parameters.properties)
      : [];
  const overwritten = fc
    .tuple(shape, fc.constantFrom(...keys, "__proto__", "toString"), json)
    .map(([args, key, value]) => ({ ...args, [key]: value }));
  return fc.oneof(
    shape.map((args) => ({ args, valid: true })),
    fc.oneof(overwritten, odd).map((args) => ({ args, valid: false })),
  );
}

it("every registered tool returns a result, a reason or a bounded wait without committing rejected input", async () => {
  const { tools, call, files, saved, effects, kv } = await setup();
  expect(tools.length).toBeGreaterThan(0);
  const batch = fc.record(Object.fromEntries(tools.map((tool) => [tool.name, argumentsOf(tool)])));
  await fc.assert(
    fc.asyncProperty(batch, async (calls) => {
      for (const tool of tools) {
        const given = calls[tool.name];
        if (!given) {
          throw new Error(tool.name);
        }
        const { args, valid } = given;
        try {
          files.clear();
          saved.clear();
          effects.length = 0;
          const state = () => JSON.stringify([...kv.list()]);
          const before = state();
          const prepared = tool.prepareArguments ? tool.prepareArguments(args) : args;
          if (!isJsonObject(prepared)) {
            throw new Error("Not an object");
          }
          let checked: unknown;
          try {
            checked = validateToolArguments(tool, {
              type: "toolCall",
              id: "call",
              name: tool.name,
              arguments: prepared,
            });
          } catch (error) {
            if (
              valid ||
              !(error instanceof Error) ||
              !error.message.startsWith(`Validation failed for tool "${tool.name}"`)
            ) {
              throw error;
            }
            continue;
          }
          if (valid) {
            expect(checked).toEqual(args);
          }
          if (tool.name === "codemode") {
            // A script needs an agent's whole harness, which it has in codemode.test.ts.
            continue;
          }
          const result = await call(tool, checked).catch((error: unknown): ToolExecutionResult => {
            if (
              error instanceof Error &&
              error.constructor === Error &&
              /^(?:Invalid timeout:|query must|limit must|Edit tool input|edits\[|Could not find|oldText must|Found \d+ occurrences|No changes made)/.test(
                error.message,
              )
            ) {
              return { isError: true, output: [{ type: "text" as const, text: error.message }] };
            }
            throw error;
          });
          if (result.kind === "sleep") {
            expect(result.signals?.length).toBeGreaterThan(0);
            expect(result.until).toBeGreaterThan(Date.now());
            continue;
          }
          expect(result.kind).toBeUndefined();
          if (!result.isError && tool.structuredOutputSchema) {
            expect(compile(tool.structuredOutputSchema).check(result.structuredOutput)).toBe(true);
          }
          const said =
            result.output?.some((item) =>
              item.type === "text" ? item.text.trim() !== "" : item.data !== "",
            ) || result.diagnostics?.some((d) => d.message.trim() !== "");
          if (!said && (result.structuredOutput === undefined || result.isError)) {
            throw new Error(`Empty answer: ${JSON.stringify(result)}`);
          }
          if (result.isError && tool.name !== "agent_archive") {
            expect({ effects, saved: saved.size, files: files.size, state: state() }).toEqual({
              effects: [],
              saved: 0,
              files: 0,
              state: before,
            });
          }
          for (const file of files.values()) {
            encodeURIComponent(file.name);
            new Headers({ "content-type": file.contentType });
          }
        } catch (error) {
          throw new Error(`${tool.name}: ${JSON.stringify(args)}`, { cause: error });
        }
      }
    }),
  );
});

it("send_file accepts exactly one source; the saved file reads back and has usable HTTP metadata", async () => {
  const { named, files, saved, effects } = await setup();
  const source = fc.record(
    { path: fc.constant("test.txt"), content: strings },
    { requiredKeys: [] },
  );
  const media = fc.oneof(fc.constant("text/plain"), fc.constantFrom("a\rb", "a\nb", "a\0b", "☃"));
  await fc.assert(
    fc.asyncProperty(source, strings, media, async (input, name, contentType) => {
      files.clear();
      saved.clear();
      effects.length = 0;
      const result = await named("send_file", { ...input, name, contentType, toAgent: "other" });
      const accepted = Object.keys(input).length === 1 && contentType === "text/plain";
      expect(result.isError === true).toBe(!accepted);
      if (!accepted) {
        expect([files.size, saved.size, effects.length]).toEqual([0, 0, 0]);
        return;
      }
      expect(effects).toEqual(["deliver"]);
      const [file] = files.values();
      if (!file) {
        throw new Error("Missing file");
      }
      expect(file.name).toBe(name.trim().toWellFormed() || input.path || "artifact.txt");
      expect(decodeURIComponent(encodeURIComponent(file.name))).toBe(file.name);
      expect(new Headers({ "content-type": file.contentType }).get("content-type")).toBe(
        contentType,
      );
      const read = await named("read_file_ref", { fileId: file.id });
      const [block] = read.output ?? [];
      expect(
        block?.type === "text" &&
          block.text.endsWith(`\n\n${(input.content ?? "abc").toWellFormed()}`),
      ).toBe(true);
    }),
  );
});

it("a rejected list of questions or map leaves no pictures or questions behind", async () => {
  const { named, files, saved, kv } = await setup();
  const initial = [{ question: "Keep?", id: "before", options: [], at: 1 }];
  const photo = fc.constantFrom<string>("a.png", "b.jpg", "c.webp");
  const others = fc.array(photo, { minLength: 1, maxLength: 4 });
  const invalid = fc.constantFrom("bad.txt", "bad.pdf", "missing.png");
  await fc.assert(
    fc.asyncProperty(others, invalid, fc.boolean(), async (images, bad, service) => {
      files.clear();
      saved.clear();
      writeAskSet(kv, { open: initial });
      const questions = images.map((shows, i) => ({ question: `Question ${i}?`, shows }));
      const last = service
        ? { question: "Sign in?", connect: { connector: "missing", for: "agents" } }
        : { question: "More?", shows: bad };
      const answer = await named("ask_owner", { questions: [...questions, last] });
      expect(answer.isError).toBe(true);
      expect(openAsksOf(kv)).toEqual(initial);
      expect([files.size, saved.size]).toEqual([0, 0]);
      const places = images.map((image, i) => ({
        name: `Place ${i}`,
        lat: 1,
        lng: 1,
        photo: image,
      }));
      places.push({ name: "Last", lat: service ? 91 : 0, lng: 1, photo: service ? "z.png" : bad });
      const map = await named("ui", { kind: "map", data: { title: "Walk", places } });
      expect(map.isError).toBe(true);
      expect([files.size, saved.size]).toEqual([0, 0]);

      expect((await named("ask_owner", { questions })).isError).not.toBe(true);
      const asks = openAsksOf(kv);
      expect(asks.map(({ shows }) => files.get(shows?.id ?? "")?.name)).toEqual(images);
      files.clear();
      saved.clear();
      places.pop();
      expect(
        (await named("ui", { kind: "map", data: { title: "Walk", places } })).isError,
      ).not.toBe(true);
      const view = [...files.values()].find((file) => !file.partOf);
      const parsed = parseMapView(
        JSON.parse(new TextDecoder().decode(saved.get(view?.r2Key ?? ""))),
      );
      if ("error" in parsed) {
        throw new Error(parsed.error);
      }
      expect(
        parsed.spec.places.map(({ photos }) => files.get(photos?.[0]?.fileId ?? "")?.name),
      ).toEqual(images);
    }),
  );
});
