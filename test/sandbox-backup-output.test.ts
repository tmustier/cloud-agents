import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { sailboxExec } from "../src/sailbox-process";
import { parseJsonObject } from "../src/parse";
import { archives, hasTools, setUp } from "./sandbox-fixture";

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function withOutputLoss(fails: (attempt: number) => boolean, stage: "send" | "pack" = "pack") {
  const fixture = setUp();
  const { machine } = fixture;
  const run = machine.exec.bind(machine);
  const attempts: Array<string> = [];
  vi.spyOn(machine, "exec").mockImplementation(async (argv, options) => {
    const pack = argv.find((arg) =>
      stage === "send" ? arg === "send" : arg.includes("archive-bytes:"),
    );
    if (!pack) {
      return run(argv, options);
    }
    attempts.push(pack);
    if (!fails(attempts.length)) {
      return run(argv, options);
    }
    return sailboxExec(async (path, init) => {
      if (path !== "/exec") {
        return Response.json({});
      }
      const { idempotency_key } = parseJsonObject(String(init.body));
      return new Response(
        [
          { type: "started", exec_request_id: idempotency_key },
          { type: "stdout", seq: 1, data: "YQ==" },
          { type: "stdout", seq: 3, data: "Yw==" },
          { type: "exit", return_code: 0, stdout_total_bytes: 2 },
        ]
          .map((event) => JSON.stringify(event))
          .join("\n"),
      );
    }, argv);
  });
  return { ...fixture, attempts };
}

it("discards a backup with a Sailbox output gap and packs afresh before stopping", async () => {
  const { sandbox, state, r2, attempts } = withOutputLoss((attempt) => attempt === 1);
  await sandbox.ready();
  state.files = "all the work";
  await sandbox.stopForAgent();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).not.toBe(attempts[1]);
  expect(archives(r2)).toEqual(["all the work"]);
  expect(state.warnings).toEqual([]);
  await sandbox.ready();
  expect(state.files).toBe("all the work");
});

it("keeps the last good backup and warns once if the next output also has a gap", async () => {
  const { sandbox, state, r2, attempts } = withOutputLoss((attempt) => attempt > 1);
  await sandbox.ready();
  state.files = "previous";
  const retained = await sandbox.saveWorkspace();
  state.files = "not yet saved";
  state.hasChanged = true;
  await expect(sandbox.saveWorkspace()).rejects.toThrow(
    "expected sequence 2, received 3 at byte 1",
  );
  expect(attempts).toHaveLength(3);
  expect(state.record).toEqual(retained);
  expect(state.warnings).toHaveLength(1);
  expect(archives(r2)).toEqual(["previous"]);
});

it.runIf(hasTools).each(["send", "pack"] as const)(
  "recovers a failed %s after scanning real files and retains only referenced pieces",
  async (stage) => {
    const { sandbox, state, r2, attempts } = withOutputLoss((attempt) => attempt === 1, stage);
    state.realRoot = mkdtempSync(join(tmpdir(), "backup-gap-"));
    try {
      await sandbox.ready();
      const big = randomBytes(256 * 1024);
      const file = join(state.realRoot, "workspace", "big");
      const small = join(state.realRoot, "workspace", "small");
      writeFileSync(file, big);
      writeFileSync(small, "also saved");
      await sandbox.stopForAgent();
      expect(attempts).toHaveLength(2);
      expect(state.warnings).toEqual([]);
      expect([...r2.keys()].filter((key) => key.includes("/pieces/"))).toHaveLength(1);
      await sandbox.ready();
      expect(readFileSync(file).equals(big)).toBe(true);
      expect(readFileSync(small, "utf8")).toBe("also saved");
    } finally {
      rmSync(state.realRoot, { recursive: true, force: true });
    }
  },
);
