import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";

export function startLocalRunner(root: string, args: Array<string>, env: NodeJS.ProcessEnv) {
  const daemon = spawn(
    process.execPath,
    [join(root, "cli", "cloud-agents.ts"), "runner", "start", ...args],
    {
      cwd: root,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const closed = once(daemon, "close");
  const stop = async () => {
    if (daemon.pid !== undefined && daemon.exitCode === null && daemon.signalCode === null) {
      process.kill(-daemon.pid, "SIGKILL");
    }
    await closed;
  };
  return { daemon, stop };
}
