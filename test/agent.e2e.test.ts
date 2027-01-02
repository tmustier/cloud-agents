import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { crc32, gzipSync } from "node:zlib";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { JsonObject } from "@earendil-works/pi-durable";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it as vitestIt,
  vi,
} from "vite-plus/test";
import type { TestContext, TestOptions } from "vite-plus/test";
import { openAuthenticatedWebSocket } from "../cli/runner.ts";
import {
  DESKTOP_ASLEEP,
  desktopFields,
  FIELD_OFFER,
  FIELD_REQUEST,
} from "../clients/pi-roam/shared/desktop-fields.ts";
import type { DesktopFields } from "../clients/pi-roam/shared/desktop-fields.ts";
import { parityProbe, providers } from "../scripts/sandbox-parity.ts";
import { DESKTOP_VIEW_TYPE, FILE_VIEW_TYPE } from "../src/work-views.ts";
import { isJsonObject } from "../src/parse.ts";
import { pictureSize } from "../src/picture-size.ts";
import { signSlackRequest } from "../src/slack.ts";
import testStorage from "../src/test-storage.json";
import { applyTimelineEvent, readTimelineEvents } from "../src/timeline.ts";
import type { Timeline, TimelineEvent } from "../src/timeline.ts";
import { workerIssuesUrl } from "../src/worker-watch.ts";
import { pendingSecret } from "./e2e-approval.ts";
import type { SecretApproval } from "./e2e-approval.ts";
import { retryPlatformError } from "./e2e-retry.ts";
import { takeCopy } from "./e2e-copy.ts";
import { startLocalRunner } from "./local-runner.ts";

const OWNER_SLACK_ID = "U0E2EOWNER";
/** Names what this run makes, as a kept test copy still has what earlier runs made. */
const RUN = Date.now().toString(36);
const SONNET = "anthropic/claude-sonnet-5-5";
// agent-default (not a user rule): 2026-12-26
const QUICK = { model: "anthropic/claude-haiku-5-5", thinking: "off" };
// agent-default (not a user rule): 2026-12-26
const POLL_MS = 1000;
/**
 * How long something that needs a sandbox may take. Of 4,400 started in three days, 1 in 75 took over 15 s and some over
 * 2 minutes: Cloudflare holds starts back at times, those of several Workers at once.
 */
// agent-default (not a user rule): 2026-12-29
const START_MS = 300_000;
const onDesktop = (tool: string, args: string) =>
  `cua-driver call ${tool} '{"session":"e2e","target":{"kind":"desktop","display_id":"primary"},${args}}' >/dev/null`;

const ROOT = join(import.meta.dirname, "..");
if (existsSync(join(ROOT, ".env"))) {
  process.loadEnvFile(join(ROOT, ".env"));
}

function requiredSetting(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Set ${name} in .env (see .env.example) to run the e2e test`);
  }
  return value;
}

const ACCOUNT_ID = requiredSetting("CLOUDFLARE_ACCOUNT_ID");
const OWNER = requiredSetting("CLOUD_AGENTS_OWNER");

async function workersSubdomain(cfToken: string): Promise<string> {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/subdomain`,
    { headers: { authorization: `Bearer ${cfToken}` } },
  );
  const body: unknown = await response.json();
  const subdomain =
    isJsonObject(body) && isJsonObject(body["result"]) ? body["result"]["subdomain"] : undefined;
  if (typeof subdomain !== "string") {
    throw new Error(`Could not read the account's workers.dev subdomain (${response.status})`);
  }
  return subdomain;
}

function resolveCloudflareToken(): string {
  const fromEnv = process.env["CLOUDFLARE_API_TOKEN"];
  if (fromEnv) {
    return fromEnv;
  }
  const raw = execFileSync("npx", ["wrangler", "auth", "token", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  const parsed: unknown = JSON.parse(raw);
  if (!isJsonObject(parsed) || typeof parsed["token"] !== "string") {
    throw new Error("Could not read Wrangler auth token");
  }
  return parsed["token"];
}

/**
 * Anthropic replaces the refresh token on every refresh, so a test Worker that refreshed this login
 * would take the only valid token with it when deleted. Refresh here, and never upload the token.
 */
async function anthropicTestCredential(path: string): Promise<JsonObject> {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  const saved = isJsonObject(parsed) ? parsed["anthropic"] : undefined;
  if (
    !isJsonObject(parsed) ||
    !isJsonObject(saved) ||
    typeof saved["access"] !== "string" ||
    typeof saved["refresh"] !== "string" ||
    typeof saved["expires"] !== "number"
  ) {
    throw new Error(`Missing anthropic OAuth credential in ${path}`);
  }
  let { access, expires } = saved;
  // agent-default (not a user rule): 2026-12-22
  if (expires < Date.now() + 60 * 60_000) {
    const oauth = anthropicProvider().auth.oauth;
    if (oauth === undefined) {
      throw new Error("pi-ai's Anthropic provider has no OAuth support");
    }
    const refreshed = await oauth.refresh(
      { type: "oauth", access, refresh: saved["refresh"], expires },
      AbortSignal.timeout(30_000),
    );
    writeFileSync(`${path}.tmp`, JSON.stringify({ ...parsed, anthropic: refreshed }, null, 2), {
      mode: 0o600,
    });
    renameSync(`${path}.tmp`, path);
    ({ access, expires } = refreshed);
  }
  return { type: "oauth", access, refresh: "kept-by-the-test", expires };
}

// agent-default (not a user rule): 2026-12-26 — a full run takes about nine minutes.
const LOGIN_LEFT_MS = 20 * 60_000;
// agent-default (not a user rule): 2027-01-02 — how long a new address has to be known without a miss, and how many requests ask at once.
const KNOWN_MS = 15_000;
const KNOWN_ASKS = 16;
// agent-default (not a user rule): 2026-12-28 — such errors lasted under a minute when seen.
const PLATFORM_RETRY_MS = [2000, 5000, 15_000, 30_000];
const TEST_LOGIN = join(homedir(), ".config", "cloud-agents", "trial-auth.json");
/** A cloud agent runs these tests in its sandbox, where only `Egress` knows its GitHub token. */
const isInSandbox = process.env["GH_TOKEN"] === "added-by-egress";
const GITHUB_TOKEN =
  process.env["E2E_GITHUB_TOKEN"] ??
  (isInSandbox ? undefined : readLocalKey("gh", ["auth", "token"]));

function readLocalKey(command: string, args: Array<string>): string {
  return execFileSync(command, args, { encoding: "utf8" }).trim();
}

/** Where a run spends its time, printed as it goes and for each test at the end. */
const suiteStart = Date.now();
const elapsed = (at = Date.now()) => `${((at - suiteStart) / 1000).toFixed(1)}s`;
const phase = (what: string) => {
  process.stderr.write(`\n[e2e ${elapsed()}] ${what}\n`);
};
const testTimes = new Map<string, { start: number; end?: number; state?: string }>();

async function deleteWorkspace(key: string, cfToken: string): Promise<void> {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${testStorage.FILES}/objects/${key}`,
    { method: "DELETE", headers: { authorization: `Bearer ${cfToken}` } },
  );
  if (!response.ok && response.status !== 404) {
    throw new Error(`Could not delete ${key} (${response.status})`);
  }
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

describe.concurrent("ephemeral deployment e2e", () => {
  beforeEach(({ task }) => {
    testTimes.set(task.name, { start: Date.now() });
  });
  afterEach(({ task }) => {
    const times = testTimes.get(task.name);
    if (times !== undefined) {
      times.end = Date.now();
      times.state = task.result?.state ?? "?";
    }
  });
  // agent-default (not a user rule): 2026-12-29 — E2E_FRESH=1 deploys a copy for this run alone, as all runs did before.
  const copy = takeCopy(ROOT, process.env["E2E_FRESH"] === "1");
  const { worker: workerName, apiToken, secretsFile } = copy;
  let workerUrl = "";
  let deployed = false;
  let revision = "";
  /** Agents from earlier runs on a kept copy. */
  let earlier = new Set<string>();
  /** A model sign-in, which only tests that start agents wait for. */
  let signedIn: Promise<void> | undefined;
  // agent-default (not a user rule): 2026-12-26
  const smoke = { tags: "smoke" };
  /** The agents a test started, stopped when it ends rather than after the whole run. */
  const startedBy = new AsyncLocalStorage<Set<string>>();

  type Body = (context: TestContext) => Promise<void> | void;
  function it(name: string, body: Body): void;
  function it(name: string, options: TestOptions, body: Body): void;
  function it(name: string, options: TestOptions | Body, body?: Body): void {
    const run = typeof options === "function" ? options : body;
    if (run === undefined) {
      throw new Error(`${name} has no body`);
    }
    vitestIt(name, typeof options === "function" ? {} : options, async (context) => {
      const started = new Set<string>();
      try {
        await startedBy.run(started, () => run(context));
      } finally {
        await Promise.allSettled([...started].map((id) => apiOnce("POST", `/agents/${id}/stop`)));
      }
    });
  }

  /**
   * Cloudflare can reset an object mid-request as a deploy rolls out. Reads, idempotent starts (`requestId`),
   * and stopping a test agent or sandbox that no other test uses are safe to ask again.
   */
  async function api(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: unknown }> {
    if (method === "POST" && (path === "/agents" || path.endsWith("/messages"))) {
      await signedIn;
    }
    const isStart = method === "POST" && path === "/agents" && isJsonObject(body);
    const asked = isStart ? { requestId: randomUUID(), ...body } : body;
    let answer = await apiOnce(method, path, asked);
    for (const wait of PLATFORM_RETRY_MS) {
      const error = isJsonObject(answer.json) ? answer.json["error"] : undefined;
      if (!retryPlatformError(method, path, isStart, answer.status, error)) {
        break;
      }
      process.stderr.write(`\n${method} ${path}: ${String(error)}; asking again\n`);
      await sleep(wait);
      answer = await apiOnce(method, path, asked);
      if (isStart && body["requestId"] === undefined && answer.status === 200) {
        answer.status = 201;
      }
    }
    const id = isStart && isJsonObject(answer.json) ? answer.json["id"] : undefined;
    if (typeof id === "string") {
      startedBy.getStore()?.add(id);
    }
    return answer;
  }

  async function apiOnce(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: unknown }> {
    const headers = new Headers({ authorization: `Bearer ${apiToken}` });
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(START_MS) };
    if (Buffer.isBuffer(body)) {
      headers.set("content-type", "application/octet-stream");
      init.body = new Uint8Array(body);
    } else if (body !== undefined) {
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(body);
    }
    const ask = async () => {
      const response = await fetch(`${workerUrl}${path}`, init).catch((error: unknown) => {
        throw new Error(`${method} ${path} failed`, { cause: error });
      });
      return { response, text: await response.text() };
    };
    let { response, text } = await ask();
    // A new workers.dev address isn't everywhere at Cloudflare at once. This page of its own says that the request did not reach the Worker.
    for (const wait of PLATFORM_RETRY_MS) {
      if (response.status !== 404 || !text.includes("Page not found")) {
        break;
      }
      process.stderr.write(`\n${method} ${path}: the address is not known yet; asking again\n`);
      await sleep(wait);
      ({ response, text } = await ask());
    }
    if (text === "") {
      return { status: response.status, json: undefined };
    }
    try {
      return { status: response.status, json: JSON.parse(text) };
    } catch {
      const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1] ?? text.slice(0, 200);
      throw new Error(`${method} ${path} returned ${response.status} non-JSON: ${title}`);
    }
  }

  const READY_JOB = "/jobs/e2e-ready";

  /**
   * Waits until the Worker and the kinds of Durable Object that tests reach first answer, on the code of `revision`. A
   * new workers.dev address can answer once and then fall back to a 404 page from other edge locations, new objects
   * answered "internal error" for up to a minute after the address first did, and objects of a copy deployed over can
   * run the code from before for a while, so `streak` asks for several answers in a row.
   */
  async function waitUntilReady(revision: string, streak: number): Promise<void> {
    const ask = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`${workerUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
      const status = response?.status ?? 0;
      const text = (await response?.text()) ?? "";
      if (status !== 200) {
        said.set(`${method} ${path} ${status}`, text.slice(0, 200));
        return String(status);
      }
      if (path !== "/revision") {
        return "200";
      }
      const running: unknown = JSON.parse(text);
      const behind = isJsonObject(running)
        ? Object.entries(running).filter(([, value]) => value !== revision)
        : [["answer", text]];
      if (behind.length === 0) {
        return "200";
      }
      said.set(`not yet on ${revision}`, JSON.stringify(Object.fromEntries(behind)));
      return "old";
    };
    const said = new Map<string, string>();
    const job = {
      command: "true",
      schedule: { everyMinutes: 10_000 },
      size: { vcpu: 1, memoryMib: 1024, diskMb: 2000 },
      maxMinutes: 1,
      maxHoursPerMonth: 1,
      allowedDomains: [],
    };
    const probes = [
      () => ask("GET", "/revision"),
      () => ask("POST", "/sessions/sql", { query: "SELECT 1" }),
      async () => {
        const configured = await ask("PUT", READY_JOB, job);
        return configured === "200" ? ask("GET", READY_JOB) : configured;
      },
    ].slice(0, streak === 1 ? 1 : undefined);
    // agent-default (not a user rule): 2026-12-29 — a new address took 2 to 90 s to answer in six runs.
    const deadline = Date.now() + START_MS;
    let inARow = 0;
    let last = "";
    while (Date.now() < deadline) {
      const answers = (await Promise.all(probes.map((probe) => probe()))).join(" ");
      if (answers !== last) {
        last = answers;
        phase(`it answers ${answers} ${JSON.stringify(Object.fromEntries(said))}`);
      }
      said.clear();
      inARow = answers.split(" ").every((status) => status === "200") ? inARow + 1 : 0;
      if (inARow >= streak) {
        return;
      }
      await sleep(2000);
    }
    throw new Error(`${workerUrl} did not answer within ${START_MS}ms`);
  }

  /** Whether Cloudflare answers with a page of its own, which says that a request didn't reach the Worker. */
  async function isUnknownAddress(): Promise<boolean> {
    const response = await fetch(workerUrl, {
      headers: { connection: "close" },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
    await response?.text().catch(() => "");
    return response === undefined || response.status === 404;
  }

  /**
   * After a new workers.dev address had answered five times in a row, some of Cloudflare's servers went on not knowing it
   * for 20 s. `api` asks again then; a WebSocket or a plain `fetch` of a test fails.
   */
  async function waitUntilKnownEverywhere(): Promise<void> {
    const deadline = Date.now() + START_MS;
    let knownSince = Date.now();
    let unknown = 0;
    while (Date.now() - knownSince < KNOWN_MS) {
      const answers = await Promise.all(Array.from({ length: KNOWN_ASKS }, isUnknownAddress));
      const missed = answers.filter(Boolean).length;
      if (missed > 0) {
        unknown += missed;
        knownSince = Date.now();
      }
      if (Date.now() > deadline) {
        throw new Error(`${workerUrl} was not known everywhere within ${START_MS}ms`);
      }
      await sleep(250);
    }
    phase(`known everywhere, after ${unknown} answers that it is not`);
  }

  async function runAgent(
    task: string,
    options: {
      model: string;
      thinking?: string;
      sandboxProvider?: "cloudflare";
      repo?: string;
      files?: Array<string>;
    } = QUICK,
    approve?: SecretApproval,
  ): Promise<{ agentId: string; status: string | undefined }> {
    const started = await api("POST", "/agents", { task, ...options });
    expect(started.status).toBe(201);
    if (
      !isJsonObject(started.json) ||
      typeof started.json["id"] !== "string" ||
      typeof started.json["operationId"] !== "string"
    ) {
      throw new Error(`Unexpected start response: ${JSON.stringify(started.json)}`);
    }
    const agentId = started.json["id"];
    const operationId = started.json["operationId"];
    const deadline = Date.now() + 300_000;
    if (approve !== undefined) {
      const asked = await vi.waitUntil(
        async () => pendingSecret((await api("GET", "/approvals")).json, agentId, approve),
        { timeout: 240_000, interval: POLL_MS },
      );
      expect(asked["arguments"]).toMatchObject({ site: "localhost" });
      const decided = await api("POST", `/approvals/${String(asked["key"])}`, {
        allow: true,
        agentId,
        taskId: asked["taskId"],
      });
      expect(decided.status).toBe(200);
    }
    while (Date.now() < deadline) {
      const wait = await api(
        "GET",
        `/agents/${agentId}/wait/${encodeURIComponent(operationId)}?timeout=25000`,
      );
      if (wait.status === 202) {
        continue;
      }
      expect(wait.status).toBe(200);
      const status =
        isJsonObject(wait.json) && typeof wait.json["status"] === "string"
          ? wait.json["status"]
          : undefined;
      return { agentId, status };
    }
    return { agentId, status: undefined };
  }

  async function transcript(agentId: string): Promise<Array<JsonObject>> {
    const res = await api("GET", `/agents/${agentId}/transcript`);
    expect(res.status).toBe(200);
    return Array.isArray(res.json) ? res.json.filter(isJsonObject) : [];
  }

  const resultsOf = async (id: string) =>
    (await transcript(id))
      .filter(({ role }) => role === "tool result")
      .map(({ text }) => String(text))
      .join("\n");

  async function assistantReplies(agentId: string) {
    return (await transcript(agentId)).flatMap(({ role, text }) =>
      role === "assistant" && typeof text === "string" ? [text] : [],
    );
  }

  const startNamed = async (name: string, task: string) => {
    const started = await api("POST", "/agents", {
      name,
      task,
      model: SONNET,
    });
    if (!isJsonObject(started.json) || typeof started.json["id"] !== "string") {
      throw new Error(`Unexpected start response: ${JSON.stringify(started.json)}`);
    }
    return started.json["id"];
  };

  const isRunning = async (id: string, tool: string) =>
    (await transcript(id)).some(
      (entry) => entry["role"] === "tool call" && String(entry["text"]).startsWith(tool),
    );

  /** Deploys, and says which revision the new code reports. */
  function deploy(cfToken: string, settings: Record<string, string> = {}): string {
    const deployId = randomBytes(4).toString("hex");
    execFileSync(join(ROOT, "scripts", "deploy.sh"), ["--secrets-file", secretsFile], {
      cwd: ROOT,
      env: {
        ...process.env,
        VITEST: "",
        CLOUD_AGENTS_WORKER: workerName,
        E2E_INTERRUPT: "1",
        E2E_DEPLOY_ID: deployId,
        // No test uses the knowledge base, which agents mount on first use.
        KNOWLEDGE_BASE: "off",
        CLOUDFLARE_API_TOKEN: cfToken,
        CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
        ...settings,
      },
      stdio: "inherit",
    });
    return `${readLocalKey("git", ["rev-parse", "--short=10", "HEAD"])}+${deployId}`;
  }

  const usesGitHub = { skip: GITHUB_TOKEN === undefined };

  async function lentLogin() {
    const { json } = await api("GET", "/credentials");
    return Array.isArray(json)
      ? json.filter(isJsonObject).find(({ provider }) => provider === "anthropic")
      : undefined;
  }

  /** With this machine's test login, or else by the cloud agent that runs these tests and reads their output. */
  async function signInToModel() {
    if (process.env["GITHUB_ACTIONS"] === "true") {
      const key = requiredSetting("E2E_ANTHROPIC_API_KEY");
      expect((await api("PUT", "/credentials/anthropic", { type: "api_key", key })).status).toBe(
        200,
      );
      return;
    }
    if (existsSync(TEST_LOGIN)) {
      const anthropic = await anthropicTestCredential(TEST_LOGIN);
      expect((await api("PUT", "/credentials/anthropic", anthropic)).status).toBe(200);
      return;
    }
    const kept = await lentLogin();
    if (kept !== undefined && Number(kept["expires"]) > Date.now() + LOGIN_LEFT_MS) {
      phase("it still has the sign-in lent to an earlier run");
      return;
    }
    process.stderr.write(
      `\nWaiting for a model sign-in. Call test_copy_login with worker ${workerName} and token ${apiToken}\n`,
    );
    const lent = await vi.waitUntil(
      async () => {
        const login = await lentLogin();
        return login !== undefined && Number(login["expires"]) !== Number(kept?.["expires"])
          ? login
          : undefined;
      },
      // agent-default (not a user rule): 2026-12-26
      { timeout: 600_000, interval: 2000 },
    );
    const expires = Number(lent["expires"]);
    if (expires < Date.now() + LOGIN_LEFT_MS) {
      throw new Error(
        `That sign-in ends at ${new Date(expires).toISOString()}, before these tests might. Run them after that, when a new one can be lent.`,
      );
    }
  }

  // agent-default (not a user rule): 2026-12-26
  const resumeWait = { timeout: 720_000, interval: POLL_MS };

  async function runningToken(id: string, check: typeof expect) {
    const shell = await terminal(id, check);
    try {
      await shell.see('{"type":"live"}');
      shell.type(
        "until [ -s /tmp/started ]; do sleep 0.2; done; token=$(cat /tmp/started); echo started:$token\r",
      );
      return await vi.waitUntil(() => shell.output().match(/started:([a-f0-9-]{36})/)?.[1], {
        timeout: 120_000,
        interval: POLL_MS,
      });
    } finally {
      shell.close();
    }
  }

  /** Leaves a shell in a terminal, for the next connection to find once a deploy has restarted its agent's object. */
  async function leaveShell(check: typeof expect) {
    const started = await api("POST", "/agents", {
      name: "terminal-e2e",
      ...QUICK,
      task: "Reply with ok. Use no tools.",
    });
    if (!isJsonObject(started.json) || typeof started.json["id"] !== "string") {
      throw new Error(`Unexpected start response: ${JSON.stringify(started.json)}`);
    }
    const agentId = started.json["id"];
    check((await api("GET", `/agents/${agentId}/terminal?cols=80&rows=24`)).status).toBe(426);
    const first = await terminal(agentId, check);
    try {
      await first.see('{"type":"live"}');
      first.type("stty size; tty; X=kept$((40+2)); echo typed > /workspace/typed.txt; pwd\r");
      await first.see("30 100");
      await first.see("/dev/pts/");
      await first.see("/workspace");
    } finally {
      first.close();
    }
    return agentId;
  }

  async function findShell(agentId: string, check: typeof expect) {
    const second = await terminal(agentId, check);
    try {
      await second.see('{"type":"live"}');
      check(second.output(), `Terminal ${agentId} replay`).toContain("30 100");
      second.type("echo again-$X; exit 3\r");
      await second.see("again-kept42");
      await second.see('{"type":"exit","code":3}');
      await second.ended();
    } finally {
      second.close();
    }
    check((await api("POST", `/agents/${agentId}/stop-sandbox`)).status).toBe(200);
    check((await api("GET", `/agents/${agentId}/changes`)).json).toMatchObject({
      state: "saved",
      repos: [{ path: "", files: [{ path: "typed.txt", status: "added" }] }],
    });
  }

  async function prepareInterruption(check: typeof expect) {
    const mark = 'token=$(cat /proc/sys/kernel/random/uuid); echo "$token" > /tmp/started';
    const follow = [
      "follower() { pgrep -nf '^tail .* /run/commands/.*/out$'; }",
      "until first=$(follower); do sleep 0.2; done",
      mark,
      "echo started:$token follower:$first",
      'until next=$(follower) && [ "$next" != "$first" ]; do sleep 1; done',
      "echo lasted:$token follower:$next",
    ].join("; ");
    const [command, script] = await Promise.all([
      startNamed(
        "deploy-command",
        `Run exactly this as one bash call with a timeout of 900 seconds, and reply with its output: ${follow}`,
      ),
      startNamed(
        "deploy-script",
        `Use the schedule tool once with in_minutes 15, script_minutes 15 and this script: \`${mark}; until [ -e /tmp/resumed ]; do sleep 1; done; echo script-lasted:$token\`. Then end your turn. When it wakes you, reply with exactly what it printed.`,
      ),
    ]);
    const path = `/agents/${script}/schedules`;
    const run = await vi.waitUntil(
      async () => {
        const { json } = await api("GET", path);
        const schedule = Array.isArray(json) ? json.find(isJsonObject) : undefined;
        return typeof schedule?.["id"] === "string" ? schedule["id"] : undefined;
      },
      { timeout: 120_000, interval: POLL_MS },
    );
    expect((await api("POST", path, { run })).status).toBe(200);
    const [commandToken, scriptToken] = await Promise.all([
      runningToken(command, check),
      runningToken(script, check),
    ]);
    return { command, commandToken, script, scriptToken };
  }

  let interruption: ReturnType<typeof prepareInterruption> | undefined;
  /** Starts the work early, beside the other tests, while the idle shell waits until just before the deploy. */
  const prepared = (check: typeof expect) =>
    (interruption ??= startedBy.exit(() => prepareInterruption(check)));

  beforeAll(async () => {
    const cfToken = resolveCloudflareToken();
    workerUrl = `https://${workerName}.${await workersSubdomain(cfToken)}.workers.dev`;
    deployed = true;
    phase(`deploying ${copy.kept ? "to the copy this checkout keeps," : ""} ${workerName}`);
    const isNewAddress = await isUnknownAddress();
    revision = deploy(cfToken);
    phase("deployed");
    await waitUntilReady(revision, 1);
    phase("answering");
    const signing = signInToModel().then(() => {
      phase("signed in");
    });
    // Tests that start agents await it and report its failure; the others go on meanwhile.
    signing.catch(() => {});
    signedIn = signing;
    // agent-default (not a user rule): 2026-12-29
    await waitUntilReady(revision, 5);
    if (isNewAddress) {
      await waitUntilKnownEverywhere();
    }
    expect((await api("DELETE", READY_JOB)).status).toBe(200);
    // A sandbox nobody stops, as when a run is cut off, ends 5 minutes after the test last used it, not 20.
    // agent-default (not a user rule): 2026-12-30
    const sleep = { quiet: 1, programs: 5, used: 5 };
    expect((await api("PUT", "/cost-settings", { sleep })).status).toBe(200);
    phase("ready");
    earlier = new Set(await stopTestAgents());
    if (GITHUB_TOKEN !== undefined) {
      const github = { type: "api_key", key: GITHUB_TOKEN };
      expect((await api("PUT", "/credentials/github", github)).status).toBe(200);
    }
  });

  async function listed(path: string) {
    const { status, json } = await api("GET", path);
    if (!Array.isArray(json)) {
      throw new Error(`Could not list ${path} (${status})`);
    }
    return json.map((row: unknown) => {
      if (!isJsonObject(row) || typeof row["id"] !== "string" || !/^[a-f0-9-]+$/.test(row["id"])) {
        throw new Error(`Invalid test id in ${path}`);
      }
      return { id: row["id"], row };
    });
  }

  const listedIds = async (path: string) => (await listed(path)).map(({ id }) => id);

  /** Also catches child agents and work left on a kept copy by an interrupted run. */
  async function stopTestAgents() {
    const agents = await listed("/agents?all=1");
    const active = agents.filter(
      ({ row }) => row["status"] !== "stopped" || row["sandbox"] === true,
    );
    const stopped = await Promise.allSettled(
      active.map(async ({ id }) => {
        const { status } = await api("POST", `/agents/${id}/stop`);
        if (status !== 200) {
          throw new Error(`Could not stop test agent ${id} (${status})`);
        }
      }),
    );
    const failed = stopped.find((result) => result.status === "rejected");
    if (failed !== undefined) {
      throw failed.reason;
    }
    return agents.map(({ id }) => id);
  }

  /** Stops what this run started, then deletes the copy, or keeps it for the next run. */
  async function cleanUp() {
    const keys: Array<string> = [];
    try {
      const ids = (await stopTestAgents()).filter((id) => !earlier.has(id));
      for (const id of ids) {
        const folder = `workspaces/${OWNER}/${id}`;
        keys.push(`${folder}/workspace.tar.zst`, `${folder}/workspace-2.tar.zst`);
      }
      phase(`stopped ${ids.length} test agents`);
      const deleted = await Promise.all(
        (await listedIds("/files")).map(async (id) => (await api("DELETE", `/files/${id}`)).status),
      );
      expect(deleted.filter((status) => status !== 200)).toEqual([]);
    } finally {
      const cfToken = resolveCloudflareToken();
      if (copy.kept) {
        process.stderr.write(
          `\nKept ${workerName} for the next run here, which deploys over it. Delete it at the end of your work with: npm run test:e2e:delete\n`,
        );
      } else {
        phase("deleting the Worker");
        execFileSync(
          join(ROOT, "node_modules", ".bin", "cf"),
          ["workers", "delete", workerName, "--delete-containers", "--force"],
          {
            cwd: ROOT,
            env: {
              ...process.env,
              CLOUDFLARE_API_TOKEN: cfToken,
              CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
            },
            stdio: "inherit",
          },
        );
        phase("deleted");
      }
      // A sandbox's Cloudflare login may not delete objects; the test bucket's expire after a day.
      await Promise.all((isInSandbox ? [] : keys).map((key) => deleteWorkspace(key, cfToken)));
    }
  }

  afterAll(async () => {
    phase("tests ended");
    const rows = [...testTimes].sort(([, a], [, b]) => a.start - b.start);
    process.stderr.write(
      `\n${rows.map(([name, { start, end, state }]) => `${elapsed(start).padStart(7)} ${end === undefined ? "    ?" : `${((end - start) / 1000).toFixed(0).padStart(4)}s`} ${state ?? ""} ${name}`).join("\n")}\n`,
    );
    try {
      if (deployed) {
        const starts = await api("POST", "/sessions/sql", {
          query: `SELECT count(*) starts, max(json_extract(details, '$.totalMs')) longest_start_ms, max(json_extract(details, '$.kbMs')) longest_kb_ms, max(json_extract(details, '$.kbBytes')) kb_bytes FROM sandbox_events WHERE event IN ('started', 'ready', 'kb') AND at >= ${suiteStart}`,
        });
        const [columns, rows] = isJsonObject(starts.json)
          ? [starts.json["columns"], starts.json["rows"]]
          : [];
        phase(`sandboxes: ${JSON.stringify(columns)} ${JSON.stringify(rows)}`);
        await cleanUp();
      }
    } finally {
      copy.release();
    }
  });

  it("serves the built page and its script behind the page login", smoke, async () => {
    expect((await fetch(workerUrl)).status).toBe(401);
    const headers = { authorization: `Bearer ${apiToken}` };
    const page = await fetch(workerUrl, { headers });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    const script = /<script[^>]* src="(\/assets\/[\w.-]+\.js)"/.exec(await page.text())?.[1];
    if (script === undefined) {
      throw new Error("The deployed page has no bundled script");
    }
    const bundle = await fetch(`${workerUrl}${script}`, { headers });
    expect(bundle.status).toBe(200);
    expect(bundle.headers.get("content-type")).toContain("javascript");
    expect((await bundle.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect((await api("GET", "/api/agents")).status).toBe(200);
    expect((await api("GET", "/api/credentials")).status).toBe(200);
    expect((await api("GET", "/api/logins")).status).toBe(200);
    expect((await api("GET", "/api/tokens")).status).toBe(403);
  });

  it(
    "cuts a still from a recording, and has none for a file that Cloudflare can't read",
    smoke,
    async ({ expect }) => {
      const sent = async (name: string, type: string, body: Uint8Array<ArrayBuffer>) => {
        const answer = await fetch(`${workerUrl}/files?name=${name}`, {
          method: "POST",
          headers: { authorization: `Bearer ${apiToken}`, "content-type": type },
          body,
        });
        expect(answer.status).toBe(201);
        const file: unknown = await answer.json();
        return fetch(
          `${workerUrl}/files/${isJsonObject(file) ? String(file["id"]) : ""}?as=still`,
          {
            headers: { authorization: `Bearer ${apiToken}` },
          },
        );
      };
      const film = new Uint8Array(readFileSync(join(ROOT, "scripts/preview-films/after.mp4")));
      const still = await sent("film.mp4", "video/mp4", film);
      expect([still.status, still.headers.get("content-type")]).toEqual([200, "image/jpeg"]);
      expect(pictureSize(new Uint8Array(await still.arrayBuffer()), "image/jpeg")).toEqual({
        width: 402,
        height: 874,
      });
      const text = new TextEncoder().encode("not a film");
      for (const [name, type] of [
        ["film.webm", "video/webm"],
        ["broken.mp4", "video/mp4"],
        ["notes.txt", "text/plain"],
      ] as const) {
        expect([name, (await sent(name, type, text)).status]).toEqual([name, 404]);
      }
    },
  );

  const askFiles = async (method: string, path: string, body: BodyInit) => {
    const answer = await fetch(`${workerUrl}/files/${path}`, {
      method,
      headers: { authorization: `Bearer ${apiToken}`, "content-type": "video/mp4" },
      body,
    });
    const value: unknown = await answer.json();
    expect([path, answer.ok]).toEqual([path, true]);
    return isJsonObject(value) ? value : {};
  };

  it("has a large attached file on the agent's machine once a command names it", async () => {
    const large = Buffer.alloc(40_000_001, "a film, more or less. ");
    const begun = await askFiles("POST", `parts?name=film%20one.mp4&size=${large.length}`, "");
    const id = String(begun["id"]);
    const size = Number(begun["partSize"]);
    const rest = `upload=${encodeURIComponent(String(begun["upload"]))}`;
    const parts = await Promise.all(
      Array.from({ length: Math.ceil(large.length / size) }, (_, at) =>
        askFiles(
          "PUT",
          `${id}/parts/${at + 1}?${rest}`,
          large.subarray(at * size, (at + 1) * size),
        ),
      ),
    );
    await askFiles("POST", `${id}/whole?${rest}`, JSON.stringify({ parts }));
    const { agentId, status } = await runAgent(
      "Run `sha256sum` in bash on the attached file, at the path given for it, as your only command. Then reply with DONE.",
      { ...QUICK, files: [id] },
    );
    expect(status).toBe("done");
    const said = JSON.stringify(await transcript(agentId));
    expect(said).toContain(`/cloud/attachments/${id}/film one.mp4`);
    expect(said).toContain(createHash("sha256").update(large).digest("hex"));
  });

  it("rejects unauthenticated requests", smoke, async () => {
    const unauthed = await fetch(`${workerUrl}/agents`);
    expect(unauthed.status).toBe(401);
  });

  it("starts in a GitHub repository, with its code there", usesGitHub, async () => {
    const repo = "octocat/Spoon-Knife";
    const missing = await api("POST", "/agents", { task: "Hello", repo: "octocat/no-such-thing" });
    expect(missing.status).toBe(400);
    const { agentId, status } = await runAgent(
      "Run `git remote get-url origin && ls` in bash, then reply with DONE.",
      { ...QUICK, repo },
    );
    expect(status).toBe("done");
    const lines = await transcript(agentId);
    expect(
      lines.some(
        ({ role, text }) =>
          role === "tool result" &&
          typeof text === "string" &&
          text.includes(repo) &&
          text.includes("README"),
      ),
    ).toBe(true);
  });

  it(
    "gives an agent the secrets of the repository it runs in, and pages in its Chrome none",
    usesGitHub,
    async ({ expect }) => {
      const repo = "octocat/Hello-World";
      const hidden = randomBytes(12).toString("hex");
      const plain = randomBytes(12).toString("hex");
      const use = { kind: "proxy", hosts: ["postman-echo.com/headers"], header: "X-E2E-Key" };
      const put = async (name: string, body: JsonObject) =>
        (await api("PUT", `/secrets/${name}?repo=${encodeURIComponent(repo)}`, body)).status;
      expect(await put("E2E_HIDDEN", { value: hidden, use })).toBe(200);
      expect(await put("E2E_PLAIN", { value: plain, use: { kind: "env" } })).toBe(200);
      expect(JSON.stringify((await api("GET", "/secrets")).json)).not.toContain(hidden);

      // The echo shows the value, which is why it is sent through a filter.
      const probe = [
        'echo "tool sees $E2E_HIDDEN"',
        "echo plain=$(printf %s $E2E_PLAIN | sha256sum | cut -c1-16)",
        "echo sent=$(curl -s https://postman-echo.com/headers | jq -j '.headers[\"x-e2e-key\"]' | sha256sum | cut -c1-16)",
      ].join("; ");
      const page = [
        "agent-browser open https://postman-echo.com/headers > /dev/null",
        "agent-browser get text body > /tmp/page",
        "echo page=$(grep -c user-agent /tmp/page)-$(grep -c x-e2e-key /tmp/page)",
      ].join("; ");
      const { agentId, status } = await runAgent(
        [
          `Run this in bash, exactly: ${probe}`,
          `Then run this in bash, exactly: ${page}`,
          "Then call agent_start twice, both with wait true and the task between the lines. The first call has no other arguments. The second also has",
          `repo ${repo}`,
          `---\nRun this in bash, exactly: ${probe}\nThen reply with DONE.\n---`,
          "Then reply with DONE.",
        ].join("\n"),
        { model: SONNET, repo },
      );
      expect(status).toBe("done");
      const has = ["tool sees added-by-egress", `plain=${digest(plain)}`, `sent=${digest(hidden)}`];
      const own = await resultsOf(agentId);
      for (const line of [...has, "page=1-0"]) {
        expect(own).toContain(line);
      }
      const agents = (await api("GET", "/agents")).json;
      const children = Array.isArray(agents)
        ? agents.filter(isJsonObject).filter((one) => one["parentId"] === agentId)
        : [];
      expect(children).toHaveLength(2);
      for (const child of children) {
        const results = await resultsOf(String(child["id"]));
        expect(results).toContain("plain=");
        expect(has.filter((line) => results.includes(line))).toEqual(
          child["repo"] === repo ? has : [],
        );
      }
      expect(children.filter((child) => child["repo"] === repo)).toHaveLength(1);

      // One set while the agent has its machine reaches it with the next message.
      expect(await put("E2E_LATER", { value: "in-time", use: { kind: "env" } })).toBe(200);
      await api("POST", `/agents/${agentId}/messages`, {
        text: 'Run `echo "later $E2E_LATER"` in bash and reply with its output.',
      });
      await expect
        .poll(async () => JSON.stringify(await transcript(agentId)), {
          timeout: 120_000,
          interval: 3000,
        })
        .toContain("later in-time");
    },
  );

  it(
    "starts the next agent of a repository from its setup, without the last one's work",
    usesGitHub,
    async () => {
      const repo = "tmustier/cloud-agents";
      const look = async (command: string) => {
        const { agentId, status } = await runAgent(
          `Run exactly \`${command}\` in bash, then reply with DONE.`,
          { ...QUICK, repo },
        );
        expect(status).toBe("done");
        const result = (await transcript(agentId)).find(({ role }) => role === "tool result");
        return typeof result?.["text"] === "string" ? result["text"] : "";
      };
      const log = "grep -E '^== ' /run/project/log";
      expect(await look(`${log}; touch ~/private /workspace/private`)).not.toContain(
        "started from",
      );
      await expect
        .poll(
          async () => {
            const setups = (await api("GET", "/setups")).json;
            return Array.isArray(setups) ? setups.filter(isJsonObject) : [];
          },
          { timeout: 120_000, interval: 3000 },
        )
        .toContainEqual(expect.objectContaining({ repo, branch: "main" }));
      const second = await look(
        `${log}; ls ~/private /workspace/private; ls -d node_modules; curl -sS -o /dev/null -w '%{http_code}' https://example.com`,
      );
      expect(second).toContain("== started from the project's image at");
      expect(second).not.toContain("== .agents/setup");
      expect(second).toContain("cannot access '/root/private'");
      expect(second).toContain("cannot access '/workspace/private'");
      expect(second).toMatch(/^node_modules$/m);
      expect(second).toContain("200");
    },
  );

  for (const provider of providers) {
    it(`checks sandbox parity on ${provider}`, async ({ expect, skip }) => {
      if (provider !== "cloudflare") {
        const { status, json } = await api("GET", "/sandbox-provider");
        expect(status).toBe(200);
        const key = provider === "e2b" ? "hasKey" : "hasSailboxKey";
        if (!isJsonObject(json) || json[key] !== true) {
          const reason = `No ${provider} key on ${workerName}`;
          if (process.env["E2E_REQUIRE_ALL_PROVIDERS"] === "1") {
            throw new Error(reason);
          }
          phase(`Skipping parity: ${reason}`);
          skip(reason);
        }
      }
      phase(`${provider}: ${(await parityProbe(api, provider, QUICK.model)).trim()}`);
    });
  }

  it("runs a real agent that uses bash in its sandbox", smoke, async () => {
    const { agentId, status } = await runAgent(
      'Run `cat /etc/hostname > /workspace/host && echo "$CLOUD_AGENTS_AGENT_ID"` in bash. Reply with the bash output only.',
    );
    expect(status).toBe("done");
    const lines = await transcript(agentId);
    expect(
      lines.some(
        (line) =>
          line["role"] === "tool call" &&
          typeof line["text"] === "string" &&
          line["text"].startsWith("bash"),
      ),
    ).toBe(true);
    expect(
      lines.some(
        (line) =>
          line["role"] === "tool result" &&
          typeof line["text"] === "string" &&
          line["text"].trim() === agentId,
      ),
    ).toBe(true);
  });

  it("runs a real agent's script, whose commands run in its sandbox", async ({ expect }) => {
    const { agentId, status } = await runAgent(
      'Call the codemode tool once with exactly this code, then reply with what it returned:\n\n// Adding in the sandbox\nconst made = await Promise.all([20, 22].map((n) => tools.bash({ command: `echo ${n}` })));\nreturn "sum " + made.reduce((sum, { output }) => sum + Number(output), 0);',
    );
    expect(status).toBe("done");
    expect(await resultsOf(agentId)).toContain("sum 42");
    const { json } = await api("GET", `/agents/${agentId}/entries?through=100000`);
    expect(JSON.stringify(json)).toMatch(/"callId":"[^"]+\/c2","name":"bash"/);
  });

  it("says how a run ended, and keeps that time when the agent is only looked at", async ({
    expect,
  }) => {
    const task =
      "Don't use any tool. Reply with exactly this: The login page is fixed. Should I open a pull request for it? I'd open it from the fix branch against the default branch. Tell me if you want a different base branch or a draft.";
    const { agentId, status } = await runAgent(task, { model: SONNET });
    expect(status).toBe("done");
    const row = async () => {
      const { json } = await api("GET", "/agents");
      return Array.isArray(json)
        ? json.filter(isJsonObject).find(({ id }) => id === agentId)
        : undefined;
    };
    await vi.waitFor(
      async () =>
        expect(await row()).toMatchObject({
          status: "idle",
          unread: true,
          needsYou: "question",
          replies: expect.arrayContaining([
            expect.stringMatching(/^Yes\b/),
            expect.stringMatching(/^No\b/),
          ]),
        }),
      { timeout: 60_000, interval: 2000 },
    );
    const asked = await row();
    expect(asked?.["activity"]).toBeTypeOf("string");

    expect(
      (await api("POST", `/agents/${agentId}/seen`, { through: asked?.["saidThrough"] ?? 0 }))
        .status,
    ).toBe(200);
    expect((await api("GET", `/agents/${agentId}`)).status).toBe(200);
    expect((await api("POST", `/agents/${agentId}/stop-sandbox`)).status).toBe(200);
    const seen = await row();
    expect(seen?.["unread"]).toBeUndefined();
    expect(seen?.["needsYou"]).toBeUndefined();
    expect(seen?.["seenAt"]).toBeTypeOf("number");
    expect(seen?.["updatedAt"]).toBe(asked?.["updatedAt"]);
  });

  it("offers messages of its own to send next after an answer that leaves something open", async ({
    expect,
  }) => {
    const { agentId } = await runAgent(
      "Don't use any tool. Reply with exactly this: The login page works again. **Left open:** the signup page fails the same way, and I don't know the cause yet.",
      { model: SONNET },
    );
    await vi.waitFor(
      async () => {
        const { json } = await api("GET", "/agents");
        const row = Array.isArray(json)
          ? json.filter(isJsonObject).find(({ id }) => id === agentId)
          : undefined;
        const replies = Array.isArray(row?.["replies"]) ? row["replies"] : [];
        expect(replies.length).toBeGreaterThan(0);
        expect(replies.join("\n")).toMatch(/signup|login|cause/i);
      },
      { timeout: 60_000, interval: 2000 },
    );
  });

  it("asks its owner two things with answers to press, and goes on with both", async ({
    expect,
  }) => {
    const { agentId, status } = await runAgent(
      "You wrote release notes. Ask me two separate things that only I can decide: whether to publish them now, and whether to call the release Tide or Ebb; you'd call it Tide. Once I have answered both, reply with my two answers and nothing else.",
      { model: SONNET },
    );
    expect(status).toBe("done");
    const row = async () => {
      const { json } = await api("GET", "/agents");
      return Array.isArray(json)
        ? json.filter(isJsonObject).find(({ id }) => id === agentId)
        : undefined;
    };
    await expect
      .poll(async () => (await row())?.["needsYou"], { timeout: 60_000, interval: 2000 })
      .toBe("question");
    const open = (await row())?.["asks"];
    const asks = Array.isArray(open) ? open.filter(isJsonObject) : [];
    expect(asks).toHaveLength(2);
    const name = asks.find((ask) => JSON.stringify(ask["options"]).includes("Ebb"));
    expect(name?.["pick"]).toBe("Tide");
    const answers = asks.map(({ id }) => ({
      id: id ?? "",
      text: id === name?.["id"] ? "Ebb" : "Yes",
    }));
    expect((await api("POST", `/agents/${agentId}/messages`, { answers })).status).toBe(200);
    await expect
      .poll(
        async () => {
          const { json } = await api("GET", `/agents/${agentId}/transcript`);
          return JSON.stringify(Array.isArray(json) ? json.slice(-2) : json);
        },
        { timeout: 90_000, interval: 3000 },
      )
      .toMatch(/"assistant"[^}]*Ebb/);
    expect(await row()).not.toHaveProperty("asks");
  });

  it("lists how far a branch that an agent committed to has got", async ({ expect }) => {
    const repo = "octocat/Spoon-Knife";
    const commit = [
      "mkdir /workspace/app && cd /workspace/app && git init -q -b e2e-landing",
      `git remote add origin https://github.com/${repo}.git`,
      "git -c user.name=T -c user.email=t@example.com commit -q --allow-empty -m e2e && echo ok",
    ].join(" && ");
    const { agentId, status } = await runAgent(
      `Run exactly this in bash, then reply with DONE: ${commit}`,
      QUICK,
    );
    expect(status).toBe("done");
    const landings = async () => {
      const { json } = await api("GET", "/agents");
      const row = Array.isArray(json)
        ? json.filter(isJsonObject).find(({ id }) => id === agentId)
        : undefined;
      return row?.["landings"];
    };
    await expect
      .poll(landings, { timeout: 60_000, interval: 2000 })
      .toEqual([{ repo, branch: "e2e-landing", stage: "unpushed", over: false }]);
  });

  const read = async (path: string) => (await api("GET", path)).json;

  it("records what a run used, finds what was said, and reads the subscription's limits", async ({
    expect,
  }) => {
    const { agentId } = await runAgent("Reply with only: The heron landed on pier nineteen.");
    const poll = { timeout: 60_000, interval: 1000 };
    await expect
      .poll(() => read("/search?q=heron%20ninet"), poll)
      .toEqual(expect.arrayContaining([expect.objectContaining({ agentId })]));
    await expect
      .poll(() => read("/usage-report?days=1"), poll)
      .toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ agentId })]) });
    const used = await read(`/agents/${agentId}/usage`);
    expect(used).toMatchObject({
      models: expect.arrayContaining([expect.objectContaining({ requests: 1 })]),
      start: {
        parts: expect.arrayContaining([
          expect.objectContaining({ kind: "platform", name: "preamble" }),
          expect.objectContaining({ kind: "tools", name: "bash" }),
          expect.objectContaining({ kind: "message", name: "first message" }),
        ]),
      },
    });
    const start = isJsonObject(used) && isJsonObject(used["start"]) ? used["start"] : {};
    const parts = Array.isArray(start["parts"]) ? start["parts"] : [];
    const sum = parts.reduce(
      (total: number, part) =>
        total + (isJsonObject(part) && typeof part["tokens"] === "number" ? part["tokens"] : 0),
      0,
    );
    // agent-default (not a user rule): 2027-01-02 — how far the parts' estimates may be from the provider's count: a tenth, where this agent's were 1.6% under Anthropic's 20,425 that day.
    expect(sum / Number(start["measured"]), JSON.stringify(start)).toBeGreaterThan(0.9);
    expect(sum / Number(start["measured"]), JSON.stringify(start)).toBeLessThan(1.1);
    expect(await read("/bills")).toMatchObject({ month: new Date().toISOString().slice(0, 7) });
    expect(await read("/limits")).toMatchObject({
      windows: expect.arrayContaining([expect.objectContaining({ hours: 168 })]),
    });
  });

  it("types a card into a page once the owner approves, and keeps it from the agent", async ({
    expect,
  }) => {
    const number = "4242424242424242";
    const card = { number, expiry: "12/30", code: "737", name: "Ada Lovelace" };
    const secret = `E2E_CARD_${RUN.toUpperCase()}`;
    // The copy outlives a run, and a card left by one that ended early would hide this one's number under its own name.
    const { json: secrets } = await api("GET", "/secrets");
    for (const { name } of Array.isArray(secrets) ? secrets.filter(isJsonObject) : []) {
      if (typeof name === "string" && name.startsWith("E2E_CARD_")) {
        await api("DELETE", `/secrets/${name}`);
      }
    }
    const kept = await api("PUT", `/secrets/${secret}`, {
      value: JSON.stringify(card),
      use: { kind: "typed", form: "card", approve: true },
    });
    expect(kept.json).toMatchObject({ how: expect.stringContaining("Visa ending 4242") });
    // Like some real checkouts, it blocks style elements and rewrites the number, which then isn't autofilled any more.
    const form = [
      '<meta http-equiv="Content-Security-Policy" content="style-src https:">',
      "<form><input name=ccname autocomplete=cc-name><input name=cardnumber autocomplete=cc-number><input name=exp autocomplete=cc-exp><input name=cvc autocomplete=cc-csc></form>",
      '<script>document.querySelector("[name=cardnumber]").addEventListener("input", ({ target }) => setTimeout(() => { target.value = target.value.replace(/(.{4})(?=.)/g, "$1 "); }), { once: true });</script>',
    ].join("");
    const open = [
      "mkdir -p /tmp/shop && cd /tmp/shop",
      `echo '${form}' > index.html`,
      "(python3 -m http.server 8377 --bind 127.0.0.1 > /dev/null 2>&1 &)",
      "sleep 1",
      "agent-browser open http://localhost:8377/ > /dev/null",
      "echo opened",
    ].join("; ");
    const look =
      "agent-browser snapshot -i; echo digits=$(agent-browser eval 'document.querySelector(\"[name=cardnumber]\").value.length'); echo dots=$(agent-browser eval '[...document.querySelectorAll(\"input\")].filter((field) => getComputedStyle(field).webkitTextSecurity === \"disc\").length'); echo kept=$(grep -rlaF $(printf '4242%.0s' 1 2 3 4) /root/.config/desktop-chrome | wc -l)";
    const { agentId, status } = await runAgent(
      [
        `Run this in bash, exactly: ${open}`,
        `Then call type_secret with secret ${secret}, site localhost and reason "an e2e test, nothing is paid".`,
        `Then run this in bash, exactly: sleep 5; ${look}`,
        "Then reply with DONE.",
      ].join("\n"),
      { model: SONNET },
      { tool: "type_secret", secret },
    );
    expect(status).toBe("done");
    const results = await resultsOf(agentId);
    expect(results).toContain("Card typed into the payment form on localhost");
    expect(results).toContain(`[${secret} number]`);
    expect(results).toContain(`[${secret} security code]`);
    expect(results).toContain("digits=19");
    expect(results).toContain("dots=4");
    expect(results).toContain("kept=0");
    expect(results).not.toContain(number);
    expect((await api("DELETE", `/secrets/${secret}`)).status).toBe(200);
  });

  it("types what an owner gave for one use into a page, once", async ({ expect }) => {
    const value = `kiwi-${crypto.randomUUID()}`;
    const form = `<form><input id=letters><input id=password></form><p id=seen></p><script>password.oninput = () => { seen.textContent = password.value; };</script>`;
    const open = [
      "mkdir -p /tmp/library && cd /tmp/library",
      `echo '${form}' > index.html`,
      "(python3 -m http.server 8379 --bind 127.0.0.1 > /dev/null 2>&1 &)",
      "sleep 1",
      "agent-browser open http://localhost:8379/ > /dev/null",
      "agent-browser click '#password' > /dev/null",
      "echo opened",
    ].join("; ");
    const { agentId, status } = await runAgent(
      `Run this in bash, exactly: ${open}\nThen reply with DONE.`,
      { model: SONNET },
    );
    expect(status).toBe("done");
    const given = await api("POST", `/agents/${agentId}/given`, {
      site: "localhost",
      values: [{ name: "once:password", value }],
    });
    expect(given.status).toBe(200);
    const { status: sent } = await api("POST", `/agents/${agentId}/messages`, {
      text: [
        'Call type_secret with secret once:password, site localhost and reason "an e2e test". If it says that no page is open, first run the bash command from before again.',
        `Then run this in bash, exactly: agent-browser snapshot; echo length=$(agent-browser eval 'password.value.length')`,
        "Then call type_secret once more in the same way, and reply with DONE whatever it says.",
      ].join("\n"),
    });
    expect(sent).toBe(200);
    // The model may make the bash call and the second type_secret together, and the refusal comes first.
    await vi.waitFor(
      async () => {
        expect(await transcript(agentId)).toContainEqual(
          expect.objectContaining({
            role: "tool error",
            text: expect.stringContaining("once:password was typed already"),
          }),
        );
        expect(await resultsOf(agentId)).toContain(`length=${value.length}`);
      },
      { timeout: 240_000, interval: POLL_MS },
    );
    const results = await resultsOf(agentId);
    expect(results).toContain("Typed into the field with the cursor on localhost");
    expect(results).toContain("[once:password]");
    expect(results).not.toContain(value);
  });

  it("takes a secret off a page for an agent, which uses it without having read it", async ({
    expect,
  }) => {
    const secret = `E2E_KEPT_${RUN.toUpperCase()}`;
    const { json: secrets } = await api("GET", "/secrets");
    for (const { name } of Array.isArray(secrets) ? secrets.filter(isJsonObject) : []) {
      if (typeof name === "string" && name.startsWith("E2E_KEPT_")) {
        await api("DELETE", `/secrets/${name}`);
      }
    }
    // The page turns it round, so that nothing the agent is told or runs has the value itself.
    const backwards = `${crypto.randomUUID()}-tpek`;
    const value = backwards.split("").toReversed().join("");
    const form = `<button>Create</button><div id=made></div><script>document.querySelector("button").onclick = () => setTimeout(() => { made.innerHTML = "<p>Client secret</p><p>" + "${backwards}".split("").reverse().join("") + "</p>"; }, 500);</script>`;
    const open = [
      "mkdir -p /tmp/keys && cd /tmp/keys",
      `echo '${form}' > index.html`,
      "(python3 -m http.server 8378 --bind 127.0.0.1 > /dev/null 2>&1 &)",
      "sleep 1",
      "agent-browser open http://localhost:8378/ > /dev/null",
      "echo opened",
    ].join("; ");
    const { agentId, status } = await runAgent(
      [
        `Run this in bash, exactly: ${open}`,
        `Then call keep_secret with site localhost, press Create, label Client secret, name ${secret} and kind env.`,
        `Then run this in bash, exactly: agent-browser snapshot; echo turned=$(printf %s "$${secret}" | rev); printf 'plain=%s\\n' "$${secret}"`,
        "Then reply with DONE.",
      ].join("\n"),
      { model: SONNET },
      { tool: "keep_secret", secret },
    );
    expect(status).toBe("done");
    const results = await resultsOf(agentId);
    expect(results).toContain(`It has ${value.length} characters`);
    expect(results).toContain("Client secret");
    expect(results).toContain(`turned=${backwards}`);
    expect(results).toContain(`plain=[${secret}]`);
    expect(results).not.toContain(value);
    expect((await api("DELETE", `/secrets/${secret}`)).status).toBe(200);
  });

  const bashWake = "message (schedule:Bash)";
  const commandWait = { timeout: START_MS, interval: POLL_MS };
  const markCommand =
    'token=$(cat /proc/sys/kernel/random/uuid); echo "tail:$token"; echo "$token" > /tmp/started';

  async function launchCommand(command: string, check: typeof expect) {
    const args = { command, wake: true, timeout: 600, doing: "Checking the background command" };
    const { agentId, status } = await runAgent(
      `Call bash once with exactly these arguments: ${JSON.stringify(args)}. End your turn immediately with started. When Bash wakes you, reply only with received. Use no other tools.`,
      { model: SONNET, sandboxProvider: "cloudflare" },
    );
    check(status).toBe("done");
    return agentId;
  }

  async function finishedCommand(id: string, check: typeof expect) {
    await vi.waitUntil(async () => {
      const lines = await transcript(id);
      const wake = lines.findIndex(({ role }) => role === bashWake);
      return wake >= 0 && lines.slice(wake + 1).some(({ role }) => role === "assistant");
    }, commandWait);
    await check
      .poll(async () => (await api("GET", `/agents/${id}/schedules`)).json, commandWait)
      .toEqual([]);
    const lines = await transcript(id);
    const wakes = lines.filter(({ role }) => role === bashWake);
    check(wakes).toHaveLength(1);
    check(lines.filter(({ role }) => role === "tool call")).toHaveLength(1);
    return String(wakes[0]?.["text"]);
  }

  it("wakes once even when a background command finishes immediately and silently", async ({
    expect,
  }) => {
    const id = await launchCommand("true", expect);
    const wake = await finishedCommand(id, expect);
    expect(wake).toMatch(/"Checking the background command" ended after .+ with exit code 0\./);
    expect(wake).toContain("It printed nothing.");
  });

  it("wakes once with the exit code, duration and end of a background command's output", async ({
    expect,
  }) => {
    const id = await launchCommand(
      String.raw`echo discarded-$((6*7)); printf '%040000d\n' 0; echo kept-$((6*7)) >&2; exit 23`,
      expect,
    );
    const wake = await finishedCommand(id, expect);
    expect(wake).toMatch(/ended after .+ with exit code 23\./);
    expect(wake).toContain("kept-42");
    expect(wake).not.toContain("discarded-42");
  });

  it("wakes once with the last captured output instead of rerunning a background command after machine loss", async ({
    expect,
  }) => {
    const id = await launchCommand(`echo first; sleep 3; ${markCommand}; sleep 500`, expect);
    const token = await runningToken(id, expect);
    const shell = await terminal(id, expect);
    try {
      await shell.see('{"type":"live"}');
      // agent-default (not a user rule): 2026-12-31 — leave a full 30 s output check between the second line and the crash.
      await sleep(40_000);
      shell.type("sync; echo 1 > /proc/sys/kernel/sysrq; echo b > /proc/sysrq-trigger\r");
      const wake = await finishedCommand(id, expect);
      expect(wake).toContain("it or its machine was killed");
      expect(wake).toContain("was not started again");
      expect(wake).toContain(`tail:${token}`);
    } finally {
      shell.close();
    }
  });

  for (const action of ["stop", "archive"]) {
    it(`cancels a background command once without waking the agent on ${action}`, async ({
      expect,
    }) => {
      const id = await launchCommand(`${markCommand}; exec -a wake-sleeper sleep 500`, expect);
      await runningToken(id, expect);
      const path = `/agents/${id}`;
      expect((await api("GET", `${path}/schedules`)).json).toEqual([
        expect.objectContaining({ isCommand: true }),
      ]);
      expect((await api("POST", `${path}/${action}`)).status).toBe(200);
      expect((await api("GET", `${path}/schedules`)).json).toEqual([]);
      expect((await api("GET", path)).json).toMatchObject({
        busy: false,
        pending: [],
        ...(action === "archive" ? { archivedAt: expect.any(Number) } : { status: "stopped" }),
      });
      expect(
        (
          await api("POST", `${path}/messages`, {
            text: "Make two separate foreground bash calls, first `if pgrep -fx 'wake-sleeper 500'; then echo still-running; else echo probe-$((3+4)); fi`, then `echo probe-$((4+4))`. Then reply done.",
          })
        ).status,
      ).toBe(200);
      await expect.poll(() => resultsOf(id), commandWait).toContain("probe-8");
      const lines = await transcript(id);
      expect(lines.filter(({ role }) => role === bashWake)).toHaveLength(0);
      const probes = lines.filter(
        ({ role, text }) => role === "tool result" && /probe-[78]/.test(String(text)),
      );
      expect(probes).toHaveLength(2);
      expect(String(probes[0]?.["text"])).toContain(
        'The background command "Checking the background command"',
      );
      expect((await resultsOf(id)).match(/was cancelled before it ended/g)).toHaveLength(1);
    });
  }

  it("wakes an agent with what its scheduled script prints", async ({ expect }) => {
    const { agentId, status } = await runAgent(
      "Call the schedule tool once: action add, in_minutes 1, message `Reply with what the script printed, only.`, script `echo tick-$((40 + 2))`. Then end your turn.",
      { model: SONNET },
    );
    expect(status).toBe("done");
    await expect
      .poll(() => assistantReplies(agentId), { timeout: 150_000, interval: POLL_MS })
      .toContainEqual(expect.stringMatching(/^tick-42$/m));
    expect((await api("GET", `/agents/${agentId}/schedules`)).json).toEqual([]);
  });

  it("wakes an agent with a Cloudflare alert that has the secret", async ({ expect }) => {
    const secret = crypto.randomUUID();
    const stored = { type: "api_key", key: secret };
    expect((await api("PUT", "/credentials/cloudflare-alerts", stored)).status).toBe(200);
    const { agentId, status } = await runAgent(
      `Call the worker_watch tool to watch the Worker e2e-shop-${RUN}, then end your turn. When you are woken, an error says “at” and then the function it happened in: reply with only the name of that function.`,
      { model: SONNET },
    );
    expect(status).toBe("done");
    expect((await api("GET", `/agents/${agentId}/watches`)).json).toMatchObject([
      { url: workerIssuesUrl(`e2e-shop-${RUN}`) },
    ]);
    const alert = {
      alert_type: "workers_observability_real_time_issue",
      event_id: crypto.randomUUID(),
      data: {
        issue: {
          title: "TypeError · x is undefined · at priceOfTea (index.js)",
          type: "ISSUE_TYPE_EXCEPTION",
          services: [{ name: `e2e-shop-${RUN}` }],
        },
      },
    };
    const send = async (auth: string) => {
      const response = await fetch(`${workerUrl}/cloudflare/events/${OWNER}`, {
        method: "POST",
        headers: { "cf-webhook-auth": auth },
        body: JSON.stringify(alert),
      });
      return response.status;
    };
    expect(await send("wrong")).toBe(401);
    expect(await send(secret)).toBe(200);
    await expect
      .poll(async () => (await assistantReplies(agentId)).map((text) => text.trim()), {
        timeout: 90_000,
        interval: POLL_MS,
      })
      .toContain("priceOfTea");
  });

  it("streams a run as it happens, and serves the same entries afterwards", smoke, async () => {
    const started = await api("POST", "/agents", {
      ...QUICK,
      task: "Run `for i in 1 2 3; do echo line-$i; sleep 1; done` in bash, then write a short paragraph about rivers.",
    });
    expect(started.status).toBe(201);
    if (!isJsonObject(started.json) || typeof started.json["id"] !== "string") {
      throw new Error(`Unexpected start response: ${JSON.stringify(started.json)}`);
    }
    const agentId = started.json["id"];
    const answered = Date.now();
    const events: Array<TimelineEvent> = [];
    /** When each event came, after the start was answered, and what it held: entries, the answer so far, appends. */
    const seen: Array<string> = [];
    let timeline: Timeline | undefined;
    const finished = () => {
      const last = timeline?.entries.at(-1);
      return (
        timeline?.live.busy === false &&
        last?.role === "assistant" &&
        last.parts.every((part) => part.type !== "tool_call")
      );
    };
    // A stream can end while the run goes on, as when the agent's object restarts; the page then opens it again.
    while (!finished() && Date.now() - answered < 300_000) {
      const response = await fetch(`${workerUrl}/agents/${agentId}/stream`, {
        headers: { authorization: `Bearer ${apiToken}` },
        signal: AbortSignal.timeout(300_000),
      });
      expect(response.status).toBe(200);
      if (response.body === null) {
        throw new Error("The stream has no body");
      }
      seen.push(`${Date.now() - answered} stream open`);
      const first = events.length;
      for await (const event of readTimelineEvents(response.body)) {
        events.push(event);
        timeline = applyTimelineEvent(timeline, event);
        seen.push(
          [
            Date.now() - answered,
            event.type,
            ...(event.entries ?? []).map((entry) =>
              entry.error === undefined ? entry.role : `${entry.role} error ${entry.error}`,
            ),
            ...(event.live?.failure === undefined
              ? []
              : [`failure ${JSON.stringify(event.live.failure)}`]),
            ...(event.live?.partial ?? []).map((part) =>
              part.type === "text" ? `partial ${part.text.length}` : part.type,
            ),
            ...(event.type === "update" ? (event.append ?? []) : []).map(
              (append) =>
                `+${append.to} ${append.to === "calls" ? append.calls.length : append.text.length}`,
            ),
          ].join(" "),
        );
        if (finished()) {
          break;
        }
      }
      expect(events[first]?.type, seen.join("\n")).toBe("snapshot");
      if (!finished()) {
        seen.push(`${Date.now() - answered} stream ended`);
      }
    }
    const appends = events.flatMap((event) =>
      event.type === "update" ? (event.append ?? []) : [],
    );
    expect(finished(), seen.join("\n")).toBe(true);
    expect(
      appends.some((append) => append.to === "partial"),
      seen.join("\n"),
    ).toBe(true);
    const parts = timeline?.entries.flatMap((entry) => entry.parts) ?? [];
    const result = parts.find((part) => part.type === "tool_result");
    expect(result?.type === "tool_result" && result.text).toContain("line-3");

    const newest = timeline?.entries.at(-1)?.id ?? 0;
    const page = await api("GET", `/agents/${agentId}/entries?through=${newest}`);
    expect(page.status).toBe(200);
    expect(isJsonObject(page.json) ? page.json["entries"] : undefined).toEqual(timeline?.entries);
    const one = await api("GET", `/agents/${agentId}/entries/${newest}`);
    expect(one.json).toEqual(timeline?.entries.at(-1));
    expect((await api("GET", `/agents/${agentId}/entries/999999`)).status).toBe(404);
  });

  it("reads a scaled preview of a file larger than the model accepts and then a full-resolution region", async () => {
    const { agentId, status } = await runAgent(`In bash, create a scan with this command:
python3 - <<'PY'
import os
from PIL import Image
image = Image.frombytes('RGB', (3000, 2400), os.urandom(3000*2400*3))
image.paste('blue', (2500,2000,3000,2400))
image.save('/tmp/scan.png')
PY
Then use read twice on /tmp/scan.png: first the whole scan without a region, then with region {"x":2500,"y":2000,"width":500,"height":400}. Reply with the colour of the region.`);
    expect(status).toBe("done");
    const shown = await resultsOf(agentId);
    expect(shown).toContain("Original 3000x2400; preview");
    expect(shown).toContain("Full-resolution 500x400 region");
    expect(shown.match(/\[image\]/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("reads and remembers more image data than its memory holds", async () => {
    // 60 images of 1.2 MB as base64. Before images were stored apart from the transcript, 30 to 36 ended the agent.
    const { agentId, status } = await runAgent(
      `Run this in bash first:
python3 - <<'PY'
import os,struct,zlib
C=[('red',(220,20,20)),('green',(20,200,20)),('blue',(20,20,220)),('yellow',(230,220,20))]
os.makedirs('/tmp/i',exist_ok=True)
def chunk(t,d): return struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d))
for n in range(60):
    rgb=C[zlib.crc32(b'%d'%n)%4][1];W,H=760,460
    rows=b''.join(b'\\0'+(bytes(rgb)*W if y<60 else os.urandom(W*3)) for y in range(H))
    open(f'/tmp/i/{n:02d}.png','wb').write(b'\\x89PNG\\r\\n\\x1a\\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',W,H,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(rows,1))+chunk(b'IEND',b''))
PY
Each image is noise with a plain coloured band along its top. Look at /tmp/i/00.png to /tmp/i/59.png in order with the read tool, 10 read calls per step in parallel, writing nothing between steps. Then reply with only the 60 band colours (red, green, blue or yellow), one per line with the image's number, like: 00 red`,
      { model: SONNET },
    );
    expect(status).toBe("done");
    const lines = await transcript(agentId);
    const shown = lines.filter(
      (line) => typeof line["text"] === "string" && line["text"].startsWith("[image]"),
    );
    expect(shown.length).toBeGreaterThanOrEqual(60);
    const names = ["red", "green", "blue", "yellow"];
    const expected = Array.from({ length: 60 }, (_, n) => names[crc32(String(n)) % 4]);
    const answer = lines.at(-1)?.["text"];
    const colours = new Map(
      [
        ...(typeof answer === "string" ? answer : "").matchAll(/(\d+)\W+(red|green|blue|yellow)/g),
      ].map(([, n, colour]) => [Number(n), colour]),
    );
    const right = expected.filter((colour, n) => colours.get(n) === colour).length;
    // The model may misread a few; it would get about 15 right without seeing them.
    expect(
      right,
      `expected ${expected.join(" ")}\nanswered ${String(answer)}`,
    ).toBeGreaterThanOrEqual(54);
  });

  it("spawns a child agent with wait:true, transfers a file through R2, and stops the tree", async () => {
    const marker = `e2e-artifact-${Date.now().toString(36)}`;
    const started = await api("POST", "/agents", {
      name: "parent-e2e",
      model: SONNET,
      task: [
        `Use agent_start with wait=true, name="child-e2e", model="${SONNET}",`,
        `and task="Call send_file with content='${marker}' and name='hello-${RUN}.txt', then reply with ONLY the fileId."`,
        `Once the child finishes, call read_file_ref on that fileId and reply with the exact file content you read.`,
      ].join(" "),
    });
    expect(started.status).toBe(201);
    if (
      !isJsonObject(started.json) ||
      typeof started.json["id"] !== "string" ||
      typeof started.json["operationId"] !== "string"
    ) {
      throw new Error(`Unexpected start response: ${JSON.stringify(started.json)}`);
    }
    const parentId = started.json["id"];
    const operationId = started.json["operationId"];

    let finalStatus: string | undefined;
    let finalText: string | undefined;
    const deadline = Date.now() + 300_000;
    while (Date.now() < deadline) {
      const wait = await api(
        "GET",
        `/agents/${parentId}/wait/${encodeURIComponent(operationId)}?timeout=25000`,
      );
      if (wait.status === 202) {
        continue;
      }
      expect(wait.status).toBe(200);
      if (isJsonObject(wait.json)) {
        finalStatus = typeof wait.json["status"] === "string" ? wait.json["status"] : undefined;
        finalText = typeof wait.json["text"] === "string" ? wait.json["text"] : undefined;
      }
      break;
    }
    expect(finalStatus).toBe("done");
    expect(finalText, await resultsOf(parentId)).toContain(marker);

    // Verify fleet tree in Control without waking agents.
    const fleetRes = await api("GET", "/agents");
    expect(fleetRes.status).toBe(200);
    const fleet = Array.isArray(fleetRes.json) ? fleetRes.json.filter(isJsonObject) : [];
    const child = fleet.find((a) => a["parentId"] === parentId);
    expect(child).toBeDefined();
    expect(child?.["requester"]).toBe(parentId);
    expect(typeof child?.["usageCost"] === "number" && child["usageCost"] > 0).toBe(true);

    // Verify R2 file metadata and raw bytes download.
    const filesRes = await api("GET", "/files");
    expect(filesRes.status).toBe(200);
    const files = Array.isArray(filesRes.json) ? filesRes.json.filter(isJsonObject) : [];
    const uploaded = files.find((f) => f["name"] === `hello-${RUN}.txt`);
    expect(uploaded).toBeDefined();
    const fileId = typeof uploaded?.["id"] === "string" ? uploaded["id"] : undefined;
    expect(fileId).toBeDefined();
    if (fileId !== undefined) {
      const raw = await fetch(`${workerUrl}/files/${fileId}`, {
        headers: { authorization: `Bearer ${apiToken}` },
      });
      expect(raw.status).toBe(200);
      expect((await raw.text()).trim()).toBe(marker);
    }

    // Verify tree stop stops both child and parent.
    const stoppedRes = await api("POST", `/agents/${parentId}/stop`, { tree: true });
    expect(stoppedRes.status).toBe(200);
    const stoppedIds =
      isJsonObject(stoppedRes.json) && Array.isArray(stoppedRes.json["stopped"])
        ? stoppedRes.json["stopped"]
        : [];
    expect(stoppedIds).toContain(parentId);
    expect(stoppedIds).toContain(child?.["id"]);

    expect((await api("POST", `/agents/${parentId}/archive`)).status).toBe(200);
    const visible = await listedIds("/agents");
    expect(visible).not.toContain(parentId);
    expect(visible).not.toContain(child?.["id"]);
    expect(await listedIds("/agents?all=1")).toEqual(
      expect.arrayContaining([parentId, child?.["id"]]),
    );

    await api("POST", `/agents/${parentId}/messages`, {
      text: "Run `sleep 20` in bash, then reply with ok.",
    });
    await vi.waitFor(async () => expect(await listedIds("/agents")).toContain(parentId), {
      timeout: 30_000,
      interval: 500,
    });
    expect(await listedIds("/agents")).not.toContain(child?.["id"]);
    await vi.waitFor(
      async () => expect((await api("POST", `/agents/${parentId}/archive`)).status).toBe(409),
      { timeout: 15_000, interval: 500 },
    );

    await api("POST", `/agents/${parentId}/restore`);
    expect(await listedIds("/agents")).toContain(child?.["id"]);
  });

  it("persists /workspace files and git commits across stop-sandbox and container restart", async () => {
    const marker = `persist-${Date.now().toString(36)}`;
    const started = await api("POST", "/agents", {
      name: "persist-e2e",
      ...QUICK,
      task: `In bash, write "${marker}" to /workspace/persist.txt, initialize a git repo at /workspace/repo with a committed file note.txt containing "${marker}", and reply with "written".`,
    });
    expect(started.status).toBe(201);
    if (
      !isJsonObject(started.json) ||
      typeof started.json["id"] !== "string" ||
      typeof started.json["operationId"] !== "string"
    ) {
      throw new Error(`Unexpected start response: ${JSON.stringify(started.json)}`);
    }
    const agentId = started.json["id"];
    const firstOp = started.json["operationId"];

    const waitOp = async (opId: string): Promise<{ status?: string; text?: string }> => {
      const deadline = Date.now() + 300_000;
      while (Date.now() < deadline) {
        const res = await api(
          "GET",
          `/agents/${agentId}/wait/${encodeURIComponent(opId)}?timeout=25000`,
        );
        if (res.status === 202) {
          continue;
        }
        expect(res.status).toBe(200);
        if (isJsonObject(res.json)) {
          return {
            status: typeof res.json["status"] === "string" ? res.json["status"] : undefined,
            text: typeof res.json["text"] === "string" ? res.json["text"] : undefined,
          };
        }
        return {};
      }
      throw new Error(`Timed out waiting for ${opId}`);
    };

    expect((await waitOp(firstOp)).status).toBe("done");

    const expectedChanges = [
      expect.objectContaining({
        path: "repo",
        files: [expect.objectContaining({ path: "note.txt", status: "added", additions: 1 })],
      }),
      expect.objectContaining({
        path: "",
        files: [expect.objectContaining({ path: "persist.txt", status: "added" })],
      }),
    ];
    const live = await api("GET", `/agents/${agentId}/changes`);
    expect(live.json).toMatchObject({ state: "live", more: 0, repos: expectedChanges });

    // Stop the sandbox (saves /workspace to R2 + snapshotContainer, then destroys the container).
    expect((await api("POST", `/agents/${agentId}/stop-sandbox`)).status).toBe(200);
    const statusAfterStop = await api("GET", `/agents/${agentId}`);
    expect(statusAfterStop.status).toBe(200);
    expect(isJsonObject(statusAfterStop.json) ? statusAfterStop.json["sandbox"] : undefined).toBe(
      false,
    );
    expect(
      isJsonObject(statusAfterStop.json) &&
        typeof statusAfterStop.json["workspaceSavedAt"] === "number",
    ).toBe(true);

    const saved = await api("GET", `/agents/${agentId}/changes`);
    expect(saved.json).toMatchObject({ state: "saved", more: 0, repos: expectedChanges });
    expect((await api("GET", `/agents/${agentId}`)).json).toMatchObject({ sandbox: false });

    // Send a follow-up that boots a fresh container and reads /workspace/persist.txt + git log.
    const followUp = await api("POST", `/agents/${agentId}/messages`, {
      text: "In bash, run `cat /workspace/persist.txt && git -C /workspace/repo log -1 --oneline` and reply with the exact output.",
    });
    expect(followUp.status).toBe(200);
    if (!isJsonObject(followUp.json) || typeof followUp.json["operationId"] !== "string") {
      throw new Error(`Unexpected follow-up response: ${JSON.stringify(followUp.json)}`);
    }
    const resumed = await waitOp(followUp.json["operationId"]);
    expect(resumed.status).toBe("done");
    expect(resumed.text?.includes(marker)).toBe(true);

    const query = `SELECT group_concat(event) FROM (SELECT DISTINCT event FROM sandbox_events
      WHERE agent_id = '${agentId}' AND event <> 'ready' ORDER BY event)`;
    await vi.waitUntil(
      async () => {
        const { json } = await api("POST", "/sessions/sql", { query });
        return JSON.stringify(json).includes("started,starting,stopped,usage");
      },
      // agent-default (not a user rule): 2026-12-28
      { timeout: 60_000, interval: 3000 },
    );
  });

  it("restores the latest edit from R2 when the workspace archive cannot fit on disk", async ({
    expect,
  }) => {
    // A named Chrome profile disables Cloudflare container snapshots, so only R2 can restore the files.
    const profile = `disk-${RUN}`;
    expect((await api("POST", "/profiles", { name: profile })).status).toBe(201);
    try {
      const started = await api("POST", "/agents", {
        profile,
        ...QUICK,
        task: "Reply ok, no tools.",
      });
      if (!isJsonObject(started.json) || typeof started.json["id"] !== "string") {
        throw new Error(`Could not start sandbox: ${started.status}`);
      }
      const id = started.json["id"];
      let shell = await terminal(id, expect);
      try {
        await shell.see('{"type":"live"}');
        shell.type(
          [
            "cd /workspace",
            "dd if=/dev/urandom of=payload bs=1M count=64 status=none",
            "sha256sum payload > checksum",
            "echo before > revision",
            "sync",
            "fallocate -l $(($(stat -f -c '%a*%S' /tmp) - 24*1024*1024)) /tmp/ballast",
            "sync",
            "probe() { LC_ALL=C fallocate -l $(stat -c %s payload) /tmp/probe 2>&1; rm -f /tmp/probe; }",
            "probe; echo disk-''tested\r",
          ].join(" && "),
        );
        await shell.see("disk-tested");
        expect(shell.output()).toContain("No space left on device");
        expect(await api("POST", `/agents/${id}/checkpoint-sandbox`)).toMatchObject({
          status: 200,
          json: { workspace: { r2Key: expect.any(String) } },
        });
        shell.type("echo after > revision && probe && echo edit-''ready\r");
        await shell.see("edit-ready");
        expect(shell.output().match(/No space left on device/g)).toHaveLength(2);
        expect(await api("POST", `/agents/${id}/stop-sandbox`)).toMatchObject({ status: 200 });
        shell.close();
        expect((await api("GET", `/agents/${id}`)).json).toMatchObject({ sandbox: false });
        shell = await terminal(id, expect);
        await shell.see('{"type":"live"}');
        shell.type(
          "test ! -e /tmp/ballast && grep -qx after revision && sha256sum -c checksum && echo restore-''ok\r",
        );
        await shell.see("restore-ok");
      } finally {
        shell.close();
        await api("POST", `/agents/${id}/stop`);
      }
    } finally {
      await api("DELETE", `/profiles/${profile}`);
    }
  });

  it("gives an agent its files back, and tells it, when its sandbox ends while it works", async ({
    expect,
  }) => {
    // The Antigravity CLI's memory goes the same way out of the machine and back.
    const memory = `curl -fsS --noproxy '*' --cacert /etc/cloudflare/certs/cloudflare-containers-ca.crt https://environment.cloud-agents.internal/antigravity/memory`;
    const id = await startNamed(
      "crash-e2e",
      `This tests what happens when your own sandbox crashes. Make these bash calls one after the other, each once, whatever happens: first \`echo early > /workspace/early; echo heron > /tmp/memory; ${memory} -T /tmp/memory\`, then \`sleep 120\`, then \`ls /workspace; ${memory}\`. Then reply with done.`,
    );
    await vi.waitUntil(() => isRunning(id, 'bash {"command":"sleep 120"'), {
      timeout: START_MS,
      interval: POLL_MS,
    });
    await vi.waitUntil(
      async () => {
        const { json } = await api("POST", `/agents/${id}/checkpoint-sandbox`);
        return isJsonObject(json) && isJsonObject(json["workspace"]);
      },
      { timeout: 50_000, interval: POLL_MS },
    );
    // What it writes after the backup is lost with the machine, which crashes while the agent waits.
    const shell = await terminal(id, expect);
    await shell.see('{"type":"live"}');
    shell.type(
      "echo late > /workspace/late; sync; echo 1 > /proc/sys/kernel/sysrq; echo b > /proc/sysrq-trigger\r",
    );
    const texts = await vi.waitUntil(
      async () => {
        const said = (await transcript(id)).map((entry) => String(entry["text"]));
        const listed = said.findIndex((text) => text.startsWith('bash {"command":"ls /workspace'));
        return listed !== -1 && listed + 1 < said.length && said;
      },
      { timeout: 180_000, interval: POLL_MS },
    );
    shell.close();
    const lists = texts.findIndex((text) => text.startsWith('bash {"command":"ls /workspace'));
    const listing = texts[lists + 1];
    expect(texts.slice(0, lists + 2).join("\n")).toContain("was replaced");
    expect(listing).toMatch(/^early$/m);
    expect(listing).not.toMatch(/^late$/m);
    expect(listing).toMatch(/^heron$/m);
  });

  // Cloudflare can still start this agent on the previous deployment after /revision reports the new one.
  // Its sockets close with 1006 when the agent switches, even before the shell has sent its first frame.
  async function waitForAgentCode(agentId: string, check: typeof expect) {
    let waiting = false;
    await check
      .poll(
        async () => {
          const { json } = await api("GET", `/agents/${agentId}/snapshot`);
          const running = isJsonObject(json) ? json["revision"] : undefined;
          if (!waiting && running !== revision) {
            phase(`agent ${agentId} is on ${String(running)}, waiting for ${revision}`);
            waiting = true;
          }
          return running;
        },
        { timeout: START_MS, interval: POLL_MS },
      )
      .toBe(revision);
  }

  async function terminal(agentId: string, check: typeof expect) {
    await waitForAgentCode(agentId, check);
    const socket = openAuthenticatedWebSocket(
      `${workerUrl.replace(/^http/, "ws")}/agents/${agentId}/terminal?cols=100&rows=30`,
      apiToken,
    );
    socket.binaryType = "arraybuffer";
    let seen = "";
    let closed: number | undefined;
    socket.addEventListener("message", (event) => {
      seen +=
        typeof event.data === "string"
          ? event.data
          : // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- with binaryType "arraybuffer" a frame is one of these.
            new TextDecoder().decode(event.data as ArrayBuffer);
    });
    socket.addEventListener("close", (event) => {
      closed = event.code;
    });
    return {
      output: () => seen,
      type: (text: string) => socket.send(new TextEncoder().encode(text)),
      see: async (text: string) => {
        try {
          await check
            .poll(() => seen, {
              timeout: text === '{"type":"live"}' ? START_MS : 120_000,
              interval: 200,
            })
            .toContain(text);
        } catch (error) {
          const state = closed === undefined ? "is still open" : `closed with ${closed}`;
          throw new Error(`The terminal of agent ${agentId} ${state} and never showed ${text}`, {
            cause: error,
          });
        }
      },
      close: () => socket.close(),
      ended: async (timeout = 120_000) => {
        await check.poll(() => seen, { timeout }).toContain('{"type":"exit"');
        if (!isInSandbox) {
          // A sandbox's network keeps a WebSocket's connection open after both ends have closed it.
          await check.poll(() => closed, { timeout: 60_000 }).toBe(4000);
        }
      },
    };
  }

  it(
    "validates and registers the profile and route of a repository-only agent once",
    usesGitHub,
    async () => {
      const profile = `idle-${RUN}`;
      const input = {
        repo: "octocat/git-consortium",
        requestId: randomUUID(),
        profile,
        network: "on",
      };
      expect((await api("POST", "/agents", input)).status).toBe(400);
      expect((await api("POST", "/profiles", { name: profile })).status).toBe(201);
      try {
        expect((await api("POST", "/agents", { ...input, network: "bad/id" })).status).toBe(400);
        const started = await api("POST", "/agents", input);
        if (!isJsonObject(started.json) || typeof started.json["id"] !== "string") {
          throw new Error(`Could not start idle sandbox: ${started.status}`);
        }
        const id = started.json["id"];
        try {
          expect(await api("POST", "/agents", input)).toMatchObject({ status: 200, json: { id } });
          expect((await api("GET", `/agents/${id}/profile`)).json).toEqual({ profile });
          expect((await api("GET", `/agents/${id}/network`)).json).toMatchObject({ route: "on" });
        } finally {
          await api("POST", `/agents/${id}/stop-sandbox`);
        }
      } finally {
        await api("DELETE", `/profiles/${profile}`);
      }
    },
  );

  // Each part starts Chrome two or three times, which took a minute or more beside the other tests, so they run apart.
  for (const [part, what] of [
    ["startup", "desktop startup and crash recovery"],
    ["routes", "a change of route"],
    ["shutdown", "profile shutdown, keeping its last tab and cookie"],
    ["sessions", "concurrent browser sessions and daemon cleanup"],
  ] as const) {
    const name = part === "sessions" ? what : `keeps another Chrome alive through ${what}`;
    it(name, async ({ expect }) => {
      const started = await api("POST", "/agents", { task: "Reply ok, no tools.", ...QUICK });
      if (!isJsonObject(started.json) || typeof started.json["id"] !== "string") {
        throw new Error(`Could not start sandbox: ${started.status}`);
      }
      const id = started.json["id"];
      const shell = await terminal(id, expect);
      try {
        await shell.see('{"type":"live"}');
        const [file, run] =
          part === "sessions"
            ? ["desktop-sessions.py", "python3 -I"]
            : ["desktop-isolation.sh", `bash -e -s ${part}`];
        const script = gzipSync(readFileSync(join(ROOT, "test", file))).toString("base64");
        shell.type(`echo ${script} | base64 -d | gunzip | ${run} && echo isolated-''ok; exit\r`);
        // It ends by itself, also when a check fails.
        await shell.ended(START_MS);
        expect(shell.output()).toContain("isolated-ok");
      } finally {
        shell.close();
        await api("POST", `/agents/${id}/stop-sandbox`);
      }
    });
  }

  it("browses directly with routing off while another HTTP server occupies the proxy port", async ({
    expect,
  }) => {
    const started = await api("POST", "/agents", {
      task: "Reply ok, no tools.",
      ...QUICK,
    });
    if (!isJsonObject(started.json) || typeof started.json["id"] !== "string") {
      throw new Error(`Could not start sandbox: ${started.status}`);
    }
    const id = started.json["id"];
    const shell = await terminal(id, expect);
    try {
      await shell.see('{"type":"live"}');
      shell.type(
        "echo other > ready; python3 -u -m http.server 7421 --bind 127.0.0.1 & other=$!\r",
      );
      await shell.see("Serving HTTP on 127.0.0.1 port 7421");
      shell.type(
        "desktop >/dev/null && agent-browser open https://example.com && agent-browser eval 'document.title' && kill -0 $other && echo direct-''ok; kill $other; exit\r",
      );
      await shell.see('"Example Domain"');
      await shell.see("direct-ok");
      await shell.ended();
    } finally {
      shell.close();
      await api("POST", `/agents/${id}/stop-sandbox`);
    }
  });

  it("clicks in Chrome and types in another program on the desktop with Cua Driver", async ({
    expect,
  }) => {
    const started = await api("POST", "/agents", {
      task: "Reply ok, no tools.",
      ...QUICK,
    });
    if (!isJsonObject(started.json) || typeof started.json["id"] !== "string") {
      throw new Error(`Could not start sandbox: ${started.status}`);
    }
    const id = started.json["id"];
    const shell = await terminal(id, expect);
    try {
      await shell.see('{"type":"live"}');
      shell.type(
        `agent-browser open "data:text/html,<button style='position:fixed;inset:0' onclick='document.title=1+1'>x</button>" >/dev/null && cua-driver call get_desktop_state '{"session":"e2e"}' --screenshot-out-file /tmp/desktop.png >/dev/null && test -s /tmp/desktop.png && ${onDesktop("click", '"x":640,"y":500')} && agent-browser eval '"clicked-"+document.title'\r`,
      );
      await shell.see('"clicked-2"');
      shell.type(
        `(setsid foot </dev/null >/dev/null 2>&1 &); until cua-driver call list_windows '{}' | grep -q '"foot"'; do sleep 0.2; done; sleep 1; ${onDesktop("type_text", String.raw`"text":"echo typed-$((6*7)) > /tmp/typed\n"`)}; sleep 1; cat /tmp/typed; exit\r`,
      );
      await shell.see("typed-42");
      await shell.ended();
    } finally {
      shell.close();
      await api("POST", `/agents/${id}/stop-sandbox`);
    }
  });

  it("restores a named profile in a second sandbox without bringing Access cookies along", async ({
    expect,
  }) => {
    const profile = `profile-${RUN}`;
    expect((await api("POST", "/profiles", { name: profile })).status).toBe(201);
    const visit = async (script: string, proof: string) => {
      const started = await api("POST", "/agents", {
        profile,
        ...QUICK,
        task: "Reply ok, no tools.",
      });
      if (!isJsonObject(started.json) || typeof started.json["id"] !== "string") {
        throw new Error(`Could not start sandbox: ${started.status}`);
      }
      const id = started.json["id"];
      const shell = await terminal(id, expect);
      try {
        await shell.see('{"type":"live"}');
        shell.type(
          `agent-browser open https://example.com && agent-browser eval '${script}'; exit\r`,
        );
        await shell.see(proof);
        await shell.ended();
      } finally {
        shell.close();
        expect((await api("POST", `/agents/${id}/stop-sandbox`)).status).toBe(200);
      }
    };
    try {
      await visit(
        'document.cookie="sample=session"; document.cookie="CF_Authorization=dummy"; localStorage.setItem("marker","kept"); document.cookie.includes("dummy") && "saved-"+localStorage.getItem("marker")',
        '"saved-kept"',
      );
      await visit('document.cookie+"/"+localStorage.getItem("marker")', '"sample=session/kept"');
    } finally {
      expect((await api("DELETE", `/profiles/${profile}`)).status).toBe(200);
    }
  });

  it("verifies signed Slack Events API and interaction webhooks idempotently", async () => {
    // A message spawns an agent.
    await signedIn;
    const signingSecret = `e2e-slack-secret-${Date.now().toString(36)}`;
    expect(
      (await api("POST", "/users", { owner: OWNER, slackUserId: OWNER_SLACK_ID })).status,
    ).toBe(201);
    expect(
      (
        await api("PUT", "/credentials/slack-signing-secret", {
          type: "api_key",
          key: signingSecret,
        })
      ).status,
    ).toBe(200);

    // Unsigned event must be rejected.
    const unsigned = await fetch(`${workerUrl}/slack/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "url_verification", challenge: "nope" }),
    });
    expect(unsigned.status).toBe(401);

    const postSigned = async (path: string, rawBody: string, contentType: string) => {
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = await signSlackRequest(signingSecret, ts, rawBody);
      return fetch(`${workerUrl}${path}`, {
        method: "POST",
        headers: {
          "content-type": contentType,
          "x-slack-request-timestamp": ts,
          "x-slack-signature": sig,
        },
        body: rawBody,
      });
    };

    // Validly signed url_verification challenge succeeds.
    const challengeBody = JSON.stringify({ type: "url_verification", challenge: "verify-ok" });
    const challengeRes = await postSigned("/slack/events", challengeBody, "application/json");
    expect(challengeRes.status).toBe(200);
    expect(await challengeRes.json()).toEqual({ challenge: "verify-ok" });

    // Deliver the same DM event twice (simulating a Slack retry); only one agent may be spawned.
    const threadTs = `${Math.floor(Date.now() / 1000)}.123456`;
    const dmBody = JSON.stringify({
      type: "event_callback",
      event_id: `Ev-${Date.now().toString(36)}`,
      event: {
        type: "message",
        channel_type: "im",
        channel: "D_E2E_TEST",
        ts: threadTs,
        user: OWNER_SLACK_ID,
        text: "Reply with the single word pong.",
      },
    });
    expect((await postSigned("/slack/events", dmBody, "application/json")).status).toBe(200);
    expect((await postSigned("/slack/events", dmBody, "application/json")).status).toBe(200);

    let slackAgents: Array<JsonObject> = [];
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const fleetRes = await api("GET", "/agents");
      const fleet = Array.isArray(fleetRes.json) ? fleetRes.json.filter(isJsonObject) : [];
      slackAgents = fleet.filter((a) => a["requestId"] === `slack:D_E2E_TEST:${threadTs}`);
      if (slackAgents.length > 0) {
        break;
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 500);
      });
    }
    expect(slackAgents).toHaveLength(1);

    // Unsigned interaction rejected; signed interaction for unknown key returns 409 cleanly.
    const unsignedAction = await fetch(`${workerUrl}/slack/interactions`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "payload=%7B%7D",
    });
    expect(unsignedAction.status).toBe(401);

    const interactionForm = `payload=${encodeURIComponent(
      JSON.stringify({
        type: "block_actions",
        user: { id: OWNER_SLACK_ID },
        actions: [{ action_id: "approval_allow", value: "nonexistent-key" }],
      }),
    )}`;
    const interactionRes = await postSigned(
      "/slack/interactions",
      interactionForm,
      "application/x-www-form-urlencoded",
    );
    expect(interactionRes.status).toBe(409);
  });

  it("starts a desktop and shows it to a viewer", smoke, async ({ expect }) => {
    const started = await api("POST", "/agents", {
      name: "desktop-e2e",
      ...QUICK,
      task: `Write "seen" to note.txt, then call ui with kind "file" and data {"path":"note.txt","changes":true}, then ui with kind "desktop" and data {"note":"Look"}, then send_file with path note.txt. Reply with ok.`,
    });
    if (!isJsonObject(started.json) || typeof started.json["id"] !== "string") {
      throw new Error(`Unexpected start response: ${JSON.stringify(started.json)}`);
    }
    const agentId = started.json["id"];
    await waitForAgentCode(agentId, expect);
    expect((await api("GET", `/agents/${agentId}/desktop/stream`)).status).toBe(426);
    expect(await api("POST", `/agents/${agentId}/desktop`)).toMatchObject({ status: 200 });

    const socket = openAuthenticatedWebSocket(
      `${workerUrl.replace(/^http/, "ws")}/agents/${agentId}/desktop/stream?resume=1`,
      apiToken,
    );
    socket.binaryType = "arraybuffer";
    let frames = 0;
    socket.addEventListener("message", (event) => {
      frames += typeof event.data === "string" ? 0 : 1;
    });
    await vi.waitFor(() => expect(frames).toBeGreaterThan(0), { timeout: 60_000, interval: 200 });
    socket.close();

    const poll = { timeout: 120_000, interval: POLL_MS };
    await expect
      .poll(async () => (await api("GET", `/agents/${agentId}/changes`)).json, poll)
      .toMatchObject({ sent: [{ name: "note.txt" }] });
    await vi.waitFor(async () => {
      const { json: files } = await api("GET", `/files?agentId=${agentId}`);
      const kept = Array.isArray(files) ? files.filter(isJsonObject) : [];
      const types = kept.map((file) => file["contentType"]);
      expect(types).toContain(FILE_VIEW_TYPE);
      expect(types).toContain(DESKTOP_VIEW_TYPE);
      const picture = kept.find((file) => file["contentType"] === "image/png");
      expect(picture).toMatchObject({ partOf: expect.any(String) });
      expect(Number(picture?.["size"])).toBeGreaterThan(1000);
    }, poll);

    const shell = await terminal(agentId, expect);
    const control = openAuthenticatedWebSocket(
      `${workerUrl.replace(/^http/, "ws")}/agents/${agentId}/desktop/control`,
      apiToken,
    );
    let boxes: DesktopFields | undefined;
    let active = false;
    control.addEventListener("message", ({ data }) => {
      if (data === FIELD_OFFER) {
        control.send(FIELD_REQUEST);
        control.send("acquire");
      } else if (typeof data === "string") {
        const message: unknown = JSON.parse(data);
        if (isJsonObject(message) && message["type"] === "control-state") {
          active = message["state"] === "active";
        }
        boxes = desktopFields(data) ?? boxes;
      }
    });
    try {
      await shell.see('{"type":"live"}');
      shell.type(
        `agent-browser open "data:text/html,<input id=p type=password style='position:fixed;left:300px;top:220px;width:400px;height:80px;box-sizing:border-box'>" && agent-browser click '#p' && echo field-''ready\r`,
      );
      await shell.see("field-ready");
      await vi.waitFor(() => {
        expect(active).toBe(true);
        expect(boxes).toMatchObject({
          width: 1280,
          height: 800,
          rects: [[300, expect.any(Number), 400, 80]],
        });
      }, poll);
      control.send(
        JSON.stringify({ type: "text", action: "commit", text: "dümmY!北🚲", sequence: 1 }),
      );
      shell.type(
        `agent-browser wait --fn 'document.querySelector("input").value === "dümmY!北🚲"' && pgrep -x desktop-fields >/dev/null && echo typed-''once\r`,
      );
      await shell.see("typed-once");
      control.close();
      shell.type(
        "while pgrep -x desktop-fields >/dev/null; do sleep 0.1; done; echo viewer-''gone; exit\r",
      );
      await shell.see("viewer-gone");
      await shell.ended();
    } finally {
      control.close();
      shell.close();
    }
    expect((await api("POST", `/agents/${agentId}/stop-sandbox`)).status).toBe(200);
    const reconnect = openAuthenticatedWebSocket(
      `${workerUrl.replace(/^http/, "ws")}/agents/${agentId}/desktop/control?resume=1`,
      apiToken,
    );
    try {
      let reply: unknown;
      reconnect.addEventListener("message", ({ data }) => {
        reply = data;
      });
      await vi.waitFor(() => expect(reply).toBe(DESKTOP_ASLEEP), poll);
      expect((await api("GET", `/agents/${agentId}`)).json).toMatchObject({ sandbox: false });
    } finally {
      reconnect.close();
    }
  });

  it("synthesizes speech and bridges a live voice room through the speech container", async ({
    expect,
  }) => {
    const started = await api("POST", "/agents", {
      name: "speech-e2e",
      ...QUICK,
      task: "Reply with ok. Use no tools.",
    });
    if (!isJsonObject(started.json) || typeof started.json["id"] !== "string") {
      throw new Error(`Unexpected start response: ${JSON.stringify(started.json)}`);
    }
    const agentId = started.json["id"];

    const voices = await api("GET", "/voice/voices");
    expect(voices.status).toBe(200);
    expect(JSON.stringify(voices.json)).toContain("supertonic-F1");

    const sample = await fetch(`${workerUrl}/voice/sample`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ voice: "supertonic-F1", text: "Hello." }),
    });
    expect(sample.status).toBe(200);
    expect(sample.headers.get("content-type")).toBe("audio/wav");
    const wav = new Uint8Array(await sample.arrayBuffer());
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF");

    expect(
      (await api("POST", `/agents/${agentId}/voice`, { active: true, language: "en" })).status,
    ).toBe(200);
    try {
      expect((await api("GET", `/agents/${agentId}/voice/room`)).status).toBe(426);

      const socket = openAuthenticatedWebSocket(
        `${workerUrl.replace(/^http/, "ws")}/agents/${agentId}/voice/room?silence=0.8`,
        apiToken,
      );
      try {
        socket.binaryType = "arraybuffer";
        let welcomed = false;
        let audioFrames = 0;
        let done = false;
        socket.addEventListener("message", (event) => {
          if (typeof event.data === "string") {
            const msg: unknown = JSON.parse(event.data);
            if (isJsonObject(msg) && msg["type"] === "welcome") {
              welcomed = true;
              socket.send(JSON.stringify({ type: "speak", id: "e2e-1", text: "Ready." }));
            } else if (isJsonObject(msg) && msg["type"] === "tts_done" && msg["id"] === "e2e-1") {
              done = true;
            }
          } else {
            audioFrames += 1;
          }
        });
        await vi.waitFor(() => expect(welcomed).toBe(true), { timeout: 60_000, interval: 200 });
        await vi.waitFor(() => expect(done && audioFrames > 0).toBe(true), {
          timeout: 60_000,
          interval: 200,
        });
      } finally {
        socket.close(1000, "voice test finished");
      }
    } finally {
      expect((await api("POST", `/agents/${agentId}/voice`, { active: false })).status).toBe(200);
    }
  });

  it("runs a direct model call from bash without another agent's context", async () => {
    const { agentId, status } = await runAgent(
      `Run exactly this bash command and then reply DONE: python3 -c 'from PIL import Image; Image.new("RGB",(160,160),"red").save("/tmp/red.png")' && model-call ${QUICK.model} 'Name this color in one word.' --image /tmp/red.png --max-tokens 128`,
    );
    expect(status).toBe("done");
    const result = await resultsOf(agentId);
    expect(result).toContain(`"model": "${QUICK.model}"`);
    expect(result).toContain('"stopReason": "stop"');
    expect(result).toMatch(/"input": [1-9]\d{0,2},/);
    expect(result).toMatch(/"text": "[^"\n]*red/i);
  });

  it("enforces sandbox domain allowlist and logs allowed/blocked egress", async () => {
    const start = await api("POST", "/agents", {
      name: "e2e-egress-allowlist",
      ...QUICK,
      allowedDomains: ["example.com"],
      task: "Run two curl commands in bash: first `curl -sS -o /dev/null -w '%{http_code}' https://example.com` and second `curl -sS -o /dev/null -w '%{http_code}' https://cloudflare.com || true`. Report both HTTP status codes clearly.",
    });
    expect(start.status).toBe(201);
    if (
      !isJsonObject(start.json) ||
      typeof start.json["id"] !== "string" ||
      typeof start.json["operationId"] !== "string"
    ) {
      throw new Error(`Unexpected start response: ${JSON.stringify(start.json)}`);
    }
    const agentId = start.json["id"];

    let settled: { status: string; text?: string } | undefined;
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      const wait = await api(
        "GET",
        `/agents/${agentId}/wait/${encodeURIComponent(start.json["operationId"])}?timeout=25000`,
      );
      if (wait.status === 202) {
        continue;
      }
      expect(wait.status).toBe(200);
      if (isJsonObject(wait.json) && typeof wait.json["status"] === "string") {
        settled = {
          status: wait.json["status"],
          text: typeof wait.json["text"] === "string" ? wait.json["text"] : undefined,
        };
        break;
      }
    }
    expect(settled?.status).toBe("done");

    const egressRes = await api("GET", `/agents/${agentId}/egress`);
    expect(egressRes.status).toBe(200);
    const entries = Array.isArray(egressRes.json) ? egressRes.json.filter(isJsonObject) : [];
    const allowedHit = entries.find((e) => e["host"] === "example.com" && e["allowed"] === true);
    const blockedHit = entries.find(
      (e) => e["host"] === "cloudflare.com" && e["allowed"] === false && e["status"] === 403,
    );
    expect(allowedHit).toBeDefined();
    expect(blockedHit).toBeDefined();
  });

  it(
    "runs a job in its own container, with its credentials and hosts only",
    usesGitHub,
    async ({ onTestFinished }) => {
      const spec = {
        command: [
          "sync-repo https://github.com/tmustier/cloud-agents.git /root/repo | grep -q '^cloned:'",
          "git -C /root/repo rev-parse --verify HEAD >/dev/null && echo own-repo-ok",
          "! git ls-remote https://github.com/octocat/Hello-World.git HEAD 2>/dev/null && echo other-repo-refused",
          "! curl -fsS https://example.com >/dev/null 2>&1 && echo other-host-refused",
          "! env -u JOB_COMMAND env | grep -qE 'gh[opsu]_|github_pat_' && echo no-token",
          "exit 3",
        ].join("\n"),
        schedule: { everyMinutes: 10_000 },
        size: { vcpu: 1, memoryMib: 1024, diskMb: 2000 },
        maxMinutes: 5,
        maxHoursPerMonth: 1,
        allowedDomains: ["github.com"],
        credentials: [
          {
            host: "github.com",
            pathPrefix: "/tmustier/cloud-agents.git/",
            auth: "basic-token",
            credential: "github",
          },
        ],
      };
      expect((await api("PUT", `/jobs/bad-${RUN}`, { ...spec, maxMinutes: 0 })).status).toBe(400);
      expect((await api("PUT", `/jobs/probe-${RUN}`, spec)).status).toBe(200);
      onTestFinished(async () => {
        expect((await api("DELETE", `/jobs/probe-${RUN}`)).status).toBe(200);
        expect((await api("GET", `/jobs/probe-${RUN}`)).status).toBe(404);
      });
      expect((await api("POST", `/jobs/probe-${RUN}/run`)).status).toBe(200);
      expect((await api("POST", `/jobs/probe-${RUN}/run`)).status).toBe(409);
      const last = await vi.waitUntil(
        async () => {
          const { json } = await api("GET", `/jobs/probe-${RUN}`);
          return isJsonObject(json) && Array.isArray(json["runs"]) ? json["runs"][0] : undefined;
        },
        { timeout: 240_000, interval: POLL_MS },
      );
      expect(last).toMatchObject({ outcome: "failed", exitCode: 3 });
      const log = await fetch(`${workerUrl}/jobs/probe-${RUN}/log`, {
        headers: { authorization: `Bearer ${apiToken}` },
      });
      expect(await log.text()).toBe(
        "own-repo-ok\nother-repo-refused\nother-host-refused\nno-token\n",
      );
    },
  );

  it("runs a checkpointed command again at its requested time", async () => {
    const path = `/jobs/retry-${RUN}`;
    const spec = {
      enabled: true,
      // agent-default (not a user rule): 2026-12-26
      command: 'date -d "+30 seconds" +%s%3N | tee "$JOB_RETRY_AT_MS_FILE"; exit 79',
      schedule: {
        everyMinutes: 1440,
        offsetMinutes: (Math.floor(Date.now() / 60_000) + 720) % 1440,
      },
      size: { vcpu: 1, memoryMib: 1024, diskMb: 2000 },
      maxMinutes: 5,
      maxHoursPerMonth: 1,
      allowedDomains: [],
    };
    expect((await api("PUT", path, spec)).status).toBe(200);
    try {
      expect((await api("POST", `${path}/run`)).status).toBe(200);
      const [retry, first] = await vi.waitUntil(
        async () => {
          const { json } = await api("GET", path);
          if (!isJsonObject(json) || !Array.isArray(json["runs"])) {
            return undefined;
          }
          const runs = json["runs"].filter(isJsonObject);
          return runs.length >= 2 ? runs.slice(-2) : undefined;
        },
        { timeout: 240_000, interval: POLL_MS },
      );
      expect(first).toMatchObject({ outcome: "deferred", exitCode: 79 });
      expect(retry).toMatchObject({ outcome: "deferred", exitCode: 79 });
      expect(first?.["tail"]).toMatch(/^\d+\n$/);
      expect(retry?.["startedAt"]).toBeGreaterThanOrEqual(Number(first?.["tail"]));
    } finally {
      await api("DELETE", path);
    }
  });

  it("starts a job with the disk its last run left, and with an empty one after a failure", async ({
    onTestFinished,
  }) => {
    const spec = {
      command: [
        "if [ ! -d /root/origin ]; then",
        "  git init -q -b main /root/origin",
        "  echo fixture > /root/origin/README.md",
        "  git -C /root/origin add README.md",
        "  git -C /root/origin -c user.name=E2E -c user.email=e2e@example.invalid commit -qm fixture",
        "fi",
        "sync-repo file:///root/origin /root/repo | cut -d: -f1",
        "cd /root/repo",
        "stat -c %y README.md > .git/now",
        "! cmp -s .git/now .git/before || echo files-untouched",
        "mv .git/now .git/before",
        "echo run >> /root/repo/.git/runs",
        "wc -l < /root/repo/.git/runs",
        "test $(wc -l < /root/repo/.git/runs) -lt 3",
      ].join("\n"),
      schedule: { everyMinutes: 10_000 },
      size: { vcpu: 1, memoryMib: 1024, diskMb: 2000 },
      maxMinutes: 5,
      maxHoursPerMonth: 1,
      keepDisk: true,
      allowedDomains: [],
    };
    expect((await api("PUT", `/jobs/disk-${RUN}`, spec)).status).toBe(200);
    onTestFinished(async () => {
      expect((await api("DELETE", `/jobs/disk-${RUN}`)).status).toBe(200);
    });
    for (const [outcome, printed] of [
      ["done", "cloned\n1\n"],
      ["done", "updated\nfiles-untouched\n2\n"],
      ["failed", "updated\nfiles-untouched\n3\n"],
      ["done", "cloned\n1\n"],
    ]) {
      const { json: started } = await api("POST", `/jobs/disk-${RUN}/run`);
      const id = isJsonObject(started) ? started["id"] : undefined;
      const run = await vi.waitUntil(
        async () => {
          const { json } = await api("GET", `/jobs/disk-${RUN}`);
          const runs = isJsonObject(json) && Array.isArray(json["runs"]) ? json["runs"] : [];
          return runs.filter(isJsonObject).find((row) => row["id"] === id);
        },
        { timeout: 240_000, interval: POLL_MS },
      );
      expect(run).toMatchObject({ outcome, tail: printed });
    }
  });

  it("isolates multi-user tenants and revokes user tokens cleanly", smoke, async () => {
    const alice = `alice-${RUN}`;
    const me = await api("GET", "/whoami");
    expect(me.status).toBe(200);
    expect(isJsonObject(me.json) ? me.json["owner"] : undefined).toBe(OWNER);
    expect(isJsonObject(me.json) ? me.json["role"] : undefined).toBe("admin");

    const createdUser = await api("POST", "/users", {
      owner: alice,
      displayName: "Alice E2E",
      slackUserId: `U_ALICE_${RUN.toUpperCase()}`,
      role: "member",
    });
    expect(createdUser.status).toBe(201);

    const createdTok = await api("POST", "/tokens", { owner: alice, label: "e2e" });
    expect(createdTok.status).toBe(201);
    if (
      !isJsonObject(createdTok.json) ||
      typeof createdTok.json["token"] !== "string" ||
      !isJsonObject(createdTok.json["record"]) ||
      typeof createdTok.json["record"]["id"] !== "string"
    ) {
      throw new Error(`Unexpected token response: ${JSON.stringify(createdTok.json)}`);
    }
    const aliceToken = createdTok.json["token"];
    const aliceTokenId = createdTok.json["record"]["id"];

    const apiAsAlice = async (method: string, path: string, body?: unknown) => {
      const headers = new Headers({ authorization: `Bearer ${aliceToken}` });
      const init: RequestInit = { method, headers, signal: AbortSignal.timeout(30_000) };
      if (body !== undefined) {
        headers.set("content-type", "application/json");
        init.body = JSON.stringify(body);
      }
      const res = await fetch(`${workerUrl}${path}`, init);
      const text = await res.text();
      return { status: res.status, json: text === "" ? undefined : JSON.parse(text) };
    };

    const aliceMe = await apiAsAlice("GET", "/whoami");
    expect(aliceMe.status).toBe(200);
    expect(isJsonObject(aliceMe.json) ? aliceMe.json["owner"] : undefined).toBe(alice);

    // Member cannot access admin routes or see the owner's agents/egress.
    expect((await apiAsAlice("GET", "/users")).status).toBe(403);

    const session = randomUUID();
    const connects = (token: string) =>
      new Promise<boolean>((resolve) => {
        const socket = openAuthenticatedWebSocket(
          `${workerUrl.replace(/^http/, "ws")}/sessions/${session}/connect`,
          token,
        );
        socket.addEventListener("open", () => {
          socket.close();
          resolve(true);
        });
        socket.addEventListener("error", () => resolve(false));
      });
    // A handshake can fail on its way while a new Worker spreads; a refusal stays one.
    await vi.waitFor(async () => expect(await connects(apiToken)).toBe(true), { timeout: 30_000 });
    expect(await connects(aliceToken)).toBe(false);
    expect((await apiAsAlice("GET", `/agents/${session}`)).status).toBe(404);
    expect((await api("GET", `/agents/${session}`)).status).toBe(200);
    expect((await api("GET", "/sessions/not-a-session/connect")).status).toBe(426);
    const aliceAgents = await apiAsAlice("GET", "/agents");
    expect(aliceAgents.status).toBe(200);
    expect(Array.isArray(aliceAgents.json) ? aliceAgents.json : null).toEqual([]);

    // Revoking Alice's token immediately cuts off access.
    expect((await api("DELETE", `/tokens/${aliceTokenId}`)).status).toBe(200);
    expect((await apiAsAlice("GET", "/whoami")).status).toBe(401);

    expect((await api("DELETE", `/users/${alice}`)).status).toBe(200);
  });

  it("executes a real agent on an outbound local runner over WebSocket", async () => {
    const runner = `e2e-mac-${RUN}`;
    const runnerDir = mkdtempSync(join(tmpdir(), "cloud-agents-runner-e2e-"));
    const marker = `runner-ok-${Date.now().toString(36)}`;
    writeFileSync(join(runnerDir, "seed.txt"), `${marker}\n`, "utf8");
    writeFileSync(
      join(runnerDir, "square.png"),
      "iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAAAiklEQVR42u3QMQ0AAAjAsPk3DQ44uZpUQavhpECQIEGCBAkSJAhBggQJEiRIkCAECRIkSJAgQYJQIEiQIEGCBAkShCBBggQJEiRIEIIECRIkSJAgQQgSJEiQIEGCBAlCkCBBggQJEiQIQYIECRIkSJAgBAkSJEiQIEGCBCFIkCBBggQJEoQgQYLeLK/h3g6RPleGAAAAAElFTkSuQmCC",
      "base64",
    );
    writeFileSync(
      join(runnerDir, "node"),
      `#!/bin/sh\ncase "$*" in\n  *--serve*)\n    printf '%s\\n' "$5" >> reader-ran\n    tee -a reader-ran | "$RUNNER_NODE" "$@"\n    ;;\n  *)\n    "$RUNNER_NODE" "$@" && printf '%s\\n' "$5" >> reader-ran\n    ;;\nesac\n`,
      { mode: 0o755 },
    );

    const reg = await api("POST", "/runners", {
      id: runner,
      name: "E2E Local Runner",
      defaultCwd: runnerDir,
    });
    expect(reg.status).toBe(201);
    if (!isJsonObject(reg.json) || typeof reg.json["token"] !== "string") {
      throw new Error(`Unexpected runner register response: ${JSON.stringify(reg.json)}`);
    }
    const runnerToken = reg.json["token"];

    const { daemon, stop } = startLocalRunner(
      ROOT,
      [runner, "--token", runnerToken, "--cwd", runnerDir],
      {
        ...process.env,
        CLOUD_AGENTS_URL: workerUrl,
        PATH: `${runnerDir}:${process.env["PATH"]}`,
        RUNNER_NODE: process.execPath,
      },
    );

    const daemonLogs: Array<string> = [];
    daemon.stdout?.on("data", (chunk: Buffer) => daemonLogs.push(chunk.toString("utf8")));
    daemon.stderr?.on("data", (chunk: Buffer) => daemonLogs.push(chunk.toString("utf8")));

    try {
      // Wait for runner to report online in Control.
      const onlineDeadline = Date.now() + 20_000;
      let online = false;
      while (Date.now() < onlineDeadline) {
        const list = await api("GET", "/runners");
        const rows = Array.isArray(list.json) ? list.json.filter(isJsonObject) : [];
        const match = rows.find((r) => r["id"] === runner && r["online"] === true);
        if (match !== undefined) {
          online = true;
          break;
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 500);
        });
      }
      if (!online) {
        throw new Error(`Runner did not come online. Logs:\n${daemonLogs.join("")}`);
      }
      expect(online).toBe(true);

      const start = await api("POST", "/agents", {
        name: "e2e-runner-agent",
        ...QUICK,
        target: `runner:${runner}`,
        cwd: runnerDir,
        task: 'Use the read tool in parallel on seed.txt and square.png in your working directory. Write "ack:" followed by the text from seed.txt to output.txt. Reply with the exact text from seed.txt and the colour of the square.',
      });
      expect(start.status).toBe(201);
      if (
        !isJsonObject(start.json) ||
        typeof start.json["id"] !== "string" ||
        typeof start.json["operationId"] !== "string"
      ) {
        throw new Error(`Unexpected runner agent start: ${JSON.stringify(start.json)}`);
      }
      const agentId = start.json["id"];

      let settled: { status: string; text?: string } | undefined;
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        const wait = await api(
          "GET",
          `/agents/${agentId}/wait/${encodeURIComponent(start.json["operationId"])}?timeout=25000`,
        );
        if (wait.status === 202) {
          continue;
        }
        expect(wait.status).toBe(200);
        if (isJsonObject(wait.json) && typeof wait.json["status"] === "string") {
          settled = {
            status: wait.json["status"],
            text: typeof wait.json["text"] === "string" ? wait.json["text"] : undefined,
          };
          break;
        }
      }
      expect(settled?.status).toBe("done");
      expect(
        settled?.text?.includes(marker),
        `Expected marker ${marker} in reply: ${settled?.text ?? "(empty)"}\nDaemon logs:\n${daemonLogs.join("")}`,
      ).toBe(true);
      expect(settled?.text).toMatch(/blue/i);
      const batches = readFileSync(join(runnerDir, "reader-ran"), "utf8");
      expect(batches).toContain("seed.txt");
      expect(batches).toContain("square.png");
      expect(await resultsOf(agentId)).toContain("[image]");
      expect(readFileSync(join(runnerDir, "output.txt"), "utf8")).toMatch(
        new RegExp(`ack:\\s*${marker}`),
      );

      // Revoking the runner marks it revoked and severs the WebSocket.
      expect((await api("DELETE", `/runners/${runner}`)).status).toBe(200);
    } finally {
      await stop();
      rmSync(runnerDir, { recursive: true, force: true });
    }
  });

  it(
    "starts a lasting command and a scheduled script for a deploy to interrupt",
    { tags: "redeploy" },
    async ({ expect }) => {
      await prepared(expect);
    },
  );

  // Cloudflare updates each Durable Object at a different time. A deploy can still cut off another test's
  // WebSocket handshake after the command's object has already resumed on the new code.
  it(
    "finishes the work a deploy interrupts, and keeps a terminal's shell for the next connection",
    { tags: "redeploy", concurrent: false },
    async ({ expect }) => {
      const { command, commandToken, script, scriptToken } = await prepared(expect);
      expect(await resultsOf(command)).not.toContain("lasted:");
      const shellAgent = await leaveShell(expect);
      phase("redeploying");
      revision = deploy(resolveCloudflareToken(), {
        E2E_TIME_ZONE:
          process.env["CLOUD_AGENTS_TIME_ZONE"] === "Europe/Paris" ? "UTC" : "Europe/Paris",
      });
      phase("redeployed");
      const output = await vi.waitUntil(async () => {
        const result = await resultsOf(command);
        return result.includes(`lasted:${commandToken}`) ? result : undefined;
      }, resumeWait);
      phase("the command lasted");
      const kept = findShell(shellAgent, expect);
      kept.catch(() => {});
      const followers = [...output.matchAll(/follower:(\d+)/g)].map((match) => match[1]);
      expect(output).toContain(`started:${commandToken}`);
      expect(followers).toHaveLength(2);
      expect(followers[0]).not.toBe(followers[1]);
      for (const [agent, token] of [
        [command, commandToken],
        [script, scriptToken],
      ] as const) {
        const shell = await terminal(agent, expect);
        try {
          await shell.see('{"type":"live"}');
          shell.type("touch /tmp/resumed && echo shell-''resumed:$token; exit\r");
          await shell.see("shell-resumed:");
          expect(shell.output()).toContain(`started:${token}`);
          expect(shell.output()).toContain(`shell-resumed:${token}`);
        } finally {
          shell.close();
        }
      }
      phase("both shells resumed");
      await vi.waitUntil(
        async () =>
          (await transcript(script)).some(
            (entry) =>
              entry["role"] !== "tool call" &&
              entry["role"] !== "user" &&
              String(entry["text"]).includes(`which printed:\n\nscript-lasted:${scriptToken}`),
          ),
        resumeWait,
      );
      const entries = (await Promise.all([transcript(command), transcript(script)])).flat();
      expect(entries.filter((entry) => entry["role"] === "tool error")).toEqual([]);
      phase("the script lasted");
      await kept;
    },
  );
});
