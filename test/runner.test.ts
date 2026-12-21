import { describe, expect, it } from "vite-plus/test";
import {
  decodeRunnerDataFrame,
  encodeRunnerDataFrame,
  formatAgentTarget,
  normalizeRunnerId,
  parseAgentTarget,
  parseRunnerControlMessage,
  runnerDoName,
} from "../src/runner-protocol.ts";

describe("runner protocol and target parsing", () => {
  it("parses sandbox and runner targets safely", () => {
    expect(parseAgentTarget(undefined)).toEqual({ kind: "sandbox" });
    expect(parseAgentTarget("sandbox")).toEqual({ kind: "sandbox" });
    expect(parseAgentTarget("runner:MacBook-Pro")).toEqual({
      kind: "runner",
      runnerId: "macbook-pro",
    });
    expect(formatAgentTarget({ kind: "sandbox" })).toBe("sandbox");
    expect(formatAgentTarget({ kind: "runner", runnerId: "mac" })).toBe("runner:mac");
    expect(runnerDoName("ada", "mac")).toBe("ada:mac");
    expect(() => parseAgentTarget("ssh:host")).toThrow();
    expect(() => normalizeRunnerId("bad/id")).toThrow();
  });

  it("round-trips multiplexed binary data frames without corrupting payloads", () => {
    const payload = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    const frame = encodeRunnerDataFrame("sess-42", payload);
    const decoded = decodeRunnerDataFrame(frame);
    expect(decoded).toBeDefined();
    expect(decoded?.sessionId).toBe("sess-42");
    expect([...(decoded?.payload ?? [])]).toEqual([...payload]);
  });

  it("rejects truncated or empty binary frames", () => {
    expect(decodeRunnerDataFrame(new Uint8Array([]))).toBeUndefined();
    expect(decodeRunnerDataFrame(new Uint8Array([0]))).toBeUndefined();
    expect(decodeRunnerDataFrame(new Uint8Array([10, 65, 66]))).toBeUndefined();
  });

  it("parses runner control messages cleanly", () => {
    expect(
      parseRunnerControlMessage(
        JSON.stringify({
          type: "hello",
          hostname: "ada-mac",
          platform: "darwin-arm64",
          cwd: "/Users/example/projects",
          capabilities: ["pi-env", "rex"],
        }),
      ),
    ).toEqual({
      type: "hello",
      hostname: "ada-mac",
      platform: "darwin-arm64",
      cwd: "/Users/example/projects",
      capabilities: ["pi-env", "rex"],
    });
    expect(
      parseRunnerControlMessage(
        JSON.stringify({ type: "open", sessionId: "s1", token: "tok", cwd: "/tmp" }),
      ),
    ).toEqual({ type: "open", sessionId: "s1", token: "tok", cwd: "/tmp" });
    expect(parseRunnerControlMessage("not json")).toBeUndefined();
    expect(parseRunnerControlMessage(JSON.stringify({ type: "unknown" }))).toBeUndefined();
  });
});
