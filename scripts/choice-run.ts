import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import type { JsonObject } from "@earendil-works/pi-durable";
import { CASES, isLateCase, MODELS, VARIANTS } from "../src/choices/fixture.ts";
import type { Trial } from "../src/choices/fixture.ts";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";

const ROOT = ".wrangler/choices";
const URL = "https://environment.cloud-agents.internal/choice";
type Status = "passed" | "failed" | "incomplete";
type Result = { status: Status; cost: number; problems: Array<string> };
type Options = {
  late?: boolean;
  pilot?: boolean;
  compare?: boolean;
  model?: string;
  task?: string;
};

export function trials(options: Options): Array<Trial> {
  const variants = options.pilot ? VARIANTS.slice(0, 1) : VARIANTS;
  const list: Array<Trial> = [];
  for (const model of MODELS) {
    if (options.model !== undefined && options.model !== model) {
      continue;
    }
    for (const variant of variants) {
      for (const [index, task] of CASES.entries()) {
        if (options.task !== undefined && options.task !== task) {
          continue;
        }
        if (options.late && !isLateCase(task, variant)) {
          continue;
        }
        const first = (index + variant) % 2 === 0;
        for (const before of options.compare ? [first, !first] : [false]) {
          list.push({ task, variant, model, before, ...(options.late && { late: true }) });
        }
      }
    }
  }
  if (!list.length) {
    throw new Error(`Choose a task from ${CASES.join(", ")} and a model from ${MODELS.join(", ")}`);
  }
  return list;
}

function decode(raw: string): JsonObject {
  try {
    return parseJsonObject(raw);
  } catch {
    // Older Workers return secret exports for unknown environment paths, and JSON parse errors include a sample.
    throw new Error("Not a choice response. Check the deployed Worker.");
  }
}

async function request(trial?: Trial): Promise<JsonObject> {
  const ca = process.env["CURL_CA_BUNDLE"] || "/etc/cloudflare/certs/cloudflare-containers-ca.crt";
  const curl = spawn(
    "curl",
    [
      "-q",
      "--fail",
      "--silent",
      "--noproxy",
      "*",
      "--cacert",
      ca,
      ...(trial ? ["--json", JSON.stringify(trial)] : []),
      URL,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const [, body] = await Promise.all([once(curl, "close"), text(curl.stdout)]);
  const code = curl.exitCode;
  if (code !== 0) {
    throw new Error(`Choice request failed (curl ${String(code)}).`);
  }
  return decode(body);
}

function checkRevision(value: unknown, expected?: string): string {
  if (typeof value !== "string" || !/^[a-f0-9]{10}$/.test(value)) {
    throw new Error("Missing choice revision.");
  }
  if (expected && expected !== value) {
    throw new Error(
      `Worker ${value} differs from expected ${expected}; stopped without combining revisions.`,
    );
  }
  return value;
}

const count = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;

function validate(data: JsonObject, trial: Trial, fingerprint: string, revision?: string): Result {
  const invalid = new Error("Invalid choice receipt or trial mismatch.");
  checkRevision(data.revision, revision);
  const { status, problems, usage, trace } = data;
  if (
    data.fingerprint !== fingerprint ||
    Object.entries(trial).some(([k, v]) => data[k] !== v) ||
    typeof data.thinking !== "string" ||
    !data.thinking ||
    (status !== "passed" && status !== "failed" && status !== "incomplete") ||
    !Array.isArray(problems) ||
    !problems.every((p) => typeof p === "string") ||
    !Array.isArray(usage) ||
    !isJsonObject(trace) ||
    !Array.isArray(trace.calls) ||
    typeof trace.answer !== "string" ||
    !Array.isArray(trace.commentary) ||
    typeof data.prompt !== "string" ||
    !isJsonObject(data.state)
  ) {
    throw invalid;
  }
  let cost = 0;
  for (const row of usage) {
    if (
      !isJsonObject(row) ||
      typeof row.model !== "string" ||
      typeof row.cost !== "number" ||
      ![row.cost, row.input, row.output, row.cacheRead, row.cacheWrite].every(count)
    ) {
      throw invalid;
    }
    cost += row.cost;
  }
  return { status, cost, problems };
}

function save(path: string, data: unknown) {
  const partial = `${path}.${randomUUID()}.tmp`;
  writeFileSync(partial, JSON.stringify(data) + "\n", { flag: "wx", mode: 0o600, flush: true });
  renameSync(partial, path);
}

const nameOf = ({ task, variant, model, before }: Trial) =>
  `${model.split("/")[1]}-${task}-${variant}-${before ? "before" : "after"}`;

async function run(args: Array<string>) {
  const { values } = parseArgs({
    args,
    options: {
      task: { type: "string" },
      late: { type: "boolean" },
      model: { type: "string" },
      revision: { type: "string" },
      pilot: { type: "boolean" },
      compare: { type: "boolean" },
      scheduled: { type: "boolean" },
    },
  });
  const { scheduled, revision: expected } = values;
  if (values.late && (!values.compare || values.pilot)) {
    throw new Error("Use --late with --compare for the separate late-job round.");
  }
  if (expected !== undefined) {
    checkRevision(expected);
  }
  if (scheduled && (!expected || values.task || values.model || values.compare || values.pilot)) {
    throw new Error("Scheduled runs need a release revision and the full round.");
  }
  const list = trials(values);
  const info = await request();
  if (typeof info.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(info.fingerprint)) {
    throw new Error("Invalid choice fingerprint.");
  }
  if (values.compare && info.reference !== true) {
    throw new Error(
      "The deployed prompt or tools no longer match the 2bc6c49 reference. No comparison started.",
    );
  }
  const fingerprint = info.fingerprint;
  const revision = checkRevision(info.revision, expected);
  const checkpoint = join(ROOT, "checked.json");
  if (scheduled && existsSync(checkpoint)) {
    const last = decode(readFileSync(checkpoint, "utf8"));
    if (typeof last.fingerprint !== "string") {
      throw new Error("Invalid choice checkpoint.");
    }
    if (last.fingerprint === info.fingerprint) {
      return 0;
    }
  }
  const dir = join(
    ROOT,
    info.fingerprint,
    values.late ? `late-${revision}` : values.compare ? "comparison" : "current",
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let spent = 0;
  let stopped: Error | undefined;
  const completed = new Map<string, Result>();
  const record = (key: string, result: Result) => {
    spent += result.cost;
    if (
      completed.get(key)?.status !== "failed" &&
      (result.status !== "incomplete" || completed.get(key)?.status !== "passed")
    ) {
      completed.set(key, result);
    }
  };
  const previous = readdirSync(dir).sort();
  for (const trial of list) {
    const key = nameOf(trial);
    for (const file of previous) {
      if (!file.startsWith(`${key}.`)) {
        continue;
      }
      const path = join(dir, file);
      const completedPath = path.replace(/\.json\.[\da-f-]+\.tmp$/, ".json");
      if (!completedPath.endsWith(".json")) {
        continue;
      }
      const raw = readFileSync(path, "utf8");
      if (path !== completedPath && (!raw.endsWith("\n") || existsSync(completedPath))) {
        continue;
      }
      record(key, validate(decode(raw), trial, fingerprint));
      if (path !== completedPath) {
        renameSync(path, completedPath);
      }
    }
  }
  // agent-default (not a user rule): 2026-12-29 — one request in flight per provider.
  await Promise.all(
    MODELS.map(async (model) => {
      for (const trial of list.filter((t) => t.model === model)) {
        if (stopped) {
          break;
        }
        const key = nameOf(trial);
        const past = completed.get(key);
        if (past && past.status !== "incomplete") {
          continue;
        }
        try {
          const data = await request(trial);
          const result = validate(data, trial, fingerprint, scheduled ? undefined : revision);
          save(join(dir, `${key}.${Date.now()}.${randomUUID()}.json`), data);
          if (scheduled && data.revision !== revision) {
            throw new Error(
              "Release changed. Kept the matching receipt for the next successful build.",
            );
          }
          record(key, result);
          if (result.status === "incomplete" && data.reason !== "turn_limit") {
            break;
          }
        } catch (error) {
          stopped = error instanceof Error ? error : new Error("Choice run interrupted.");
        }
      }
    }),
  );
  const rows = list.map((trial) => ({ trial, result: completed.get(nameOf(trial)) }));
  const failed = rows.filter((r) => r.result?.status === "failed").length;
  const incomplete = rows.filter((r) => !r.result || r.result.status === "incomplete").length;
  if (!scheduled || failed || incomplete) {
    process.stdout.write(
      `Choices ${revision}: ${list.length - failed - incomplete} passed, ${failed} failed, ${incomplete} incomplete; $${spent.toFixed(4)} API equivalent including recorded retries. ${dir}\n`,
    );
    if (values.compare) {
      for (const model of MODELS) {
        const pairs = rows.filter((r) => r.trial.model === model && !r.trial.before);
        if (!pairs.length) {
          continue;
        }
        const counts = new Map<string, number>();
        for (const { trial, result } of pairs) {
          const before = completed.get(nameOf({ ...trial, before: true }));
          const pair = `${before?.status ?? "incomplete"}→${result?.status ?? "incomplete"}`;
          counts.set(pair, (counts.get(pair) ?? 0) + 1);
        }
        process.stdout.write(
          `${model} before→after: ${Array.from(counts, ([pair, n]) => `${pair} ${n}`).join(", ")}\n`,
        );
      }
    }
    for (const { trial, result } of rows) {
      if (result && result.status !== "passed") {
        process.stdout.write(`${nameOf(trial)} ${result.status}: ${result.problems.join("; ")}\n`);
      }
    }
  }
  if (stopped) {
    throw stopped;
  }
  const fullComparison =
    values.compare && !values.late && !values.pilot && !values.task && !values.model;
  if ((scheduled || fullComparison) && !incomplete) {
    const failures = rows.filter((r) => !r.trial.before && r.result?.status === "failed").length;
    save(checkpoint, { revision, fingerprint, failed: failures });
  }
  return incomplete ? 2 : failed ? 1 : 0;
}

if (import.meta.main) {
  process.umask(0o077);
  mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  const lock = openSync(join(ROOT, "lock"), "a");
  try {
    // flock locks the open file description, held here until this process closes its copy.
    const locked = spawnSync("flock", ["-n", "3"], {
      stdio: ["ignore", "ignore", "inherit", lock],
    });
    if (locked.status === 0) {
      process.exitCode = await run(process.argv.slice(2));
    } else if (locked.status !== 1 || !process.argv.includes("--scheduled")) {
      throw new Error("Cannot lock choice runs. Check flock and whether a round is running.");
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "Choice run interrupted."}\n`);
    process.exitCode = 2;
  } finally {
    closeSync(lock);
  }
}
