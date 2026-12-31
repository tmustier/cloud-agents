import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { expect, it, vi } from "vite-plus/test";
import { withDoing } from "../src/doing.ts";
import { withLastingCommands } from "../src/lasting-commands.ts";
import type { WakeCommand } from "../src/lasting-commands.ts";
import { fake } from "./node-worker.ts";

function harness() {
  const coding = withDoing(createCodingTools());
  const exec = vi.fn(async () => ({ ok: true, value: { exitCode: 0 } }));
  const check = vi.fn(async () => {});
  const start = vi.fn<(request: WakeCommand) => Promise<void>>(async () => {});
  const tools = withLastingCommands(coding, () => fake({ cwd: "/workspace", exec }), check, start);
  const bash = tools.tools?.find((tool) => tool.name === "bash");
  if (!bash) {
    throw new Error("missing bash");
  }
  let id: string | undefined;
  const diagnostic = vi.fn();
  const api = {
    async memo(key: string, candidate: string) {
      expect(key).toBe("command");
      id ??= candidate;
      return id;
    },
    diagnostic,
    retainedOutput: () => ({ text: "", truncated: false }),
  };
  return {
    runner: coding.tools?.find((tool) => tool.name === "bash"),
    bash,
    exec,
    check,
    start,
    diagnostic,
    run: (args: Record<string, string | boolean | number>) =>
      bash.execute(args, fake(api), BACKGROUND_CONTEXT),
  };
}

it("adds wake to Pi's sandbox bash schema without changing the runner", () => {
  const { runner, bash } = harness();
  expect(bash.parameters).toMatchObject({
    required: ["command"],
    properties: {
      command: { type: "string" },
      doing: { type: "string" },
      timeout: { type: "number" },
      wake: { type: "boolean" },
    },
  });
  expect(runner?.parameters).not.toHaveProperty("properties.wake");
});

it("reuses the same wake id on replay without foreground execution or memory checks", async () => {
  const { run, start, exec, check } = harness();
  const args = { command: "npm test", doing: "Running the tests", wake: true };
  const first = await run(args);
  expect(await run(args)).toEqual(first);
  const id = start.mock.calls[0]?.[0].id;
  expect(id).toBeTruthy();
  const request = { id, command: args.command, doing: args.doing, seconds: 1800 };
  expect(start.mock.calls).toEqual([[request], [request]]);
  expect(first.output).toEqual([
    { type: "text", text: expect.stringContaining(`action=stop and id=${id}`) },
  ]);
  expect(exec).not.toHaveBeenCalled();
  expect(check).not.toHaveBeenCalled();
});

it("uses timeout in seconds and rejects a non-positive limit before scheduling", async () => {
  const { run, start } = harness();
  await expect(run({ command: "true", wake: true, timeout: 0 })).rejects.toThrow("timeout");
  await run({ command: "true", wake: true, timeout: 12.5 });
  expect(start.mock.calls).toEqual([[{ id: expect.any(String), command: "true", seconds: 12.5 }]]);
});

it.each([
  ["npm test >log 2>&1 &", true],
  ["run & echo $! >pid", true],
  ["run & # background\necho $!", true],
  ["true &&\necho 'a & b' >&2", false],
  [String.raw`echo \&`, false],
])("keeps ordinary bash foreground semantics for %s", async (command, warn) => {
  const { run, start, exec, check, diagnostic } = harness();
  const result = await run({ command, timeout: 5, wake: false });
  expect(result.structuredOutput).toMatchObject({ exitCode: 0 });
  expect(exec).toHaveBeenCalledExactlyOnceWith(
    command,
    expect.objectContaining({ timeout: 5 }),
    BACKGROUND_CONTEXT,
  );
  expect(check).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  if (warn) {
    expect(diagnostic).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("wake:true") }),
    );
  } else {
    expect(diagnostic).not.toHaveBeenCalled();
  }
});
