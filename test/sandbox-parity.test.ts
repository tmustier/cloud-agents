import { expect, it } from "vite-plus/test";
import { parityProbe, parityResult, providers } from "../scripts/sandbox-parity.ts";

const command = { role: "tool call", text: 'bash {"command":"bash /tmp/sandbox-parity.sh"}' };
const output = { role: "tool result", text: "Node v26.15.1, npm 11.21.3\nsandbox parity passed\n" };

it("accepts the probe result, not a model reply, a failed command or an unrelated echo", () => {
  expect(parityResult([command, output])).toBe(output.text);
  for (const lines of [
    [command, { ...output, role: "assistant" }],
    [command, { ...output, role: "tool error" }],
    [{ ...command, text: 'bash {"command":"echo sandbox parity passed"}' }, output],
  ]) {
    expect(() => parityResult(lines)).toThrow("did not pass");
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
