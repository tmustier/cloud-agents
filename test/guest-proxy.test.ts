import { execFileSync } from "node:child_process";
import { it } from "vite-plus/test";

it("serves curl and Git through the guest tunnel across proxy restarts", () => {
  execFileSync("python3", ["-I", "test/guest-proxy.py"]);
});
