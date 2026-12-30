import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vite-plus/test";
import { startLocalRunner } from "./local-runner.ts";

it("reaps a disconnected live-test runner even during reconnect backoff", async ({ signal }) => {
  const { daemon, stop } = startLocalRunner(
    join(import.meta.dirname, ".."),
    ["offline", "--token", "test"],
    {
      ...process.env,
      CLOUD_AGENTS_URL: "http://127.0.0.1:0",
    },
  );
  try {
    let last = "";
    for await (const line of createInterface({ input: daemon.stdout, signal })) {
      last = line;
      if (line.includes("reconnecting")) {
        break;
      }
    }
    expect(last).toContain("reconnecting");
  } finally {
    await stop();
  }
  expect(daemon.signalCode).toBe("SIGKILL");
});
