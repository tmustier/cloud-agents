import { ChildProcess } from "node:child_process";
import { readSync, writeSync } from "node:fs";

function hold(pid) {
  writeSync(1, String(pid));
  readSync(0, Buffer.alloc(1));
}

if (process.argv.includes("--strictPort")) {
  if (process.env.INTERRUPT_AT === "vp") {
    process.on("SIGTERM", () => process.stdout.write("ignored"));
    hold(process.pid);
  }
} else if (process.env.INTERRUPT_AT === "spawn") {
  const spawn = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function (options) {
    const result = spawn.call(this, options);
    if (options.args.includes("--strictPort")) {
      hold(this.pid);
    }
    return result;
  };
}
