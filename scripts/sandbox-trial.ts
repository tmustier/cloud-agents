import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { compile, obj, str } from "@earendil-works/pi-schema";
import { formatTrial } from "../src/sandbox-report.ts";

export { formatTrial };

function config() {
  const { CLOUD_AGENTS_URL: url, CLOUD_AGENTS_TOKEN: token } = process.env;
  if (url && token) {
    return { url, token };
  }
  if (url !== undefined || token !== undefined) {
    throw new Error(
      "Set both CLOUD_AGENTS_URL and CLOUD_AGENTS_TOKEN, or unset both to use the saved config",
    );
  }
  const file = join(homedir(), ".config", "cloud-agents", "config.json");
  const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
  const schema = compile(obj({ url: str(), token: str() }, { open: true }));
  if (!schema.check(saved)) {
    throw new Error(`Invalid config in ${file}`);
  }
  return saved;
}

const timestamp = (s: string) => (/^\d+$/.test(s) ? Number(s) : Date.parse(s));

if (import.meta.main) {
  const [start, end, ...extra] = process.argv.slice(2);
  const from = timestamp(start ?? ""),
    to = end === undefined ? Math.floor(Date.now() / 60_000) * 60_000 : timestamp(end);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from >= to || extra.length) {
    throw new Error(
      "Usage: node scripts/sandbox-trial.ts FROM [TO] (ISO date or Unix milliseconds)",
    );
  }
  const { url, token } = config();
  const response = await fetch(
    `${url.replace(/\/$/, "")}/sandbox-provider/trial/report?from=${from}&to=${to}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  if (!response.ok) {
    throw new Error(`Trial report: HTTP ${response.status} ${await response.text()}`);
  }
  process.stdout.write(`${formatTrial(await response.json())}\n`);
}
