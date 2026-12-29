// Deletes the test copies that `npm run test:e2e` kept and nobody has deployed to for a day, in any checkout: one whose
// checkout was never cleaned up would otherwise stay. A later run in that checkout deploys a new one under the name.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
if (existsSync(join(root, ".env"))) {
  process.loadEnvFile(join(root, ".env"));
}
// agent-default (not a user rule): 2026-12-29
const UNUSED_MS = 24 * 60 * 60_000;
const account = process.env["CLOUDFLARE_ACCOUNT_ID"];
const token =
  process.env["CLOUDFLARE_API_TOKEN"] ||
  JSON.parse(
    execFileSync(join(root, "node_modules/.bin/wrangler"), ["auth", "token", "--json"], {
      encoding: "utf8",
    }),
  ).token;
if (!account) {
  throw new Error("Set CLOUDFLARE_ACCOUNT_ID to find old test copies");
}
const response = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts`,
  { headers: { authorization: `Bearer ${token}` } },
);
const body = await response.json();
if (!response.ok || !Array.isArray(body.result)) {
  throw new Error(`Could not list Workers (${response.status}): ${JSON.stringify(body.errors)}`);
}
const old = body.result.filter(
  ({ id, modified_on: modified }) =>
    /^cloud-agents-test-e2e-[a-z0-9-]+$/.test(id) && Date.now() - Date.parse(modified) > UNUSED_MS,
);
for (const { id, modified_on: modified } of old) {
  console.error(`Deleting ${id}, a kept test copy last deployed ${modified}`);
  execFileSync(
    join(root, "node_modules/.bin/cf"),
    ["workers", "delete", id, "--delete-containers", "--force"],
    {
      cwd: root,
      env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
}
