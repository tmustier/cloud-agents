import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { MODELS } from "../src/choices/fixture.ts";
import { TOOL_CASES } from "../src/choices/tool-cases.ts";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";
import type { JsonObject } from "@earendil-works/pi-durable";

/**
 * Runs the tool cases of src/choices/tools.ts on the live Worker, before and after, for each model, and sums up how
 * often each picked and called the right tool, and what that took. Receipts go to .wrangler/tool-choices.
 */
const URL = "https://environment.cloud-agents.internal/choice";
const ROOT = ".wrangler/tool-choices";

async function post(body?: JsonObject): Promise<JsonObject> {
  const ca = process.env["CURL_CA_BUNDLE"] || "/etc/cloudflare/certs/cloudflare-containers-ca.crt";
  const curl = spawn(
    "curl",
    [
      "-q",
      "--silent",
      "--noproxy",
      "*",
      "--cacert",
      ca,
      "--max-time",
      "900",
      ...(body ? ["--json", JSON.stringify(body)] : []),
      URL,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const [, said] = await Promise.all([once(curl, "close"), text(curl.stdout)]);
  if (curl.exitCode !== 0) {
    throw new Error(`curl ${String(curl.exitCode)}`);
  }
  try {
    return parseJsonObject(said);
  } catch {
    throw new Error(said.slice(0, 200));
  }
}

type Row = {
  task: string;
  model: string;
  before: boolean;
  variant: number;
  status: string;
  problems: Array<string>;
  requests: number;
  calls: number;
  failedCalls: number;
  searches: number;
  firstInput: number;
  cost: number;
};

const num = (value: unknown) => (typeof value === "number" ? value : 0);

function rowOf(data: JsonObject): Row {
  const usage = Array.isArray(data["usage"]) ? data["usage"].filter(isJsonObject) : [];
  const trace = isJsonObject(data["trace"]) ? data["trace"] : {};
  const calls = Array.isArray(trace["calls"]) ? trace["calls"].filter(isJsonObject) : [];
  const first = usage[0] ?? {};
  return {
    task: String(data["task"]),
    model: String(data["model"]),
    before: data["before"] === true,
    variant: num(data["variant"]),
    status: String(data["status"]),
    problems: Array.isArray(data["problems"]) ? data["problems"].map(String) : [],
    requests: usage.length,
    calls: calls.length,
    failedCalls: calls.filter(
      (call) => isJsonObject(call["result"]) && call["result"]["isError"] === true,
    ).length,
    searches: calls.filter((call) => call["name"] === "tool_search").length,
    firstInput: num(first["input"]) + num(first["cacheRead"]) + num(first["cacheWrite"]),
    cost: usage.reduce((sum, one) => sum + num(one["cost"]), 0),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      task: { type: "string", multiple: true },
      model: { type: "string" },
      variant: { type: "string", default: "0" },
      parallel: { type: "string", default: "3" },
      again: { type: "boolean" },
    },
  });
  const info = await post();
  const revision = String(info["revision"]);
  const dir = join(ROOT, revision);
  mkdirSync(dir, { recursive: true });
  const tasks = values.task ?? [...TOOL_CASES];
  const variants = values.variant.split(",").map(Number);
  const models = MODELS.filter((model) => values.model === undefined || model === values.model);
  const trials = models.flatMap((model) =>
    tasks.flatMap((task) =>
      variants.flatMap((variant) =>
        [true, false].map((before) => ({ task, model, before, variant })),
      ),
    ),
  );
  const fileOf = (trial: (typeof trials)[number]) =>
    join(
      dir,
      `${trial.model.split("/")[1]}-${trial.task}-${trial.variant}-${trial.before ? "before" : "after"}.json`,
    );
  const queue = trials.filter((trial) => values.again === true || !existsSync(fileOf(trial)));
  const parallel = Number(values.parallel);
  await Promise.all(
    models.map(async (model) => {
      const mine = queue.filter((trial) => trial.model === model);
      await Promise.all(
        Array.from({ length: parallel }, async () => {
          for (let trial = mine.shift(); trial !== undefined; trial = mine.shift()) {
            try {
              const data = await post(trial);
              writeFileSync(fileOf(trial), JSON.stringify(data));
              const row = rowOf(data);
              process.stdout.write(
                `${row.model.split("/")[1]} ${row.task} ${row.before ? "before" : "after"}: ${row.status} ${row.problems.join("; ")}\n`,
              );
            } catch (error) {
              process.stdout.write(
                `${trial.model} ${trial.task} ${trial.before ? "before" : "after"}: ${error instanceof Error ? error.message : "failed"}\n`,
              );
            }
          }
        }),
      );
    }),
  );
  const rows = trials.flatMap((trial) =>
    existsSync(fileOf(trial)) ? [rowOf(parseJsonObject(readFileSync(fileOf(trial), "utf8")))] : [],
  );
  writeFileSync(join(dir, "summary.json"), JSON.stringify(rows, null, 1));
  for (const model of models) {
    for (const before of [true, false]) {
      const mine = rows.filter((row) => row.model === model && row.before === before);
      const sum = (key: "requests" | "calls" | "failedCalls" | "searches" | "cost") =>
        mine.reduce((total, row) => total + row[key], 0);
      const firsts = mine.map(({ firstInput }) => firstInput).filter((n) => n > 0);
      process.stdout.write(
        `${model} ${before ? "before" : "after "}: ${mine.filter((row) => row.status === "passed").length}/${mine.length} passed, ${sum("requests")} requests, ${sum("calls")} calls, ${sum("failedCalls")} failed calls, ${sum("searches")} searches, first request ${firsts.length === 0 ? "?" : Math.round(firsts.reduce((a, b) => a + b, 0) / firsts.length)} tokens, $${sum("cost").toFixed(2)}\n`,
      );
    }
  }
  for (const task of tasks) {
    const line = models.map((model) =>
      [true, false]
        .map((before) =>
          rows.find((row) => row.task === task && row.model === model && row.before === before),
        )
        .map((row) => (row === undefined ? "·" : row.status === "passed" ? "✓" : "✗"))
        .join("→"),
    );
    process.stdout.write(`${task.padEnd(14)} ${line.join("   ")}\n`);
  }
}

await main();
