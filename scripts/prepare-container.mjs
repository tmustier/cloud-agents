// Copies the pi-env daemon that matches the installed @earendil-works/pi-env into the container build context, and
// writes down the current Chrome release.
import { chmodSync, copyFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-env"));
const pkg = join(dirname(entry), "..");
copyFileSync(join(pkg, "bin/pi-env-linux-x64/pi-env"), "container/pi-env");
chmodSync("container/pi-env", 0o755);
console.log("container/pi-env ready");

const releases = await fetch(
  "https://versionhistory.googleapis.com/v1/chrome/platforms/linux/channels/stable/versions?pageSize=1",
);
if (!releases.ok) {
  throw new Error(`Could not read Chrome's current version: ${releases.status}`);
}
const { versions } = await releases.json();
writeFileSync("container/chrome-version", `${versions[0].version}\n`);
console.log(`Chrome ${versions[0].version}`);
