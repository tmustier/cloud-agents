import { cloudflareReadError } from "../src/egress-policy.ts";

const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
const managed = token === "set-by-cloud-agents";
const login = managed ? "Sandbox deploy login" : "Cloudflare login";
function fail(reason) {
  console.error(`${login}: ${reason}`);
  process.exit(1);
}

const response = await fetch("https://api.cloudflare.com/client/v4/accounts", {
  headers: { authorization: `Bearer ${token}` },
  redirect: "manual",
}).catch(() => fail("Could not reach the Cloudflare accounts API."));
if (!response.ok) {
  fail(await cloudflareReadError(response, "Listing Cloudflare accounts"));
}
const data = await response
  .json()
  .catch(() => fail("Invalid response listing Cloudflare accounts."));
if (data?.success !== true || !Array.isArray(data.result) || !data.result.length) {
  fail("No Cloudflare account available.");
}
if (!account && data.result.length !== 1) {
  fail("More than one account available. Set CLOUDFLARE_ACCOUNT_ID.");
}
const selected = account || data.result[0]?.id;
if (!/^[a-f0-9]{32}$/.test(selected) || !data.result.some((entry) => entry?.id === selected)) {
  fail("The configured Cloudflare account is not available to this login.");
}
if (managed) {
  console.error(`${login}: found account ${selected}. Write access has not been tested.`);
}
process.stdout.write(selected);
