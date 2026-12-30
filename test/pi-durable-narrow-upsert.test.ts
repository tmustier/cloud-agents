// The temporary patch of pi-durable in patches/pi-durable-narrow-upsert.ts, pending
// https://github.com/earendil-works/pi/issues/12285: it applies to the installed version, it is what Vite loads, the
// storage still passes pi-durable's own conformance cases, and a session stores the same rows with it as without.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { registerStorageConformance } from "@earendil-works/pi-durable/testing";
import { obj, str } from "@earendil-works/pi-schema";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { JsonObject } from "@earendil-works/pi-durable";
import { patchCommit } from "../patches/pi-durable-narrow-upsert";
import { isJsonObject, parseJsonObject } from "../src/parse";

const SCENARIO = join(import.meta.dirname, "pi-durable-patch/scenario.mjs");
const PATCHED = join(import.meta.dirname, "pi-durable-patch/patched.mjs");
const installedCommit = join(
  dirname(createRequire(import.meta.url).resolve("@earendil-works/pi-durable")),
  "storage/sqlite/commit.js",
);

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "narrow-upsert-"));
});
afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe("pi-durable's narrower task and submission upserts", () => {
  it("applies to the installed pi-durable", async () => {
    const patched = patchCommit(await readFile(installedCommit, "utf8"));
    expect(patched).toContain("await upsertChanged(executor, tables.tasks,");
    expect(patched).toContain("await upsertChanged(executor, tables.submissions,");
    expect(patched).not.toContain("kind = excluded.kind");
  });

  it("is what the tests load, setting a moved task's record and status alone", async () => {
    const sqls: Array<string> = [];
    const realPrepare = DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare = function (sql: string) {
      sqls.push(sql);
      return realPrepare.call(this, sql);
    };
    try {
      const faux = fauxProvider({ models: [{ id: "scripted" }] });
      const models = createModels();
      models.setProvider(faux.provider);
      const registry = createRegistry();
      registry.install(
        defineExtension({
          name: "echo",
          tools: [
            defineTool({
              name: "echo",
              description: "Says it back",
              parameters: obj({ text: str() }),
              execute: async ({ text }) => ({ output: [{ type: "text", text }] }),
            }),
          ],
        }),
      );
      const storage = await openNodeSqliteStorage(join(folder, "echo.sqlite"));
      const harness = await Harness.open(storage, { models, registry }, context);
      const model = faux.getModel();
      const root = await harness.root(context, {
        agent: { model: { provider: model.provider, modelId: model.id } },
      });
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall("echo", { text: "hi" })], { stopReason: "toolUse" }),
        fauxAssistantMessage("echoed"),
      ]);
      const submission = await root.submit({ type: "input", content: "Echo hi." }, context);
      expect(await submission.wait(context)).toMatchObject({ status: "done" });
      await harness.close(context);
    } finally {
      DatabaseSync.prototype.prepare = realPrepare;
    }
    const upserts = sqls.filter((sql) => /INSERT INTO tasks\b/.test(sql));
    expect(
      upserts.some((sql) =>
        sql.includes("DO UPDATE SET status = excluded.status, record = excluded.record"),
      ),
    ).toBe(true);
    // pi-durable's own statement, which sets every column of a stored task, has a line break after this.
    expect(upserts.some((sql) => sql.includes("kind = excluded.kind,\n"))).toBe(false);
  });

  it("stores the same rows as before through a tool call, a background task, a parked tool, an abort and a crash", async () => {
    const run = promisify(execFile);
    const live = async (name: string, patched: boolean) => {
      const file = join(folder, `${name}.sqlite`);
      const flags = patched ? ["--import", PATCHED] : [];
      const said: Array<string> = [];
      const dump = async () =>
        parseJsonObject(
          (await run("node", [SCENARIO, file, "dump"], { maxBuffer: 64 << 20 })).stdout,
        );
      said.push((await run("node", [...flags, SCENARIO, file, "first"])).stderr);
      const crashed = await dump();
      said.push((await run("node", [...flags, SCENARIO, file, "then"])).stderr);
      return { crashed, ended: await dump(), said: said.join("") };
    };
    const [before, after] = await Promise.all([live("before", false), live("after", true)]);
    expect(before.said).not.toContain("pi-durable patched");
    expect(after.said).toContain("pi-durable patched");
    expect(after.crashed).toEqual(before.crashed);
    expect(after.ended).toEqual(before.ended);
    const tasks = tasksOf(after.ended);
    expect(tasks.some((task) => task["abort_requested"] === 1)).toBe(true);
    expect(tasks.some((task) => task["background"] === 1)).toBe(true);
    expect(tasks.every((task) => task["status"] === "terminal")).toBe(true);
    expect(tasksOf(after.crashed).some((task) => task["status"] !== "terminal")).toBe(true);
  }, 60_000);
});

function tasksOf(dump: JsonObject): Array<JsonObject> {
  const tasks = dump["tasks"];
  return Array.isArray(tasks) ? tasks.filter(isJsonObject) : [];
}

let stores = 0;
registerStorageConformance(
  { describe, expect, it },
  "pi-durable's SQLite storage, patched",
  async (use) => {
    stores += 1;
    const storage = await openNodeSqliteStorage(join(folder, `conformance-${stores}.sqlite`));
    try {
      await use(storage);
    } finally {
      await storage.close(context);
    }
  },
);
