// Runs in a sandbox, with node: opens { url } in a new tab of its Chrome.
import { inChrome } from "./sandbox-chrome.mjs";

await inChrome(async (chrome, { url }) => {
  await chrome.send("Target.createTarget", { url });
  return "opened";
});
