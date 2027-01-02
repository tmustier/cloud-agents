import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { CommandHistory, LastingEnv } from "../src/lasting-commands.ts";

describe.runIf(process.platform === "linux")("lasting shell commands", () => {
  let root: string;
  let history: CommandHistory;
  let connection: Connection;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "lasting-"));
    history = new CommandHistory(root);
    connection = new Connection({ command: [localDaemon()] });
  });
  afterAll(async () => {
    await connection.close();
    await rm(root, { recursive: true, force: true });
  });

  async function run(
    id: string,
    command: string,
    isRestarted = false,
    onOutput?: () => void,
    timeout?: number,
  ) {
    const env = new LastingEnv(
      { connection, cwd: root, id: "test" },
      { id, isRestarted },
      async () => {},
      history,
    );
    let output = "";
    const result = await env.exec(
      command,
      {
        timeout,
        onOutput: (text) => {
          output += text;
          onOutput?.();
        },
      },
      BACKGROUND_CONTEXT,
    );
    return { output, exit: result.ok ? result.value.exitCode : result.error.code };
  }

  it("takes one sweep for a burst, then another when due", () => {
    const burst = new CommandHistory();
    expect(Array.from({ length: 1000 }, (_, i) => burst.takeSweep(i)).filter(Boolean)).toHaveLength(
      1,
    );
    expect(burst.takeSweep(60_000)).toBe(true);
  });

  it("returns each command's merged output and status, including on replay", async () => {
    const [short, large] = await Promise.all([
      run("short", "printf foo; printf bar >&2; exit 42"),
      run("large", String.raw`head -c 200000 /dev/zero | tr "\0" x`),
    ]);
    expect(short).toEqual({ output: "foobar", exit: 42 });
    expect(large).toEqual({ output: "x".repeat(200_000), exit: 0 });
    expect(await run("short", "echo unexpected", true)).toEqual(short);
  });

  it("goes on with a command whose connection ends, each byte of its output once", async () => {
    let daemon: ChildProcess | undefined;
    const lossy = new Connection({
      transport: async (token, events) => {
        const started = spawn(localDaemon(), ["serve", "--token", token]);
        daemon = started;
        started.stdout.on("data", (bytes: Buffer) => events.data(new Uint8Array(bytes)));
        started.on("exit", () => events.end("machine paused"));
        return {
          write: (bytes) => void started.stdin.write(bytes),
          close: () => void started.kill(),
        };
      },
    });
    let cuts = 0;
    const isBack = vi.fn(async () => {
      cuts += 1;
      await writeFile(join(root, `cut-${cuts}`), "");
      return true;
    });
    const kill = vi.fn(async () => {});
    const env = new LastingEnv(
      { connection: lossy, cwd: root, id: "test" },
      { id: "cut-off", isRestarted: false },
      kill,
      history,
      isBack,
    );
    let output = "";
    const script = `
      say() { for i do echo "é $i" | tee -a cut-off-runs; done; }
      until_cut() { until [ -e "cut-$1" ]; do sleep .02; done; }
      say 1 2; until_cut 1; say 3 4; until_cut 2; say 5 6; exit 3`;
    const result = await env.exec(
      script,
      {
        onOutput: (text) => {
          output += text;
          if (/é [24]\n$/.test(output)) {
            daemon?.kill("SIGKILL");
          }
        },
      },
      BACKGROUND_CONTEXT,
    );
    const lines = "é 1\né 2\né 3\né 4\né 5\né 6\n";
    expect({ result, output }).toEqual({
      result: { ok: true, value: { exitCode: 3 } },
      output: lines,
    });
    expect(await readFile(join(root, "cut-off-runs"), "utf8")).toBe(lines);
    expect(isBack).toHaveBeenCalledTimes(2);
    expect(kill).not.toHaveBeenCalled();
    isBack.mockResolvedValue(false);
    const lost = env.exec("sleep 5", {}, BACKGROUND_CONTEXT);
    await sleep(200);
    daemon?.kill("SIGKILL");
    expect((await lost).ok).toBe(false);
    expect(kill).toHaveBeenCalledOnce();
    await lossy.close();
  });

  it("releases the lock on death without passing it to user processes", async () => {
    const killed = await run(
      "kill",
      'test ! -e /proc/$$/fd/9 || exit 1; printf ready; kill -KILL "$PPID"',
    );
    expect(killed).toEqual({ output: "ready", exit: 137 });
    expect(await run("kill", "echo unexpected", true)).toEqual(killed);
  });

  it("says that a command ran out of time, whenever in a second it began", async () => {
    const ends = await Promise.all(
      Array.from({ length: 20 }, async (_, at) => {
        await sleep(at * 50);
        return (await run(`timeout-${at}`, "sleep 2", false, undefined, 0.1)).exit;
      }),
    );
    expect(ends).toEqual(ends.map(() => "timeout"));
  });

  it("streams to both followers and cleans up only expired, unlocked runs", async () => {
    const command =
      "echo start >> starts; echo before; until [ -f done ]; do sleep .02; done; echo after; exit 17";
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const live = run("live", command, false, first.resolve, 3);
    await first.promise;
    const replay = run("live", command, true, second.resolve);
    await second.promise;
    await run("recent", "echo recent");
    await run("expired", "true");
    for (const path of ["live/pid", "recent/pid", "expired/pid", "expired/exit"]) {
      await utimes(join(root, path), 0, 0);
    }
    await run("too-soon", "true");
    expect((await run("expired", "echo unexpected", true)).exit).toBe(0);
    history = new CommandHistory(root);
    await run("cleanup", "true");
    await writeFile(join(root, "done"), "");
    const expected = { output: "before\nafter\n", exit: 17 };
    expect(await live).toEqual(expected);
    expect(await replay).toEqual(expected);
    expect(await readFile(join(root, "starts"), "utf8")).toBe("start\n");
    expect((await run("recent", "echo unexpected", true)).output).toBe("recent\n");
    expect((await run("expired", "echo unexpected", true)).exit).toBe("unknown");
  });
});
