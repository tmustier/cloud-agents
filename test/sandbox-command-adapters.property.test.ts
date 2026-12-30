import { expect, it } from "vite-plus/test";
import { CloudflareMachine } from "../src/cloudflare-machine.ts";
import { E2bMachine } from "../src/e2b-machine.ts";
import { SailboxMachine } from "../src/sailbox-machine.ts";
import type { MachineProcess, ProcessOptions } from "../src/sandbox-machine.ts";
import { fake } from "./node-worker.ts";
import { fc } from "./property.ts";

const unused = async () => {
  throw new Error("unexpected request");
};
const machineProcess = async () => fake<MachineProcess>({ exitCode: Promise.resolve(0) });
const options = {
  load: () => ({ id: "vm", cpu: 2, memory: 2048, until: null }),
  save() {},
  call: unused,
  daemon: unused,
  runtime: unused,
  squashfuse: unused,
};

it("passes argv, cwd and input through without shell interpretation and lets explicit env override the guest defaults", async () => {
  const text = fc.oneof(
    fc.constantFrom("", "__proto__", "' $USER && echo\n", "שלום🙂"),
    fc.string(),
  );
  await fc.assert(
    fc.asyncProperty(fc.array(text), text, text, fc.boolean(), async (args, cwd, proxy, ignore) => {
      const argv = ["command", ...args];
      const env = { HTTPS_PROXY: proxy, USER: "one" };
      const stdin = new ReadableStream<Uint8Array>();
      const signal = new AbortController().signal;
      const request: ProcessOptions = {
        cwd,
        env,
        stdin,
        signal,
        ...(ignore && { stderr: "ignore" }),
      };
      const calls: Array<[Array<string>, ProcessOptions]> = [];
      const exec = async (command: Array<string>, passed: ProcessOptions) => {
        calls.push([command, passed]);
        return fake<MachineProcess>({});
      };
      class E2b extends E2bMachine {
        protected override run = async (
          _: unknown,
          cmd: Array<string>,
          opts: ProcessOptions = {},
        ) => exec(cmd, opts);
      }
      class Sailbox extends SailboxMachine {
        protected override run = async (
          _: unknown,
          cmd: Array<string>,
          opts: ProcessOptions = {},
        ) => exec(cmd, opts);
      }
      for (const machine of [
        new CloudflareMachine(fake({ exec }), "compact"),
        new E2b(options),
        new E2b({ ...options, proxy: true }),
        new Sailbox(options),
      ]) {
        await machine.exec([...argv], request);
        const last = calls.pop();
        expect(last?.[0]).toEqual(argv);
        const passed = last?.[1];
        expect(passed?.cwd).toBe(cwd);
        expect(passed?.env?.["HTTPS_PROXY"]).toBe(proxy);
        expect(passed?.env?.["USER"]).toBe("one");
        expect(passed?.stdin).toBe(stdin);
        expect(passed?.signal).toBe(signal);
        expect(passed?.stderr).toBe(request.stderr);
      }
    }),
  );
});

it("stages exactly one copy of each byte and drains delayed ranges before reporting a failed upload", async () => {
  const part = 64 * 1024 * 1024;
  const sizeOf = fc.oneof(fc.constantFrom(0, 1, 2, 3, part - 1, part, part + 1), fc.nat(9 * part));
  await fc.assert(
    fc.asyncProperty(sizeOf, fc.boolean(), fc.scheduler(), async (size, fail, scheduler) => {
      for (const provider of ["e2b", "sailbox"]) {
        const path = "/tmp/stage";
        type Range = { offset: number; length: number };
        const ranges: Array<Range> = [];
        const files = new Map<string, Range>();
        const writes: Array<Range> = [];
        let pending = 0;

        class E2b extends E2bMachine {
          protected override async process(argv: Array<string>, opts?: ProcessOptions) {
            const [, offset, length] = argv.slice(-3);
            const range = ranges[Number(await new Response(opts?.stdin).text())];
            expect(range).toEqual({ offset: Number(offset), length: Number(length) });
            if (range) {
              writes.push(range);
            }
            return machineProcess();
          }
        }
        class Sailbox extends SailboxMachine {
          protected override async process(argv: Array<string>) {
            if (argv[0] === "sh") {
              for (const name of argv.slice(argv.indexOf(path) + 1)) {
                const range = files.get(name);
                if (!range) {
                  throw new Error("missing piece");
                }
                writes.push(range);
              }
            }
            return machineProcess();
          }
        }
        const machine =
          provider === "e2b"
            ? new E2b(options)
            : new Sailbox({
                ...options,
                async call(call) {
                  if (call.action !== "process") {
                    throw new Error("unexpected request");
                  }
                  const name = new URL(call.request.url).searchParams.get("path");
                  const range = ranges[Number(await call.request.text())];
                  if (!name || !range) {
                    throw new Error("bad upload");
                  }
                  if (name === path) {
                    writes.push(range);
                  } else {
                    files.set(name, range);
                  }
                  return Response.json({ size_bytes: range.length });
                },
              });
        const staging = machine
          .stageFile(path, {
            size,
            async read(offset, length) {
              const index = ranges.push({ offset, length }) - 1;
              pending++;
              await scheduler.schedule(Promise.resolve(), `range ${index}`);
              pending--;
              if (fail && index === 0) {
                throw new Error("source changed");
              }
              return new ReadableStream<Uint8Array>({
                start(c) {
                  c.enqueue(Buffer.from(String(index)));
                  c.close();
                },
              });
            },
          })
          .then(
            () => ({ pending, failed: false }),
            (error: unknown) => ({ pending, failed: true, error }),
          );
        await scheduler.waitIdle();
        const result = await staging;
        expect(result.pending).toBe(0);
        if (fail) {
          expect(result).toMatchObject({ failed: true, error: new Error("source changed") });
          continue;
        }
        expect(result.failed).toBe(false);
        expect(writes.length).toBeGreaterThan(0);
        if (provider === "e2b") {
          writes.sort((a, b) => a.offset - b.offset);
        }
        let next = 0;
        for (const range of writes) {
          expect(range.offset).toBe(next);
          next += range.length;
        }
        expect(next).toBe(size);
      }
    }),
  );
});
