import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { trials } from "../scripts/choice-run.ts";

const script = (name: string) => join(import.meta.dirname, "../scripts", name);
const client = script("choice-run.ts");
const sha = "a".repeat(10);
const fingerprint = "b".repeat(64);
const astra = "openai-codex/gpt-6.3-astra";

it("covers every task on each model, with adjacent matched pairs in alternating order", () => {
  expect(trials({})).toHaveLength(48);
  expect(trials({ pilot: true })).toHaveLength(16);
  expect(trials({ task: "which", pilot: true })).toHaveLength(2);
  const all = trials({ compare: true });
  expect(all).toHaveLength(96);
  expect(new Set(all.map((t) => JSON.stringify(t))).size).toBe(96);
  for (let i = 0; i < all.length; i += 2) {
    const first = all[i];
    expect(all[i + 1]).toEqual({ ...first, before: !first?.before });
  }
  expect(all[0]?.before).not.toBe(all[2]?.before);
  expect(() => trials({ model: "another-model" })).toThrow("Choose a task");
});

const linux = it.runIf(process.platform === "linux");
function fixture(cleanup: (f: () => void) => void) {
  const cwd = mkdtempSync(join(tmpdir(), "choice-"));
  cleanup(() => rmSync(cwd, { recursive: true, force: true }));
  const file = (name: string) => join(cwd, name);
  const put = (name: string, body: string) => writeFileSync(file(name), body, { mode: 0o700 });
  const read = (name: string) => readFileSync(file(name), "utf8");
  put(
    "git",
    `#!/bin/sh
case "$*" in
  'fetch -q origin release') exit 0;;
  'rev-parse --verify FETCH_HEAD^{commit}') printf '%s%030d\\n' "$REV" 0;;
  "show $REV"*':scripts/choice-run.ts') cat "$CLIENT";;
  "show $REV"*':src/parse.ts') cat "$PARSER";;
  "show $REV"*':src/choices/fixture.ts') cat "$FIXTURE";;
  *) exit 9;;
esac`,
  );
  put(
    "gh",
    `#!/bin/sh
case "$*" in
  *"commits/$REV"*'check-runs'*'Workers Builds: cloud-agents'*'cloudflare-workers-and-pages'*) echo "$BUILD";;
  *) exit 9;;
esac`,
  );
  put(
    "curl",
    `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2);
const {REV,FP,MODE,POST_REV,POST_FP,CA}=process.env;
if (args.at(-1)!=='https://environment.cloud-agents.internal/choice'||args[0]!=='-q'||args[args.indexOf('--cacert')+1]!==CA||args[args.indexOf('--noproxy')+1]!=='*') process.exit(17);
const post=args.indexOf('--json');
if(post<0){
  if(MODE==='old') console.log('export KEY=do-not-print');
  else console.log(JSON.stringify({revision:REV,fingerprint:FP,reference:MODE!=='drift'}));
  process.exit(0);
}
const trial=JSON.parse(args[post+1]);
fs.appendFileSync('calls',JSON.stringify(trial)+'\\n');
if(MODE==='broken'){ console.log('export KEY=do-not-print');process.exit(0); }
if(MODE==='offline')process.exit(22);
const status = MODE==='mixed' ? (trial.before?'failed':'incomplete') : MODE;
console.log(JSON.stringify({...trial,revision:POST_REV||REV,fingerprint:POST_FP||FP,thinking:'medium',status,
  problems:status==='passed'?[]:['sample finding'], trace:{calls:[],answer:'answer',commentary:[]}, state:{},prompt:'task',
  usage:[{model:trial.model,cost:0.125,input:4,output:5,cacheRead:1,cacheWrite:0}]}));`,
  );
  const root = ".wrangler/choices";
  const folder = join(root, fingerprint, "comparison");
  const files = () => readdirSync(file(folder));
  const calls = () => (existsSync(file("calls")) ? read("calls").trim().split("\n") : []);
  const run = (
    args: Array<string> | "scheduled",
    overrides: Record<string, string | undefined> = {},
    locked = false,
  ) => {
    const [command, ...params] =
      args === "scheduled"
        ? ["bash", script("choice-check.sh")]
        : [process.execPath, client, ...args];
    if (!command) {
      throw new Error("No command");
    }
    const ca = overrides["CURL_CA_BUNDLE"] ?? "/example/test-ca";
    const result = spawnSync(
      locked ? "flock" : command,
      locked ? [join(root, "lock"), command, ...params] : params,
      {
        cwd,
        encoding: "utf8",
        env: {
          PATH: `${cwd}:${process.env["PATH"]}`,
          CLOUD_AGENTS_REPO: "example/cloud-agents",
          MODE: "passed",
          BUILD: "success",
          CLIENT: client,
          PARSER: script("../src/parse.ts"),
          FIXTURE: script("../src/choices/fixture.ts"),
          REV: sha,
          FP: fingerprint,
          CURL_CA_BUNDLE: ca,
          CA: ca || "/etc/cloudflare/certs/cloudflare-containers-ca.crt",
          ...overrides,
        },
      },
    );
    return { status: result.status, output: result.stdout + result.stderr };
  };
  return { file, put, read, files, folder, calls, run, root };
}

const one = ["--pilot", "--model", astra, "--task", "preview"];
linux(
  "resumes partial writes and incomplete attempts without retrying or erasing a red result",
  ({ onTestFinished }) => {
    const f = fixture(onTestFinished);
    const args = [...one, "--compare"];
    const first = f.run(args, { MODE: "mixed", CURL_CA_BUNDLE: "" });
    expect(first.status, first.output).toBe(2);
    expect(first.output).toContain("1 failed, 1 incomplete; $0.2500");
    const red = f.files().find((x) => x.includes("-before."));
    if (!red) {
      throw new Error("No baseline result");
    }
    const path = join(f.folder, red);
    const saved = f.read(path);
    expect(statSync(f.file(path)).mode & 0o777).toBe(0o600);
    expect(statSync(f.file(f.folder)).mode & 0o777).toBe(0o700);
    renameSync(f.file(path), f.file(`${path}.fa-ed.tmp`));
    f.put(join(f.folder, "gpt-6.3-astra-preview-0-after.broken.json.aabb.tmp"), '{"status":');
    const next = f.run(args);
    expect(next.status, next.output).toBe(1);
    expect(next.output).toContain("1 passed, 1 failed, 0 incomplete; $0.3750");
    expect(next.output).toContain("before failed: sample finding");
    expect(next.output).toContain("failed→passed 1");
    expect(f.run(args)).toEqual(next);
    expect(f.calls()).toHaveLength(3);
    expect(f.read(path)).toBe(saved);
    expect(f.files().filter((x) => x.endsWith(".json"))).toHaveLength(3);
    expect(f.run(one, {}, true).status).toBe(2);
    expect(f.run(one).status).toBe(0);
    expect(f.calls()).toHaveLength(4);
  },
);

linux(
  "stops on a release change, transport error or malformed response without leaking the environment",
  ({ onTestFinished }) => {
    const f = fixture(onTestFinished);
    expect(f.run([...one, "--revision", "e".repeat(10)]).status).toBe(2);
    expect(f.calls()).toHaveLength(0);
    for (const overrides of [
      { MODE: "old" },
      { MODE: "drift" },
      { MODE: "broken" },
      { MODE: "offline" },
      { POST_REV: "c".repeat(10) },
    ]) {
      const result = f.run([...one, "--compare"], overrides);
      expect(result.status, result.output).toBe(2);
      expect(result.output).not.toContain("do-not-print");
    }
    expect(f.calls()).toHaveLength(3);
    expect(f.files()).toEqual([]);
    expect(f.run(one).status).toBe(0);
  },
);

linux(
  "uses the released client after build success, reports a red round once and skips unrelated releases",
  ({ onTestFinished }) => {
    const f = fixture(onTestFinished);
    for (const BUILD of ["pending", "failure"]) {
      expect(f.run("scheduled", { BUILD })).toEqual({ status: 0, output: "" });
    }
    expect(f.calls()).toHaveLength(0);
    const red = f.run("scheduled", { MODE: "failed" });
    expect(red.status, red.output).toBe(1);
    expect(red.output).toContain("48 failed, 0 incomplete; $6.0000");
    expect(f.run("scheduled")).toEqual({ status: 0, output: "" });
    const next = { REV: "d".repeat(10) };
    expect(f.run("scheduled", next)).toEqual({ status: 0, output: "" });
    expect(f.calls()).toHaveLength(48);
    const changed = { ...next, FP: "e".repeat(64) };
    expect(f.run("scheduled", { ...changed, MODE: "offline" }).status).toBe(2);
    expect(f.read(join(f.root, "checked.json"))).toContain(fingerprint);
    const retried = f.run("scheduled", changed);
    expect(retried).toEqual({ status: 0, output: "" });
    expect(f.read(join(f.root, "checked.json"))).toContain(changed.FP);
    expect(f.calls()).toHaveLength(98);
  },
  30_000,
);

linux(
  "keeps matching in-flight decisions across a release without advancing the scheduled checkpoint",
  ({ onTestFinished }) => {
    const f = fixture(onTestFinished);
    const next = "c".repeat(10);
    const current = join(f.root, fingerprint, "current");
    const checkpoint = f.file(join(f.root, "checked.json"));
    const changed = f.run("scheduled", { POST_REV: next, POST_FP: "d".repeat(64) });
    expect(changed.status, changed.output).toBe(2);
    expect(readdirSync(f.file(current))).toEqual([]);
    const previous = f.calls().length;
    const crossing = f.run("scheduled", { MODE: "failed", POST_REV: next });
    expect(crossing.status, crossing.output).toBe(2);
    expect(existsSync(checkpoint)).toBe(false);
    const saved = readdirSync(f.file(current));
    expect(saved).toHaveLength(2);
    for (const path of saved) {
      expect(JSON.parse(f.read(join(current, path)))).toMatchObject({
        revision: next,
        status: "failed",
      });
    }
    expect(f.run("scheduled", { REV: next, BUILD: "pending" })).toEqual({ status: 0, output: "" });
    expect(existsSync(checkpoint)).toBe(false);
    const resumed = f.run("scheduled", { REV: next });
    expect(resumed.status, resumed.output).toBe(1);
    expect(resumed.output).toContain("46 passed, 2 failed, 0 incomplete; $6.0000");
    expect(f.calls().slice(previous)).toHaveLength(48);
    expect(new Set(f.calls().slice(previous)).size).toBe(48);
    expect(JSON.parse(readFileSync(checkpoint, "utf8"))).toMatchObject({
      revision: next,
      failed: 2,
    });
  },
  30_000,
);

linux(
  "keeps the paired pilot across an unrelated release and credits only a completed comparison",
  ({ onTestFinished }) => {
    const f = fixture(onTestFinished);
    const pilot = f.run([...one, "--compare"]);
    expect(pilot.status, pilot.output).toBe(0);
    expect(f.calls()).toHaveLength(2);
    expect(existsSync(f.file(join(f.root, "checked.json")))).toBe(false);
    const next = { REV: "f".repeat(10) };
    const done = f.run(["--compare"], next);
    expect(done.status, done.output).toBe(0);
    expect(done.output).toContain("96 passed, 0 failed, 0 incomplete");
    expect(f.run("scheduled", next)).toEqual({ status: 0, output: "" });
    expect(f.calls()).toHaveLength(96);
  },
  30_000,
);

linux(
  "stops an interrupted provider rather than using the whole round on a service error",
  ({ onTestFinished }) => {
    const f = fixture(onTestFinished);
    const result = f.run(["--pilot"], { MODE: "incomplete" });
    expect(result.status).toBe(2);
    expect(result.output).toContain("0 passed, 0 failed, 16 incomplete");
    expect(f.calls()).toHaveLength(2);
  },
);

it("keeps the repeated, late-job cases out of the regular matrix", () => {
  const late = trials({ compare: true, late: true });
  expect(late).toHaveLength(32);
  expect(new Set(late.map((t) => JSON.stringify(t))).size).toBe(32);
  for (const t of late) {
    expect(t.late).toBe(true);
    if (t.task !== "failure" && t.task !== "preview") {
      expect(t.variant).toBe(0);
    }
  }
  expect(trials({ compare: true }).some((t) => t.late)).toBe(false);
});
linux(
  "keeps a separate ledger for late trials without changing the standing checkpoint",
  ({ onTestFinished }) => {
    const f = fixture(onTestFinished);
    expect(f.run(["--compare", "--late"]).status).toBe(0);
    expect(f.calls()).toHaveLength(32);
    expect(existsSync(f.file(join(f.root, "checked.json")))).toBe(false);
    expect(f.run(["--compare", "--late"]).status).toBe(0);
    expect(f.calls()).toHaveLength(32);
    expect(f.run(["--scheduled", "--revision", sha, "--late"]).status).toBe(2);
    expect(f.calls()).toHaveLength(32);
  },
);
