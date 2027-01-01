import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { FileChanges, withFileChanges } from "../src/file-changes.ts";
import { frameWriter } from "../src/frame-writer.ts";

type ChangeInput = {
  path: string;
  content?: string;
  edits?: Array<{ oldText: string; newText: string }>;
};

describe.runIf(process.platform === "linux")("edit and write on a distant machine", () => {
  let root: string;
  let trips = 0;
  let connection: Connection;
  const changes = new FileChanges();

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "changes-"));
    connection = new Connection({
      transport: async (token, events) => {
        const daemon = spawn(localDaemon(), ["serve", "--token", token]);
        daemon.stdout.on("data", (bytes: Buffer) => events.data(new Uint8Array(bytes)));
        daemon.on("exit", () => events.end("ended"));
        const stdin: WritableStream<Uint8Array> = Writable.toWeb(daemon.stdin);
        const pipe = stdin.getWriter();
        const input = frameWriter(
          new WritableStream({
            async write(bytes) {
              trips++;
              await sleep(20);
              await pipe.write(bytes);
            },
          }),
          (error) => events.end(String(error)),
        );
        return { write: (bytes) => input.write(bytes), close: () => void daemon.kill() };
      },
    });
    await connection.info();
  });
  beforeEach(() => {
    trips = 0;
  });
  afterAll(async () => {
    await connection.close();
    await rm(root, { recursive: true, force: true });
  });

  const tools = withFileChanges({ name: "coding", tools: createCodingTools().tools }, (work) =>
    changes.run({ connection, cwd: root, id: "test" }, work),
  ).tools;
  async function call(name: "edit" | "write", args: ChangeInput) {
    const tool = tools?.find((candidate) => candidate.name === name);
    if (!tool) {
      throw new Error(`No ${name}`);
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- both tools use nothing else of the harness.
    const api = { env: undefined as ExecutionEnv | undefined } as Parameters<
      typeof tool.execute
    >[1];
    return tool.execute(args, api, BACKGROUND_CONTEXT);
  }
  const edit = (path: string, oldText: string, newText: string) =>
    call("edit", { path, edits: [{ oldText, newText }] });
  const contents = (path: string) => readFile(join(root, path), "utf8");

  it("writes in one trip, in a new folder too", async () => {
    await call("write", { path: "new/folder/a.txt", content: "one" });
    expect(await contents("new/folder/a.txt")).toBe("one");
    expect(trips).toBe(1);
  });

  it("edits in two trips, keeping the byte order mark and line endings", async () => {
    await writeFile(join(root, "b.txt"), "\uFEFFün\r\nzwei\r\n");
    await edit("b.txt", "zwei", "deux");
    expect(await contents("b.txt")).toBe("\uFEFFün\r\ndeux\r\n");
    expect(trips).toBe(2);
  });

  it("refuses a folder and a missing file", async () => {
    await mkdir(join(root, "folder"));
    await expect(edit("folder", "a", "b")).rejects.toThrow("Path is not a file");
    await expect(edit("missing.txt", "a", "b")).rejects.toThrow("Error code: not_found");
  });

  it("keeps every edit of one file made at once, whichever path each has", async () => {
    const lines = Array.from({ length: 8 }, (_, i) => `line ${i};`);
    await writeFile(join(root, "c.txt"), lines.join("\n"));
    await symlink(join(root, "c.txt"), join(root, "link.txt"));
    await Promise.all(
      lines.map((line, i) => edit(i % 2 ? "c.txt" : "link.txt", line, `done ${i};`)),
    );
    expect(await contents("c.txt")).toBe(lines.map((_, i) => `done ${i};`).join("\n"));
  });

  it("sends changes of different files made at once together", async () => {
    await Promise.all(
      Array.from({ length: 10 }, async (_, i) =>
        call("write", { path: `many/${i}.txt`, content: `${i}` }),
      ),
    );
    expect(await contents("many/9.txt")).toBe("9");
    expect(trips).toBeLessThan(8);
  });

  it("reads what another process wrote since", async () => {
    await changes.run({ connection, cwd: root, id: "test" }, async (env) => {
      const path = join(root, "d.txt");
      await writeFile(path, "before");
      getOrThrow(await env.fileInfo(path, BACKGROUND_CONTEXT));
      expect(getOrThrow(await env.readTextFile(path, BACKGROUND_CONTEXT))).toBe("before");
      await writeFile(path, "after");
      expect(getOrThrow(await env.readTextFile(path, BACKGROUND_CONTEXT))).toBe("after");
    });
  });
});
