import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { Writable } from "node:stream";
import type { Readable } from "node:stream";
import { expect, it, vi } from "vite-plus/test";
import { execInParts } from "../src/sailbox-output.ts";
import type { MachineProcess, ProcessOptions } from "../src/sandbox-machine.ts";

const MIB = 1024 * 1024;

const bytesOf = (stream: Readable) =>
  new ReadableStream<Uint8Array>({
    async start(controller) {
      for await (const chunk of stream) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });

async function here(argv: Array<string>, options: ProcessOptions = {}): Promise<MachineProcess> {
  const child = spawn(argv[0] ?? "", argv.slice(1), { cwd: options.cwd, env: process.env });
  if (options.stdin && options.stdin !== "pipe") {
    void options.stdin.pipeTo(Writable.toWeb(child.stdin)).catch(() => {});
  } else {
    child.stdin.end();
  }
  return {
    stdin: null,
    stdout: bytesOf(child.stdout),
    stderr: bytesOf(child.stderr),
    exitCode: new Promise((resolve) => {
      child.on("close", (code) => resolve(code ?? 137));
    }),
    output: () => Promise.reject(new Error("unused")),
    kill: () => void child.kill("SIGKILL"),
  };
}

function disk(cuts: Array<number> = []) {
  const reads: Array<string> = [];
  return {
    reads,
    async read(path: string) {
      reads.push(path);
      const cut = cuts.shift();
      const file = createReadStream(path, cut === undefined ? {} : { end: cut - 1 });
      return bytesOf(file);
    },
  };
}

it("brings a large output whole and in order, also when a fetch is cut off", async () => {
  const made = "import sys\nfor i in range(150): sys.stdout.buffer.write(i.to_bytes(4) * 262144)";
  const files = disk([64 * MIB, 10 * MIB, 20 * MIB]);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const proc = await execInParts(here, files.read, ["python3", "-c", made]);
  const { stdout, stderr, exitCode } = await proc.output();
  expect(exitCode).toBe(0);
  expect(Buffer.from(stderr).toString()).toBe("");
  const expected = createHash("sha256");
  for (let i = 0; i < 150; i++) {
    const word = Buffer.alloc(4);
    word.writeUInt32BE(i);
    expected.update(Buffer.alloc(MIB, word));
  }
  expect(stdout.byteLength).toBe(150 * MIB);
  expect(createHash("sha256").update(Buffer.from(stdout)).digest("hex")).toBe(
    expected.digest("hex"),
  );
  expect(files.reads.map((path) => path.slice(-1))).toEqual(["0", "1", "1", "1", "2"]);
  expect(log).toHaveBeenCalledTimes(2);
  log.mockRestore();
  expect(existsSync(dirname(files.reads[0] ?? ""))).toBe(false);
});

it("passes on input, errors and the exit code of the command", async () => {
  const files = disk();
  const stdin = new Blob(["typed"]).stream();
  const proc = await execInParts(
    here,
    files.read,
    ["sh", "-c", 'cat; echo "$1" >&2; exit 7', "sh", 'it\'s "said"'],
    { stdin },
  );
  const { stdout, stderr, exitCode } = await proc.output();
  expect(Buffer.from(stdout).toString()).toBe("typed");
  expect(Buffer.from(stderr).toString()).toBe('it\'s "said"\n');
  expect(exitCode).toBe(7);
});

it("fetches nothing for a command without output", async () => {
  const files = disk();
  const proc = await execInParts(here, files.read, ["true"]);
  expect((await proc.output()).stdout.byteLength).toBe(0);
  expect(files.reads).toEqual([]);
});

it("keeps little on the disk while nothing is fetched, and nothing once a part cannot be", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const files = disk([1, 1, 1, 1]);
  const made = ["head", "-c", String(1000 * MIB), "/dev/zero"];
  const proc = await execInParts(here, files.read, made);
  await vi.waitFor(() => expect(files.reads).toHaveLength(1));
  const folder = dirname(files.reads[0] ?? "");
  await vi.waitFor(() => expect(readdirSync(folder)).toHaveLength(8), 5000);
  await expect(new Response(proc.stdout).text()).rejects.toThrow(
    `Could not fetch a command's output: it ended at 1 of ${64 * MIB} bytes`,
  );
  log.mockRestore();
  await vi.waitFor(() => expect(existsSync(folder)).toBe(false));
  await new Promise((resolve) => {
    setTimeout(resolve, 500);
  });
  expect(readdirSync("/var/tmp").filter((name) => folder.endsWith(name.slice(0, 43)))).toEqual([]);
});
