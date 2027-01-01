// Refuses a deploy that would clear a setting the live Worker has: a build without its settings would otherwise
// deploy a Worker nobody can sign in to.
if (process.env["CLOUD_AGENTS_OFFLINE"] === "1") {
  console.error(
    "Not deploying: CLOUD_AGENTS_OFFLINE=1 is set. Unset CLOUD_AGENTS_OFFLINE before deploying.",
  );
  process.exit(1);
}
const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
const worker = process.env["CLOUD_AGENTS_WORKER"] || "cloud-agents";
// The deploy of a test copy gives it all the settings it is to have.
if (worker.startsWith("cloud-agents-test-")) {
  process.exit(0);
}
/** Those that cloudflare.config.ts gives a value when none is set. */
const COMPUTED = new Set(["ACCOUNT_ID", "WORKER_ORIGIN", "SANDBOX_INSTANCE", "KNOWLEDGE_BASE"]);
/** Plain-text settings whose default value matches an unset environment variable. */
const DEFAULTS = new Map([["TIME_ZONE", "UTC"]]);
/** Settings that earlier releases had and nothing reads any more. */
const RETIRED = new Set(["ANSWER_CHECK_REPOS"]);

async function read(path) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (response.status === 404) {
    return undefined;
  }
  if (!response.ok) {
    throw new Error(`Could not read ${path}: ${response.status}`);
  }
  return (await response.json()).result;
}

const settings = await read(`workers/scripts/${worker}/settings`);
const cleared = (settings?.bindings ?? [])
  .filter(
    ({ type, name, text }) =>
      type === "plain_text" &&
      text !== "" &&
      !COMPUTED.has(name) &&
      !RETIRED.has(name) &&
      DEFAULTS.get(name) !== text,
  )
  .filter(({ name }) => !process.env[name] && !process.env[`CLOUD_AGENTS_${name}`])
  .map(({ name }) => name);
const domains = (await read(`workers/domains?service=${worker}`)) ?? [];
if (domains.length > 0 && !process.env["CLOUD_AGENTS_DOMAIN"]) {
  cleared.push("CLOUD_AGENTS_DOMAIN");
}
if (cleared.length > 0) {
  console.error(
    `Not deploying: ${worker} has these settings now and this deploy would clear them: ${cleared.join(", ")}. Set them in .env, or in the build's variables.`,
  );
  process.exit(1);
}
