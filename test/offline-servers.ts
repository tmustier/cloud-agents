import { spawnSync } from "node:child_process";

/** The processes of the offline Worker on `port` that still run. */
export function offlineServers(port: number): Array<string> {
  return spawnSync("ps", ["-Ao", "stat=,args="], { encoding: "utf8" })
    .stdout.split("\n")
    .filter((line) => line.includes(`--port ${port} `) && !line.startsWith("Z"))
    .filter((line) => line.includes("--strictPort"));
}
