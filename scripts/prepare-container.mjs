// Copies the pi-env daemon that matches the installed @earendil-works/pi-env into the container build context.
import { chmodSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-env"));
const pkg = join(dirname(entry), "..");
copyFileSync(join(pkg, "bin/pi-env-linux-x64/pi-env"), "container/pi-env");
chmodSync("container/pi-env", 0o755);
console.log("container/pi-env ready");
