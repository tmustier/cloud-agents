// Prints, as shell exports, the settings the live Worker has and this shell lacks, so a deploy without an .env
// uses the settings already in use. Test copies take them too.
import { execFileSync } from "node:child_process";

const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
const worker = "cloud-agents";
const NAMES = {
  OWNER: "CLOUD_AGENTS_OWNER",
  TIME_ZONE: "CLOUD_AGENTS_TIME_ZONE",
  ACCESS_TEAM_DOMAIN: "ACCESS_TEAM_DOMAIN",
  ACCESS_AUD: "ACCESS_AUD",
  ACCESS_EMAILS: "ACCESS_EMAILS",
  PORTAL_DOMAIN: "PORTAL_DOMAIN",
  FAST_STARTS: "FAST_STARTS",
  SHARED_INSTRUCTIONS_URL: "SHARED_INSTRUCTIONS_URL",
  SERVICE_REPO: "SERVICE_REPO",
  ANSWER_CHECK_REPOS: "ANSWER_CHECK_REPOS",
  MAP_TILE_LIGHT_URL: "MAP_TILE_LIGHT_URL",
  MAP_TILE_DARK_URL: "MAP_TILE_DARK_URL",
  MAP_TILE_ATTRIBUTION: "MAP_TILE_ATTRIBUTION",
  VISITS_D1_ID: "VISITS_D1_ID",
  KNOWLEDGE_BASE: "KNOWLEDGE_BASE",
};

async function read(path, allowMissing = false) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (allowMissing && response.status === 404) {
    return undefined;
  }
  if (!response.ok) {
    throw new Error(`Could not read ${path}: ${response.status}`);
  }
  return (await response.json()).result;
}

const settings = await read(`workers/scripts/${worker}/settings`, true);
if (settings === undefined) {
  process.exit(0);
}
const found = settings.bindings.flatMap(({ type, name, text }) =>
  type === "plain_text" && NAMES[name] !== undefined && text !== "" ? [[NAMES[name], text]] : [],
);
const seen = new Set(found.map(([name]) => name));
const visitsBinding = settings.bindings.find(
  ({ type, name }) => type === "d1" && name === "VISITS",
);
const visitsId = visitsBinding?.id ?? visitsBinding?.database_id;
if (!seen.has("VISITS_D1_ID") && typeof visitsId === "string" && visitsId !== "") {
  found.push(["VISITS_D1_ID", visitsId]);
}
if (typeof visitsBinding?.database_name === "string" && visitsBinding.database_name !== "") {
  found.push(["VISITS_D1_NAME", visitsBinding.database_name]);
}
if (typeof settings.placement?.region === "string" && settings.placement.region !== "") {
  found.push(["CLOUDFLARE_PLACEMENT", settings.placement.region]);
}
if (!seen.has("SERVICE_REPO")) {
  try {
    const remote = execFileSync("git", ["remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const match = remote.match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/i);
    if (match?.[1]) {
      found.push(["SERVICE_REPO", match[1]]);
    }
  } catch {
    // Not a git checkout or no origin remote.
  }
}
const [domain] = await read(`workers/domains?service=${worker}`);
if (domain !== undefined) {
  found.push(["CLOUD_AGENTS_DOMAIN", domain.hostname]);
}
for (const [name, value] of found) {
  if (!process.env[name]) {
    console.log(`export ${name}='${value.replaceAll("'", String.raw`'\''`)}'`);
  }
}
