import { execFileSync } from "node:child_process";
import { it } from "vite-plus/test";

it("a project image is fetched whole in ranges, whatever breaks off, or not at all", () => {
  execFileSync("python3", ["-I", "test/project-image-files.py"]);
});
