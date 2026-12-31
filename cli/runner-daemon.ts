import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { normalizeRunnerId } from "../src/runner-protocol.ts";
import { isReplaced, removeOlderCopies } from "./runner-copy.ts";
import { resolveLocalPiEnvBinary, runOutboundRunner, startFailure } from "./runner.ts";
import { runnerOptions } from "./runner-options.ts";

// agent-default (not a user rule): 2026-12-31 — macOS checks a program it hasn't run before, which can take seconds.
const TRIAL_MS = 30_000;

/** Starts the helper once in `cwd` and waits for its first output. */
function tryHelper(cwd: string): Promise<void> {
  const token = "0".repeat(32);
  return new Promise((resolve, reject) => {
    const child = spawn(resolveLocalPiEnvBinary(), ["serve", "--token", token], { cwd });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`pi-env did not answer within ${TRIAL_MS / 1000} s`));
    }, TRIAL_MS);
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("latin1");
      if (output.includes(`PI-ENV ${token}\n`)) {
        clearTimeout(timer);
        child.kill();
        resolve();
      }
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(startFailure(error, cwd)));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`pi-env exited (${code ?? signal})`));
    });
  });
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cwd: { type: "string" },
    "share-network": { type: "boolean", default: false },
    try: { type: "boolean", default: false },
  },
});
if (values.try) {
  await tryHelper(values.cwd ?? homedir());
} else {
  const copy = join(import.meta.dirname, "..");
  removeOlderCopies(copy);
  await runOutboundRunner({
    ...runnerOptions(
      process.env["CLOUD_AGENTS_CONFIG_DIR"] || join(homedir(), ".config", "cloud-agents"),
      {
        id: normalizeRunnerId(positionals[0] ?? ""),
        cwd: values.cwd,
        shareNetwork: values["share-network"],
      },
    ),
    isReplaced: () => isReplaced(copy),
  });
  // The socket of a dead connection would keep the process.
  process.exit();
}
