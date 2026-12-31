import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig, defineContainer, exports, triggers } from "cf/config";
// cf's dev runner fails to load a module of the Worker's that this file imports too, so none here is from src/.
import { normalizeAccessTeamDomain } from "./scripts/access-domain.ts";
import { portalDomainProblem } from "./scripts/portal-domain.ts";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const isOffline =
  process.env["CLOUD_AGENTS_OFFLINE"] === "1" ||
  process.argv.some(
    (arg, index) =>
      arg === "--mode=offline" || (arg === "--mode" && process.argv[index + 1] === "offline"),
  );

if (isOffline && process.argv.includes("deploy")) {
  throw new Error(
    "Refusing to deploy with CLOUD_AGENTS_OFFLINE=1 (or --mode offline). Unset CLOUD_AGENTS_OFFLINE before deploying.",
  );
}

// Deployment settings live in an untracked .env file; see .env.example.
if (!isOffline && existsSync(".env")) {
  process.loadEnvFile(".env");
}

const workerName = isOffline
  ? "cloud-agents-offline"
  : process.env["CLOUD_AGENTS_WORKER"] || "cloud-agents";
const live = !isOffline && workerName === "cloud-agents";
const e2e =
  !isOffline &&
  workerName.startsWith("cloud-agents-test-") &&
  Boolean(process.env["E2E_DEPLOY_ID"]);
const accountId = isOffline ? undefined : process.env["CLOUDFLARE_ACCOUNT_ID"] || undefined;
// Only the real Worker takes the address; test Workers read the same .env.
const domains =
  live && process.env["CLOUD_AGENTS_DOMAIN"] ? [process.env["CLOUD_AGENTS_DOMAIN"]] : [];
const givenPortalDomain = isOffline ? "" : (process.env["PORTAL_DOMAIN"] ?? "").toLowerCase();
const portalDomain = !live || givenPortalDomain === "off" ? "" : givenPortalDomain;
const portalProblem =
  portalDomain === "" ? undefined : portalDomainProblem(portalDomain, domains[0]);
if (portalProblem !== undefined) {
  throw new Error(portalProblem);
}
const owner = isOffline ? "offline" : process.env["CLOUD_AGENTS_OWNER"] || "owner";
const accessTeamDomain = isOffline
  ? ""
  : normalizeAccessTeamDomain(process.env["ACCESS_TEAM_DOMAIN"] ?? "");

// scripts/deploy.sh names the images it built or found; without it the CLI builds them from the Dockerfiles.
const sandboxImage = process.env["SANDBOX_IMAGE"];
const jobsImage = process.env["JOBS_IMAGE"];
const speechImage = process.env["SPEECH_IMAGE"];

// Durable Object-managed containers select instance size at runtime in src/sandbox.ts, not per application.
const sandbox = defineContainer({
  name: `${workerName}-agent`,
  schedulingPolicy: "durable-object",
  images: {
    sandbox: sandboxImage ? { reference: sandboxImage } : { dockerfile: "./container/Dockerfile" },
  },
});

const jobs = defineContainer({
  name: `${workerName}-jobs`,
  schedulingPolicy: "durable-object",
  images: {
    jobs: jobsImage ? { reference: jobsImage } : { dockerfile: "./container-jobs/Dockerfile" },
  },
});

const speech = defineContainer({
  name: `${workerName}-speech`,
  schedulingPolicy: "durable-object",
  images: {
    speech: speechImage
      ? { reference: speechImage }
      : { dockerfile: "./container-speech/Dockerfile" },
  },
});

// cf dev excludes modules imported by its config from the Worker module graph.
const testStorage: unknown = JSON.parse(readFileSync("src/test-storage.json", "utf8"));
if (
  typeof testStorage !== "object" ||
  testStorage === null ||
  !("FILES" in testStorage) ||
  typeof testStorage.FILES !== "string" ||
  !("KB" in testStorage) ||
  typeof testStorage.KB !== "string"
) {
  throw new Error("Missing test bucket names in src/test-storage.json");
}
const visitsD1Id = isOffline ? "" : process.env["VISITS_D1_ID"] || "";
const placementRegion = isOffline ? "" : process.env["CLOUDFLARE_PLACEMENT"] || "";
const storage = live
  ? {
      KB: bindings.r2({ name: "cloud-agents-kb" }),
      FILES: bindings.r2({ name: "cloud-agents-files" }),
      AI: bindings.ai(),
      ...(visitsD1Id !== "" && {
        VISITS: bindings.d1({
          name: process.env["VISITS_D1_NAME"] || "kb-telemetry",
          id: visitsD1Id,
        }),
      }),
    }
  : { KB: bindings.r2({ name: testStorage.KB }), FILES: bindings.r2({ name: testStorage.FILES }) };

const placed = live && placementRegion !== "" ? { placement: { region: placementRegion } } : {};

export default defineConfig({
  accountId,
  containers: [sandbox, jobs, speech],
  worker: {
    name: workerName,
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint,
    // Nothing is served before the Worker has checked who asks.
    assets: { notFoundHandling: "single-page-application", runWorkerFirst: true },
    // Cloudflare turns this address off once there is a custom domain; Pi, the CLI and runners use it.
    workersDev: true,
    domains,
    triggers: portalDomain === "" ? [] : [triggers.fetch({ pattern: `*.${portalDomain}/*` })],
    ...placed,
    observability: { enabled: true, issues: { enabled: true } },
    // A busy agent keeps its code until it is idle or an hour has passed, so a release seldom cuts off its run (Thomas
    // chose an hour, 2026-12-26). cf's config has no field for it yet: wrangler's `code_update_strategy`, as metadata.
    unsafe: {
      metadata: {
        code_update_strategy:
          workerName.startsWith("cloud-agents-test-") && process.env["E2E_INTERRUPT"] === "1"
            ? { mode: "immediate" }
            : { mode: "deferred", max_delay: 3600 },
      },
    },
    env: {
      OWNER: bindings.text(owner),
      ACCOUNT_ID: bindings.text(accountId ?? ""),
      API_TOKEN: bindings.secret(),
      PROFILE_KEY: bindings.secret(),
      WORKER_ORIGIN: bindings.text(process.env["WORKER_ORIGIN"] ?? ""),
      DOMAIN: bindings.text(domains[0] ?? ""),
      ASSETS: bindings.assets(),
      PORTAL_DOMAIN: bindings.text(portalDomain),
      FAST_STARTS: bindings.text(isOffline ? "" : (process.env["FAST_STARTS"] ?? "")),
      CLOUD_AGENTS_DOMAIN: bindings.text(
        isOffline ? "" : (process.env["CLOUD_AGENTS_DOMAIN"] ?? ""),
      ),
      ACCESS_TEAM_DOMAIN: bindings.text(accessTeamDomain),
      ACCESS_AUD: bindings.text(isOffline ? "" : (process.env["ACCESS_AUD"] ?? "")),
      ACCESS_EMAILS: bindings.text(isOffline ? "" : (process.env["ACCESS_EMAILS"] ?? "")),
      SHARED_INSTRUCTIONS_URL: bindings.text(
        isOffline ? "" : (process.env["SHARED_INSTRUCTIONS_URL"] ?? ""),
      ),
      SERVICE_REPO: bindings.text(isOffline ? "" : (process.env["SERVICE_REPO"] ?? "")),
      ANSWER_CHECK_REPOS: bindings.text(isOffline ? "" : (process.env["ANSWER_CHECK_REPOS"] ?? "")),
      MAP_TILE_LIGHT_URL: bindings.text(isOffline ? "" : (process.env["MAP_TILE_LIGHT_URL"] ?? "")),
      MAP_TILE_DARK_URL: bindings.text(isOffline ? "" : (process.env["MAP_TILE_DARK_URL"] ?? "")),
      MAP_TILE_ATTRIBUTION: bindings.text(
        isOffline ? "" : (process.env["MAP_TILE_ATTRIBUTION"] ?? ""),
      ),
      VISITS_D1_ID: bindings.text(visitsD1Id),
      TIME_ZONE: bindings.text(isOffline ? "UTC" : process.env["CLOUD_AGENTS_TIME_ZONE"] || "UTC"),
      // agent-default (not a user rule): 2026-12-26 — test copies' sandboxes are the smallest that runs the end-to-end tests.
      SANDBOX_INSTANCE: bindings.text(live ? "compact" : "basic"),
      // agent-default (not a user rule): 2026-12-30 — the longest gap between E2E voice requests was 2 s.
      // agent-default (not a user rule): 2026-12-28 — otherwise keep speech warm past pi-speech's 10-minute model unload.
      SPEECH_IDLE_MS: bindings.json(e2e ? 5000 : 15 * 60_000),
      // "off" has sandboxes skip loading a knowledge base.
      KNOWLEDGE_BASE: bindings.text(isOffline ? "" : (process.env["KNOWLEDGE_BASE"] ?? "")),
      MEDIA: bindings.media(),
      ...storage,
    },
    exports: {
      Agent: exports.durableObject({ storage: "sqlite", container: sandbox }),
      Control: exports.durableObject({ storage: "sqlite" }),
      GuestRelay: exports.durableObject({ storage: "sqlite" }),
      Job: exports.durableObject({ storage: "sqlite", container: jobs }),
      Directory: exports.durableObject({ storage: "sqlite" }),
      Runner: exports.durableObject({ storage: "sqlite" }),
      Sessions: exports.durableObject({ storage: "sqlite" }),
      Speech: exports.durableObject({ storage: "sqlite", container: speech }),
    },
  },
});
