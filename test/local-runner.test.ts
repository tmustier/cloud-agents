import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { startLocalRunner } from "./local-runner.ts";

it("reaps a disconnected live-test runner even during reconnect backoff", async () => {
  const { daemon, stop } = startLocalRunner(
    join(import.meta.dirname, ".."),
    ["offline", "--token", "test"],
    {
      ...process.env,
      CLOUD_AGENTS_URL: "http://127.0.0.1:0",
    },
  );
  try {
    let logs = "";
    daemon.stdout.on("data", (chunk: Buffer) => {
      logs += chunk.toString("utf8");
    });
    await expect.poll(() => logs).toContain("reconnecting");
  } finally {
    await stop();
  }
  expect(daemon.signalCode).toBe("SIGKILL");
});
