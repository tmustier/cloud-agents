import { expect, it } from "vite-plus/test";
import { parityProbe, parityResult, providers } from "../scripts/sandbox-parity.ts";

const command = { role: "tool call", text: 'bash {"command":"bash /tmp/sandbox-parity.sh"}' };
const marker = "parity-this-run";
const text = "Node v26.15.1, npm 11.21.3\nsandbox parity passed\n";
const output = { role: "tool result", text: `${text}${marker}\n` };

it("accepts the probe result, not a model reply, a failed command or an unrelated echo", () => {
  expect(parityResult([command, output], marker)).toBe(text);
  expect(
    parityResult(
      [
        { role: "tool call", text: 'read_file_ref {"fileId":"script"}' },
        command,
        { role: "tool result", text: "Saved file" },
        output,
      ],
      marker,
    ),
  ).toBe(text);
  const withStatus = {
    role: "tool call",
    text: `bash ${JSON.stringify({ command: 'bash /tmp/sandbox-parity.sh; echo "exit code: $?"' })}`,
  };
  expect(
    parityResult([withStatus, { ...output, text: output.text + "exit code: 0\n" }], marker),
  ).toBe(text + "exit code: 0\n");
  for (const lines of [
    [command, { ...output, role: "assistant" }],
    [command, { ...output, text }],
    [command, { ...output, text: `${text}parity-another-run\n` }],
    [
      {
        ...command,
        text: `bash ${JSON.stringify({ command: `bash /tmp/sandbox-parity.sh; echo ${marker}` })}`,
      },
      output,
    ],
    [command, { ...output, role: "tool error" }],
    [{ ...command, text: 'bash {"command":"echo sandbox parity passed"}' }, output],
  ]) {
    expect(() => parityResult(lines, marker)).toThrow("did not pass");
  }
});

it.each(providers)(
  "checks the actual provider and cleans up even on mismatch: %s",
  async (provider) => {
    const calls: Array<string> = [];
    const api = async (method: string, path: string, body?: unknown) => {
      calls.push(`${method} ${path}`);
      if (path === "/files?name=sandbox-parity.sh") {
        expect(Buffer.isBuffer(body)).toBe(true);
        return { status: 201, json: { id: "script" } };
      }
      if (path === "/agents") {
        expect(body).toMatchObject({ sandboxProvider: provider, files: ["script"] });
        return { status: 201, json: { id: "probe", operationId: "op" } };
      }
      if (path === "/agents/probe/wait/op") {
        return { status: 200, json: { status: "done" } };
      }
      if (path === "/agents/probe") {
        return { status: 200, json: { sandboxProvider: "other" } };
      }
      return { status: 200, json: {} };
    };
    await expect(parityProbe(api, provider, "test")).rejects.toThrow(`did not run on ${provider}`);
    expect(calls.slice(-2)).toEqual(["POST /agents/probe/stop", "DELETE /files/script"]);
  },
);
