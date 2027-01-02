import { createHash } from "node:crypto";
import { formatSandboxReport } from "./sandbox-report";
import type { ReportWindow } from "./sandbox-report-tool";
import { startAgent } from "./start-agent";
import { onOneLine } from "./clip";
import { needsFullImage, trialArm } from "./sandbox-trial";
import { trialMeters } from "./trial-meters";
import type { TrialMeterRequest } from "./trial-meters";
import { ensureE2bTemplate } from "./e2b-templates";
import type { E2bAccess } from "./e2b-api";
import {
  E2B_NO_KEY,
  E2B_UNSUPPORTED,
  SAILBOX_NO_KEY,
  SAILBOX_UNSUPPORTED,
} from "./sandbox-provider";
import type { SandboxProvider, SandboxProviderSettings } from "./sandbox-provider";
import type { ChromeProfile } from "./chrome-profile";
import { profileKey } from "./chrome-profile";
import { archiveSize, profileArchive, profilesEnabled, PROFILES_DISABLED } from "./profile-archive";
import { fetchInstructions } from "./instructions";
import type { Instructions } from "./instructions";
import { DurableObject, exports } from "cloudflare:workers";
import { createModels, InMemoryCredentialStore, InMemoryModelsStore } from "@earendil-works/pi-ai";
import type {
  AuthInteraction,
  Credential,
  CredentialStore,
  ModelsStore,
  ModelsStoreEntry,
  Provider,
} from "@earendil-works/pi-ai";
import { registerLazyOAuthFlows } from "@earendil-works/pi-ai/lazy-oauth";
import { Lifecycle } from "agents/lifecycle";
import type { DurableObjectCapability, WSMessage } from "agents/lifecycle";
import { compactTask } from "../clients/pi-roam/shared/task-preview.ts";
import { listOrder } from "../clients/pi-roam/shared/list-update.ts";
import { matching } from "../clients/pi-roam/shared/agent-groups.ts";
import { awaitedBy } from "../clients/pi-roam/shared/awaited.ts";
import { countNeeding } from "../clients/pi-roam/shared/needs-owner.ts";
import { isOwnWork } from "../clients/pi-roam/shared/schedule-label.ts";
import { isRunnerWatch } from "../clients/pi-roam/shared/watch-label.ts";
import { parseSharing } from "./sharing";
import type { Sharing } from "./sharing";
import { AgentProjects } from "./agent-projects";
import type { AgentProject, ProjectChange } from "./agent-projects";
import { GivenOnce } from "./given-once";
import { isOnceName } from "./fill-ask";
import type { Given } from "./fill-ask";
import { ImageCooling } from "./image-cooling";
import { ImagePacking } from "./image-packing";
import { ApprovalAlertJobs } from "./approval-alert-jobs";
import type { ApprovalNotice } from "./approval-alert";
import {
  ApprovalConflict,
  approvalOutcomeOf,
  approvalPhaseOf,
  approvalToDecide,
  changesOn,
  onlyCall,
  viewOf,
  WHOLE_KEY,
} from "./approvals";
import type {
  ApprovalAsk,
  ApprovalDecision,
  ApprovalOutcome,
  ApprovalRecord,
  AskingCall,
  ApprovedCall,
} from "./approvals";
import { readMailEdit } from "./mail-edit";
import type { MailEdit } from "./mail-edit";
import { controlOwnerFromName, generateBearerToken, hashToken } from "./auth";
import { CONNECTORS, Connectors, connectorById } from "./connectors";
import { APPS, accountName, serviceName } from "./connector-directory";
import {
  connectionFailure,
  describeAccess,
  gate,
  isGmail,
  mailSend,
  parseAddedConnector,
  readOwnApp,
} from "./connector-policy";
import type { ConnectResult, ConnectorStatusRow, Gate, OwnApp } from "./connector-policy";
import type { ConnectionProblem } from "./connection-problems";
import type { SenderSetup } from "./gmail-sender";
import { GmailSenders } from "./gmail-senders";
import type { CatalogTool, Connector } from "./connectors";
import { forgetDraftFiles } from "./draft-files";
import type { EgressLogEntry } from "./egress-policy";
import { formatError, isJsonObject, parseStoredCredential, parseJsonObject } from "./parse";
import { GitHubWatches } from "./github-watches";
import { JobWatches } from "./job-watches";
import { detailsText, shownDetails } from "./details";
import type { ShownDetails } from "./details";
import { ListChanges } from "./list-changes";
import { listDigest, PublishedList } from "./published-list";
import { sessionAgent } from "./session-agents";
import { SessionQueries } from "./session-queries";
import type { KeptSaying } from "./say";
import { SayingStore } from "./saying-store";
import { DetailsStore } from "./details-store";
import type { ConnectAsk } from "./connect-ask";
import type { Kept, KeepIn, Purpose } from "./keep-secret";
import { KeepTickets } from "./keep-tickets";
import { SecretStore } from "./secret-store";
import { settingsPage, signInAnswer } from "./sign-in-page";
import type { AskedBy, SignInNews, SignInStart } from "./sign-in-view";
import {
  describeUse,
  isBlockedKeepSecretName,
  isSameRepo,
  isSameUse,
  secretExports,
  secretHeaders,
  secretHosts,
  uniqueRepos,
} from "./secrets";
import type { RequestHeader, SecretChange, SecretSummary } from "./secrets";
import { withoutTyped } from "./typed-secrets";
import type { CardPart, ToType, TypedSecret } from "./typed-secrets";
import type { PortalRow } from "./portals";
import { GitHubCopies } from "./github-copies";
import { askGitHub, listRepositories, openProject, parseRepo, resolveRepository } from "./project";
import type { AskGitHub, Project } from "./project";
import { attentionOf } from "./outcome";
import { LandingBook } from "./landing";
import type { BranchHead } from "./landing";
import { Landings } from "./landings";
import { fleetText } from "./fleet";
import type { ForAgent } from "./fleet";
import { quietFamilies } from "./quiet";
import type { Ask } from "./asks";
import { addedSince, archiveEnds } from "./archive";
import {
  markPageStartsByRequestId,
  PAGE_STARTS_MARKED,
  helpersWithOldBackups,
  isHelperWithOldBackups,
  withEarlierBackups,
  withOldBackups,
  writeAsked,
  writeLater,
  writeReport,
  writeRestored,
  writeSeen,
  writeSeenBelow,
  writeStep,
} from "./agent-rows";
import { EgressLog } from "./egress-rows";
import {
  agentPage,
  deliverToOwner,
  slackPerson,
  tellOwner,
  transientSlackError,
} from "./owner-message";
import type { Notified } from "./owner-message";
import type { Delivery } from "./owner-message";
import { projectImageKey } from "./project-image";
import { ProjectImageStore } from "./project-images";
import type { KeptProjectImage, ProjectImages } from "./project-images";
import { makePushKeys, pushedBy, pushedWords, pushRequest } from "./web-push";
import type { PushDevice, Pushed, PushKeys } from "./web-push";
import { VISITS_SQL, visitsParameters, visitsText } from "./site-visits";
import type { VisitRow, VisitsQuery } from "./site-visits";
import { chatGptUsage } from "./chatgpt-usage";
import { claudeUsage } from "./claude-usage";
import { grokUsage } from "./grok-usage";
import { openCodeGoUsage } from "./opencode-usage";
import { radiusUsage } from "./radius-usage";
import { limitsLeft, mayHavePlan, withModelLimits } from "./plan-limits";
import type { Limits, PlanLimits } from "./plan-limits";
import { costByDay, UsageLedger } from "./usage";
import type { UsageReport } from "./usage";
import { apiPriced } from "./antigravity/prices";
import { SailboxLedger } from "./sailbox-costs";
import { sailboxAppId } from "./sailbox-api";
import { daysOf } from "./bills";
import type { Billed, Bills, CostProject, PlanPrice } from "./bills";
import { CloudflareLedger, investigationTask } from "./cloudflare-costs";
import type { ReadCloudflare } from "./cloudflare-resources";
import { sourceName } from "./cost-sources";
import type { CostSource, SourceHome } from "./cost-sources";
import { lookFor, MissLedger, sentIn, sumOfMisses } from "./cache-misses";
import { hitTask, hitText } from "./miss-task";
import { USUAL_ALERTS, USUAL_CACHE_ALERTS, USUAL_SLEEP, USUAL_WARMTH } from "./cost-settings";
import { renewalsThatPay, turnsKind, warmRules } from "./keep-warm";
import type { Rests } from "./keep-warm";
import type { CostSettings } from "./cost-settings";
import { GitHubLedger } from "./github-costs";
import type { Push } from "./pushes";
import type { AnalyticsQuery } from "./cloudflare-costs";
import type { JsonObject } from "@earendil-works/pi-durable";
import { failuresPath, failuresText } from "./worker-failures";
import type { FailuresQuery } from "./worker-failures";
import type { WorkerIssue } from "./worker-watch";
import { RunnerWatches } from "./runner-watches";
import { WorkerWatches } from "./worker-watches";
import type { Watch } from "./github-watches";
import type { Schedule } from "./schedule";
import type { GitHubNews, WatchTarget } from "./github-watch";
import { collectDescendants, isAgentBusy } from "./protocol";
import type { SentFile } from "./changes";
import { UI_VIEW_TYPES } from "./ui-views";
import {
  ANTIGRAVITY,
  END_SIGN_IN,
  finishSignIn,
  signInMachine,
  signInToAntigravity,
  SignInTickets,
  usesAntigravity,
} from "./antigravity/sign-in";
import { printedModels } from "./antigravity/models";
import type { PlanModels } from "./antigravity/models";
import { CA, ENVIRONMENT_HOST } from "./sandbox";
import { earlierSizes, legacySize, rememberedSize, rememberSize } from "./sandbox-size";
import type { SizeChoice, SizeSample } from "./sandbox-size";
import { Logins } from "./logins";
import type { LoginStep } from "./logins";
import {
  customSignIn,
  DEFAULT_MODEL,
  DEFAULT_THINKING,
  defaultModelOf,
  modelOptions,
  modelProviders,
  signIns,
} from "./models";
import type { SignInRow } from "./models";
import { customProvider, withOwn } from "./own-providers";
import type { CustomProvider, OwnProviders } from "./own-providers";
import { namedToMeta } from "./meta-fetch";
import type {
  CredentialSummary,
  FileRef,
  AgentFleetReport,
  AgentRecord,
  AgentRunState,
  FileRecord,
  ModelOption,
  RepositoryOption,
} from "./protocol";
import { networkReset } from "./network-reset";
import type { NetworkReset } from "./network-reset";
import { isHeaderValue } from "./content-type";
import { forwardingRunners, runnerDoName } from "./runner-protocol";
import { LentLogins, proxyAddress } from "./model-proxy";
import type { LentUse } from "./model-proxy";
import { isServiceRepo, putTestLogin } from "./test-copy";
import type { LendResult, TestCopy } from "./test-copy";
import type { NetworkRoute, RunnerPresenceUpdate, RunnerRecord } from "./runner-protocol";
import {
  buildAlertBlocks,
  buildApprovalBlocks,
  chunkSlackText,
  slackEscape,
  slackPostMessage,
} from "./slack";
import type { SlackBlock, SlackPostResult, SlackWriter } from "./slack";
import { SlackCards } from "./slack-cards";
import type { SlackCall } from "./slack-card-store";
import { objectName } from "./object-name.ts";
import { REVISION } from "./revision";

registerLazyOAuthFlows();
globalThis.fetch = namedToMeta(globalThis.fetch);

const jobThread = (channel: string, ts: string) => `slack-job:${JSON.stringify([channel, ts])}`;

export type { ApprovalDecision };

export type DecidedApproval = {
  decision: ApprovalDecision;
  agentId: string;
  taskId: string;
  key: string;
  tool: string;
  argumentsJson: string;
  draftJson?: string;
};

export type { AgentFleetReport, AgentRecord, AgentRunState, CredentialSummary, FileRecord };

function credentialSummary(
  provider: string,
  credential: Credential,
  updatedAt: number,
): CredentialSummary {
  return {
    provider,
    type: credential.type,
    updatedAt,
    ...(credential.type === "oauth" && { expires: credential.expires }),
  };
}

export const NO_PARENT_AGENT = "no such parent agent";

export type SpawnAgentInput = {
  id?: string;
  owner: string;
  requester: string;
  parentId?: string;
  requestId?: string;
  startedIn?: "page";
  name: string;
  task: string;
  model: string;
  target?: string;
  sandboxProvider?: SandboxProvider;
  cwd?: string;
  allowedDomains?: Array<string>;
  repo?: string;
  profile?: ChromeProfile;
  network?: NetworkRoute;
  /** Default: running, as a new agent starts on its task. */
  status?: AgentRunState;
  /** For an agent no other started, which goes where that one is. Default: its repository's project. */
  project?: string;
  /** For an agent no other started, which is shared as that one is. Default: as its project says. */
  sharing?: Sharing;
  /** How it is shared when neither `sharing` nor its project says. Default: private. */
  workspaceSharing?: Sharing;
};

export type RegisteredRunnerResult = {
  runner: RunnerRecord;
  token: string;
};

/** An account API token that can only read Cloudflare's analytics ("Account Analytics Read"). */
const CLOUDFLARE_KEY = "cloudflare-analytics";
/** A fine-grained GitHub token that can only read the owner's plan ("Plan: Read"). */
const GITHUB_BILLING_KEY = "github-billing";
/** The login that agents deploy with, which can list the account's Workers. */
const CLOUDFLARE_LOGIN = "cloudflare-deploy";
const COSTS_STALE_MS = {
  // agent-default (not a user rule): 2026-12-26 — how old Cloudflare's and GitHub's figures may be when the Cost page opens.
  looked: 15 * 60_000,
  // agent-default (not a user rule): 2026-12-26 — how often they are read while agents work, so no day is missed.
  quiet: 6 * 3_600_000,
};
const isOlder = (at: number | undefined, than: number): boolean =>
  at === undefined || Date.now() - at >= than;
// agent-default (not a user rule): 2026-12-26 — a day's costs are judged once Cloudflare has had this long after it to count them.
const CLOUDFLARE_COUNTED_MS = 30 * 3_600_000;
// agent-default (not a user rule): 2026-12-26 — costs that stay high without jumping are told again after this long.
const CLOUDFLARE_DEAR_AGAIN_MS = 7 * 86_400_000;
// agent-default (not a user rule): 2027-01-01 — how often the cache hit rates of the day are looked at while agents work.
const HIT_CHECK_MS = 60_000;
// agent-default (not a user rule): 2027-01-01 — how long what was learned of agents' pauses holds.
const RESTS_KEPT_MS = 86_400_000;
// agent-default (not a user rule): 2027-01-01 — what a renewal costs of what it saves with DEFAULT_MODEL, for the rules shown on the page.
const RENEWAL_SHARE = 0.2 / 7.8;
type KeptRests = { at: number; rests: Rests };

const providerOf = ({ model }: { model: string }): string => model.split("/")[0] ?? "";
// agent-default (not a user rule): 2026-12-26 — agents and jobs named to the agent that looks into a jump.
const CLOUDFLARE_DEAREST = 5;
// agent-default (not a user rule): 2026-12-26 — how long one question to Cloudflare's analytics may take.
const CLOUDFLARE_TIMEOUT_MS = 20_000;

async function askCloudflare(key: string, query: AnalyticsQuery): Promise<JsonObject> {
  const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(query),
    signal: AbortSignal.timeout(CLOUDFLARE_TIMEOUT_MS),
  });
  const body = await response.text();
  try {
    return parseJsonObject(body);
  } catch {
    throw new Error(`Cloudflare answered ${response.status}: ${body.slice(0, 200)}`);
  }
}

async function readCloudflareApi(token: string, account: string, path: string) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/${path}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(CLOUDFLARE_TIMEOUT_MS),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Cloudflare answered ${response.status} to ${path}: ${body.slice(0, 200)}`);
  }
  const { result = null, result_info: info } = parseJsonObject(body);
  const total = isJsonObject(info) ? info["total_count"] : undefined;
  return { result, total: typeof total === "number" ? total : undefined };
}

/** Whether what is used of the provider belongs to a subscription, rather than being billed by use. */
const isPlan = ({ provider, subscription, signedIn }: SignInRow): boolean =>
  signedIn !== undefined &&
  mayHavePlan(provider, signedIn.type) &&
  (signedIn.type !== "oauth" || subscription !== undefined);

/** Where the models that a provider listed are kept, by its id. */
const CATALOGUE = "catalogue:";
const PINS_ORDERED = "pinsOrdered";
// agent-default (not a user rule): 2026-12-27 — how old a provider's list of models may get before it is asked again.
const CATALOGUE_STALE_MS = 60 * 60 * 1000;
// agent-default (not a user rule): 2026-12-27 — how long a provider may take to list its models.
const CATALOGUE_MS = 15_000;

export type SpawnAgentResult = {
  record: AgentRecord;
  created: boolean;
  usesSandboxSettings: boolean;
};

/** All that a device hears once its sign-in has ended. */
const SIGNED_OUT_PUSH = {
  title: "Agents",
  body: "An agent has something for you. Sign in to see it.",
  url: "/",
  tag: "signed-out",
};

// agent-default (not a user rule): 2026-12-26 — how long a push service gets to answer.
const PUSH_TIMEOUT_MS = 10_000;
// agent-default (not a user rule): 2026-12-27 — how often listing agents checks for multi-day quiet agents to archive.
const QUIET_CHECK_MS = 60_000;

/** The providers that say what is left of a subscription when asked. The others only say it with an agent's answers. */
const USAGE_READERS = {
  anthropic: claudeUsage,
  "openai-codex": chatGptUsage,
  "opencode-go": openCodeGoUsage,
  radius: radiusUsage,
  xai: grokUsage,
};
type Asked = keyof typeof USAGE_READERS;
const ASKED: ReadonlyArray<Asked> = ["anthropic", "openai-codex", "opencode-go", "radius", "xai"];
/** Asked even when agents just heard of the plan, for the limits of single models. */
const HAS_MODEL_LIMITS: ReadonlySet<Asked> = new Set(["anthropic"]);
// agent-default (not a user rule): 2026-12-28 — how old what a provider said of its plan may get.
const PLAN_LIMITS_MS = 5 * 60_000;
// agent-default (not a user rule): 2026-12-29 — how long a page waits for what a provider says of its plan. A later answer is there when it next reads.
const PLAN_WAIT_MS = 2000;
// agent-default (not a user rule): 2027-01-01 — how long a cached GitHub repository list is served without a background refresh.
const REPOSITORIES_TTL_MS = 10 * 60_000;

const draftsDigest = (map: Record<string, string>): string => {
  const entries = Object.entries(map).toSorted(([a], [b]) => a.localeCompare(b));
  return entries.length === 0
    ? "-"
    : createHash("sha256").update(JSON.stringify(entries)).digest("base64url");
};

/**
 * Per-owner control plane holding that owner's credentials, OAuth grants, agent registry, approvals,
 * R2 file index, Slack thread bindings, and sandbox egress logs.
 */
// agent-default (not a user rule): 2027-01-01 — concurrent agent backup cleanup passes.
async function runBackupPool(
  ids: ReadonlyArray<string>,
  run: (id: string) => Promise<void>,
): Promise<void> {
  const queue = [...ids];
  await Promise.all(
    Array.from({ length: Math.min(6, queue.length) }, async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        await run(id);
      }
    }),
  );
}

const LIST_WS_EXPIRED_CODE = 4401;

type ListSocketAttachment = {
  kind: "list";
  owner: string;
  sessionId?: string;
  expiresAt?: number;
};

function readListSocketAttachment(ws: WebSocket): ListSocketAttachment | undefined {
  const value: unknown = ws.deserializeAttachment();
  if (typeof value !== "object" || value === null || !("kind" in value) || value.kind !== "list") {
    return undefined;
  }
  if (!("owner" in value) || typeof value.owner !== "string") {
    return undefined;
  }
  const sessionId =
    "sessionId" in value && typeof value.sessionId === "string" ? value.sessionId : undefined;
  const expiresAt =
    "expiresAt" in value && typeof value.expiresAt === "number" && Number.isFinite(value.expiresAt)
      ? value.expiresAt
      : undefined;
  return {
    kind: "list",
    owner: value.owner,
    ...(sessionId !== undefined && { sessionId }),
    ...(expiresAt !== undefined && { expiresAt }),
  };
}

function parseExpiresAt(raw: string | null): number | undefined {
  if (raw === null || !/^\d+$/.test(raw)) {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function closeSocketQuietly(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
  } catch {
    // Workerd throws when closing a socket that is already closing or closed.
  }
}

export class ListEventsCapability implements DurableObjectCapability {
  readonly #accept: (ws: WebSocket, tags: Array<string>) => void;
  readonly #getSockets: (tag?: string) => ReadonlyArray<WebSocket>;
  readonly #getOwner: () => string;
  #pokeScheduled = false;

  constructor(options: {
    accept: (ws: WebSocket, tags: Array<string>) => void;
    getSockets: (tag?: string) => ReadonlyArray<WebSocket>;
    getOwner: () => string;
  }) {
    this.#accept = options.accept;
    this.#getSockets = options.getSockets;
    this.#getOwner = options.getOwner;
  }

  onWebSocketUpgrade({
    request,
  }: Parameters<NonNullable<DurableObjectCapability["onWebSocketUpgrade"]>>[0]):
    | Response
    | undefined {
    if (new URL(request.url).pathname !== "/list-events") {
      return undefined;
    }
    const expectedOwner = this.#getOwner();
    const ownerHeader = request.headers.get("x-owner");
    if (ownerHeader !== null && ownerHeader !== expectedOwner) {
      return new Response("forbidden", { status: 403 });
    }
    const owner = ownerHeader ?? expectedOwner;
    const rawSessionId = request.headers.get("x-web-session-id");
    const sessionId = rawSessionId !== null && rawSessionId !== "" ? rawSessionId : undefined;
    const expiresAt = parseExpiresAt(request.headers.get("x-session-expires-at"));
    if (expiresAt !== undefined && expiresAt <= Date.now()) {
      return new Response("session expired", { status: 401 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const tags = [
      "list",
      `owner:${owner}`,
      ...(sessionId !== undefined ? [`session:${sessionId}`] : []),
    ];
    const attachment: ListSocketAttachment = {
      kind: "list",
      owner,
      ...(sessionId !== undefined && { sessionId }),
      ...(expiresAt !== undefined && { expiresAt }),
    };
    this.#accept(server, tags);
    server.serializeAttachment(attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  onWebSocketMessage(ws: WebSocket, message: WSMessage): boolean {
    const attachment = readListSocketAttachment(ws);
    if (attachment === undefined) {
      return false;
    }
    if (attachment.expiresAt !== undefined && attachment.expiresAt <= Date.now()) {
      closeSocketQuietly(ws, LIST_WS_EXPIRED_CODE, "session expired");
      return true;
    }
    if (message === "ping") {
      try {
        ws.send("pong");
      } catch {
        // Workerd throws when sending to a dying socket.
      }
    }
    return true;
  }

  onWebSocketClose(ws: WebSocket, code: number, reason: string): boolean {
    if (readListSocketAttachment(ws) === undefined) {
      return false;
    }
    closeSocketQuietly(ws, code, reason);
    return true;
  }

  onWebSocketError(ws: WebSocket): boolean {
    if (readListSocketAttachment(ws) === undefined) {
      return false;
    }
    closeSocketQuietly(ws, 1011, "socket error");
    return true;
  }

  poke(): void {
    if (this.#pokeScheduled) {
      return;
    }
    this.#pokeScheduled = true;
    queueMicrotask(() => {
      this.#pokeScheduled = false;
      this.#flushPoke();
    });
  }

  revokeSession(sessionId?: string): void {
    const sockets =
      sessionId === undefined ? this.#getSockets("list") : this.#getSockets(`session:${sessionId}`);
    for (const ws of sockets) {
      const attachment = readListSocketAttachment(ws);
      if (attachment === undefined) {
        continue;
      }
      if (sessionId === undefined && attachment.sessionId === undefined) {
        continue;
      }
      if (sessionId !== undefined && attachment.sessionId !== sessionId) {
        continue;
      }
      closeSocketQuietly(ws, LIST_WS_EXPIRED_CODE, "session revoked");
    }
  }

  #flushPoke(): void {
    const sockets = this.#getSockets("list");
    if (sockets.length === 0) {
      return;
    }
    const now = Date.now();
    const expectedOwner = this.#getOwner();
    for (const ws of sockets) {
      const attachment = readListSocketAttachment(ws);
      if (attachment === undefined || attachment.owner !== expectedOwner) {
        continue;
      }
      if (attachment.expiresAt !== undefined && attachment.expiresAt <= now) {
        closeSocketQuietly(ws, LIST_WS_EXPIRED_CODE, "session expired");
        continue;
      }
      try {
        ws.send("1");
      } catch {
        // Workerd throws when sending to a dying socket; continue poking the rest.
      }
    }
  }
}

export class Control extends DurableObject<Env> {
  readonly #askedLimits = new Map<string, { at: number }>();
  readonly #unreadLimits = new Set<string>();
  readonly #refreshingRepositories = new Map<string, Promise<Array<RepositoryOption>>>();
  /** When each provider was last asked to list its models. */
  readonly #askedForModels = new Map<string, number>();
  #locks = new Map<string, Promise<unknown>>();
  readonly #listChanges = new ListChanges();
  readonly #detailsChanged = new Set<string>();
  #listed: { owner: string; cursor: string; rows: Map<string, AgentRecord> } | undefined;
  #pending: Array<ApprovalRecord> | undefined;
  #pendingRevision = "-";
  #drafts: { owner: string; map: Record<string, string>; revision: string } | undefined;
  readonly #published = new PublishedList("own");
  readonly #sharedChanges = new PublishedList("shared");
  #sharedCursor: string | undefined;
  readonly #sharedRows = new Map<string, AgentRecord>();
  readonly #sessionQueries = new SessionQueries();
  #quietCheckedAt = 0;
  #isDeletingBackups = false;
  readonly connectors: Connectors;
  readonly listEvents: ListEventsCapability;
  readonly lifecycle: Lifecycle<Env>;
  readonly #senders: GmailSenders;
  readonly #watches: GitHubWatches;
  readonly #landings: Landings;
  readonly #runnerWatches: RunnerWatches;
  readonly #workerWatches: WorkerWatches;
  readonly #jobWatches: JobWatches;
  readonly #approvalAlerts: ApprovalAlertJobs;
  readonly #slackCards: SlackCards;
  readonly #imagePacking: ImagePacking;
  readonly #imageCooling: ImageCooling;
  readonly #givenOnce: GivenOnce;
  readonly #secrets: SecretStore;
  readonly #keepTickets: KeepTickets;
  readonly #lentLogins: LentLogins;
  readonly #details: DetailsStore;
  readonly #sayings: SayingStore;
  readonly #projectImages: ProjectImageStore;
  readonly #usage: UsageLedger;
  readonly #misses: MissLedger;
  #nextHitCheck = 0;
  #readingRests: Promise<Rests> | undefined;
  readonly #egressLog: EgressLog;
  readonly #logins = new Map<string, Logins>();
  readonly #signInTickets = new SignInTickets();
  readonly #projects: AgentProjects;
  #sailboxLedger?: SailboxLedger;
  readonly #cloudflare: CloudflareLedger;
  #readingCloudflare: Promise<void> | undefined;
  #cfSpentCache: { key: string; map: Map<string, number> } | undefined;
  readonly #github: GitHubLedger;
  readonly #githubCopies = new GitHubCopies();
  #readingGitHub: Promise<void> | undefined;
  #nextCostCheck = 0;

  /** The build this object runs, which may lag behind the Worker's for a while after a deploy. */
  revision(): string {
    return REVISION;
  }
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    objectName(ctx);
    this.#secrets = new SecretStore(ctx.storage.sql);
    this.#keepTickets = new KeepTickets(ctx.storage.sql);
    this.#lentLogins = new LentLogins(ctx.storage.sql);
    this.#details = new DetailsStore(ctx.storage.sql);
    this.#sayings = new SayingStore(ctx.storage.sql);
    this.#projectImages = new ProjectImageStore(ctx.storage.sql);
    this.#projects = new AgentProjects(ctx.storage.sql);
    this.connectors = new Connectors(
      ctx.storage,
      () => this.#origin(),
      (connector) => this.#ownApp(connector),
      () => this.connectorList(),
    );
    const existing = ctx.storage.kv.get<number>("usageSince");
    const since = existing ?? Date.now();
    if (existing === undefined) {
      ctx.storage.kv.put("usageSince", since);
    }
    this.#egressLog = new EgressLog(ctx.storage.sql);
    this.#usage = new UsageLedger(ctx.storage.sql, since, env.TIME_ZONE);
    this.#misses = new MissLedger(ctx.storage.sql);
    if (ctx.storage.kv.get<number>("missesSince") === undefined) {
      ctx.storage.kv.put("missesSince", Date.now());
    }
    this.#cloudflare = new CloudflareLedger(ctx.storage.sql);
    this.#github = new GitHubLedger(ctx.storage.sql);
    const detailsChanged = (id: string) => {
      this.#detailsChanged.add(id);
      this.#noteListChange(id);
    };
    this.#watches = new GitHubWatches(
      ctx.storage.sql,
      (repo) => this.#githubTokenFor(repo),
      () => `${env.WORKER_ORIGIN}/github/events/${encodeURIComponent(this.#owner())}`,
      (repo, number, closure) => this.#landings.closed(repo, number, closure),
      (agentId, id, text) => exports.Agent.getByName(agentId).hear("GitHub", id, text),
      detailsChanged,
    );
    this.#landings = new Landings(
      new LandingBook(
        ctx.storage.sql,
        () => {
          const token = this.secret(this.#owner(), "github");
          return token === undefined ? undefined : askGitHub(token, this.#githubCopies);
        },
        (agentId) =>
          ctx.storage.sql
            .exec("SELECT 1 FROM agents WHERE id = ? AND archived_at IS NOT NULL", agentId)
            .toArray().length > 0,
        detailsChanged,
      ),
    );
    this.#runnerWatches = new RunnerWatches(
      ctx.storage.sql,
      (runner) => exports.Runner.getByName(runnerDoName(this.#owner(), runner)).isSteady(),
      (agentId, id, text) => exports.Agent.getByName(agentId).hear("Runner", id, text),
      detailsChanged,
    );
    this.#workerWatches = new WorkerWatches(
      ctx.storage.sql,
      (agentId, id, text) => exports.Agent.getByName(agentId).hear("Cloudflare", id, text),
      detailsChanged,
    );
    this.#senders = new GmailSenders({
      kv: ctx.storage.kv,
      read: (connector) => this.secret(this.#owner(), senderKey(connector)),
      write: (connector, key) =>
        this.#write(this.#owner(), senderKey(connector), { type: "api_key", key }),
      forget: (connector) => this.deleteCredential(this.#owner(), senderKey(connector)),
      apps: {
        read: (connector) => parseOwnApp(this.secret(this.#owner(), senderAppKey(connector))),
        forget: (connector) => this.deleteCredential(this.#owner(), senderAppKey(connector)),
      },
      accountOf: (connector) => this.#gmailAddress(connector),
      tell: (by, news) => this.#tellSignIn(by, news),
      callbackUrl: () => this.connectors.callbackUrl(),
      settings: settingsPage(env.DOMAIN),
      locked: (key, work) => this.#locked(key, work),
    });
    this.connectors.mcp.configureOAuthCallback({
      customHandler: (result) => {
        const { serverId, authSuccess, authError } = result;
        const by = this.ctx.storage.kv.get<AskedBy>(`connectorAsked:${serverId}`);
        if (by !== undefined && serverId !== undefined) {
          this.ctx.waitUntil(
            this.#tellConnected(serverId, by, authSuccess ? undefined : (authError ?? "")),
          );
        }
        const settings = this.ctx.storage.kv.get<string>(`connectorReturn:${serverId}`);
        if (authSuccess && settings !== undefined) {
          this.ctx.storage.kv.delete(`connectorReturn:${serverId}`);
          return new Response(null, { status: 303, headers: { location: settings } });
        }
        const connector = serverId === undefined ? undefined : this.connector(serverId);
        const name = connector === undefined ? "The service" : accountName(connector);
        return signInAnswer({
          worked: authSuccess,
          title: authSuccess ? `${name} is connected` : `${name} isn’t connected`,
          detail: authSuccess
            ? by === undefined
              ? "New agents can use it."
              : "The agent that asked for it has been notified."
            : connectionFailure(authError, "oauth").error,
          settings: settingsPage(env.DOMAIN),
          isOver: settings === undefined,
        });
      },
    });
    this.#jobWatches = new JobWatches({
      storage: ctx.storage,
      read: async (name, cursor) =>
        ctx.storage.sql.exec("SELECT 1 FROM jobs WHERE name = ?", name).toArray().length > 0
          ? exports.Job.getByName(`${this.#owner()}:${name}`).review(cursor)
          : undefined,
      send: async (text, signal, active) => {
        const delivery = await this.#messageInSlack({ signal, active }, text);
        if (delivery.kind !== "delivered" && active()) {
          throw new Error(delivery.why);
        }
      },
      report: (job, complete) => {
        const event = complete ? "job_watch_ok" : "job_watch_incomplete";
        // oxlint-disable-next-line no-console -- Cloudflare Monitors count these events independently of the Worker.
        console.log(JSON.stringify({ event, owner: this.#owner(), job }));
      },
    });
    this.#approvalAlerts = new ApprovalAlertJobs(ctx.storage.sql, (notice) => this.#notify(notice));
    this.#slackCards = new SlackCards(
      ctx.storage.sql,
      (call) => this.slackApprovalWriters(call),
      () => this.#resolveSlackBotToken(this.#owner()),
      (work) => ctx.waitUntil(work),
    );
    this.#imageCooling = new ImageCooling(ctx.storage.sql, ctx.storage.kv, {
      cool: (agentId, all) => exports.Agent.getByName(agentId).coolImages(all),
    });
    this.#imagePacking = new ImagePacking(
      ctx.storage.sql,
      ctx.storage.kv,
      {
        pack: (agentId, limit, after) => exports.Agent.getByName(agentId).packImages(limit, after),
      },
      () => this.#imageCooling.isDone(),
    );
    this.#givenOnce = new GivenOnce(ctx.storage.sql);
    const socketHost: Partial<Pick<DurableObjectState, "acceptWebSocket" | "getWebSockets">> = ctx;
    this.listEvents = new ListEventsCapability({
      accept: (ws, tags) => {
        ctx.acceptWebSocket(ws, tags);
      },
      getSockets: (tag) => (socketHost.getWebSockets !== undefined ? ctx.getWebSockets(tag) : []),
      getOwner: () => this.#owner(),
    });
    this.lifecycle = Lifecycle.install(this)
      .use(this.listEvents)
      .use(this.#approvalAlerts)
      .use(this.#givenOnce)
      .use(this.#senders)
      .use(this.connectors.mcp)
      .use(this.#watches)
      .use(this.#runnerWatches)
      .use(this.#landings)
      .use(this.#jobWatches)
      .use(this.#slackCards)
      .use(this.#imagePacking)
      .use(this.#imageCooling);
    void ctx.blockConcurrencyWhile(async () => {
      const ensureColumn = ensureColumns(this.ctx.storage.sql);
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS credentials (
				owner TEXT NOT NULL, provider TEXT NOT NULL, credential TEXT NOT NULL, updated_at INTEGER NOT NULL,
				PRIMARY KEY (owner, provider))`);
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS instructions (
				owner TEXT NOT NULL, source TEXT NOT NULL, text TEXT NOT NULL, updated_at INTEGER NOT NULL,
				PRIMARY KEY (owner, source))`);
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS agents (
				id TEXT PRIMARY KEY, owner TEXT NOT NULL, requester TEXT, parent_id TEXT, request_id TEXT,
				name TEXT NOT NULL, task TEXT NOT NULL, model TEXT NOT NULL, created_at INTEGER NOT NULL,
				status TEXT, activity TEXT, sandbox INTEGER, pending_approvals INTEGER,
				usage_input INTEGER, usage_output INTEGER, usage_cost REAL, updated_at INTEGER)`);
      ensureColumn("agents", "requester", "TEXT");
      ensureColumn("agents", "parent_id", "TEXT");
      ensureColumn("agents", "request_id", "TEXT");
      ensureColumn("agents", "status", "TEXT");
      ensureColumn("agents", "activity", "TEXT");
      ensureColumn("agents", "sandbox", "INTEGER");
      ensureColumn("agents", "pending_approvals", "INTEGER");
      ensureColumn("agents", "usage_input", "INTEGER");
      ensureColumn("agents", "usage_output", "INTEGER");
      ensureColumn("agents", "usage_cost", "REAL");
      ensureColumn("agents", "updated_at", "INTEGER");
      ensureColumn("agents", "allowed_domains", "TEXT");
      ensureColumn("agents", "sandbox_provider", "TEXT");
      ensureColumn("agents", "sandbox_egress", "TEXT");
      ensureColumn("agents", "sandbox_trial", "TEXT");
      ensureColumn("agents", "sandbox_switched_at", "INTEGER");
      ensureColumn("agents", "target", "TEXT");
      ensureColumn("agents", "cwd", "TEXT");
      ensureColumn("agents", "archived_at", "INTEGER");
      ensureColumn("agents", "schedules", "TEXT");
      ensureColumn("agents", "repo", "TEXT");
      ensureColumn("agents", "owed", "INTEGER");
      ensureColumn("agents", "checkout_failed", "INTEGER");
      ensureColumn("agents", "said_through", "INTEGER");
      ensureColumn("agents", "quiet_since", "INTEGER");
      ensureColumn("agents", "told_through", "INTEGER");
      ensureColumn("agents", "seen_through", "INTEGER");
      ensureColumn("agents", "needs_answer", "INTEGER");
      ensureColumn("agents", "replies", "TEXT");
      ensureColumn("agents", "asks", "TEXT");
      ensureColumn("agents", "topics", "TEXT");
      ensureColumn("agents", "plan", "TEXT");
      ensureColumn("agents", "retry", "TEXT");
      ensureColumn("agents", "pinned", "INTEGER");
      ensureColumn("agents", "later", "TEXT");
      ensureColumn("agents", "needs_at", "INTEGER");
      ensureColumn("agents", "said_at", "INTEGER");
      ensureColumn("agents", "portals", "TEXT");
      ensureColumn("agents", "sharing", "TEXT");
      ensureColumn("agents", "seen_at", "INTEGER");
      ensureColumn("agents", "asked_at", "INTEGER");
      ensureColumn("agents", "project", "TEXT");
      ensureColumn("agents", "backups_deleted_at", "INTEGER");
      ensureColumn("agents", "backups_thinned_at", "INTEGER");
      ensureColumn("agents", "started_in", "TEXT");
      ensureColumn("agents", "pin_order", "REAL");
      if (this.ctx.storage.kv.get(PINS_ORDERED) !== true) {
        this.ctx.storage.transactionSync(() => {
          this.ctx.storage.sql.exec(
            "UPDATE agents SET pin_order = -COALESCE(asked_at, created_at) WHERE pinned = 1 AND pin_order IS NULL",
          );
          this.ctx.storage.kv.put(PINS_ORDERED, true);
        });
      }
      if (this.ctx.storage.kv.get(PAGE_STARTS_MARKED) !== true) {
        this.ctx.storage.transactionSync(() => {
          markPageStartsByRequestId(this.ctx.storage.sql);
          this.ctx.storage.kv.put(PAGE_STARTS_MARKED, true);
        });
      }
      if (this.ctx.storage.kv.get("repositoriesAdopted") !== true) {
        try {
          this.ctx.storage.transactionSync(() => this.#projects.adoptRepositories());
          this.ctx.storage.kv.put("repositoriesAdopted", true);
        } catch (error) {
          // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
          console.log(
            JSON.stringify({ event: "repositories_not_adopted", error: formatError(error) }),
          );
        }
      }
      this.ctx.storage.sql.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_owner_request ON agents (owner, request_id) WHERE request_id IS NOT NULL",
      );
      this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS idx_backups_due ON agents(archived_at)
        WHERE archived_at IS NOT NULL AND (backups_deleted_at IS NULL OR backups_deleted_at < archived_at)`);
      this.ctx.storage.sql.exec(
        `CREATE INDEX IF NOT EXISTS agents_children ON agents (parent_id,owner,id) WHERE parent_id IS NOT NULL`,
      );
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS approvals (
				key TEXT NOT NULL, agent_id TEXT NOT NULL, task_id TEXT NOT NULL, tool TEXT NOT NULL, arguments TEXT NOT NULL,
				until INTEGER NOT NULL, created_at INTEGER NOT NULL, decision TEXT, delivered_at INTEGER,
				owner TEXT, requester TEXT,
				PRIMARY KEY (agent_id, task_id, key))`);
      ensureColumn("approvals", "delivered_at", "INTEGER");
      ensureColumn("approvals", "withdrawn_at", "INTEGER");
      ensureColumn("approvals", "owner", "TEXT");
      ensureColumn("approvals", "requester", "TEXT");
      ensureColumn("approvals", "draft", "TEXT");
      ensureColumn("approvals", "prompts", "TEXT");
      ensureColumn("approvals", "result_task_id", "TEXT");
      ensureColumn("approvals", "alert_at", "INTEGER");
      ensureColumn("approvals", "alert_tries", "INTEGER NOT NULL DEFAULT 0");
      this.ctx.storage.sql
        .exec(`CREATE INDEX IF NOT EXISTS idx_approval_alert ON approvals (alert_at)
        WHERE alert_at IS NOT NULL AND decision IS NULL AND withdrawn_at IS NULL`);
      this.ctx.storage.sql
        .exec(`CREATE INDEX IF NOT EXISTS idx_approvals_pending ON approvals(until)
        WHERE decision IS NULL AND withdrawn_at IS NULL`);
      this.ctx.storage.sql
        .exec(`CREATE INDEX IF NOT EXISTS idx_approvals_undelivered ON approvals(until)
        WHERE decision IS NOT NULL AND delivered_at IS NULL AND withdrawn_at IS NULL`);
      ensureColumn("approvals", "slack_actor", "TEXT");
      ensureColumn("approvals", "sent_at", "INTEGER");
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS drafts (
				owner TEXT NOT NULL, key TEXT NOT NULL, message TEXT NOT NULL, at INTEGER NOT NULL,
				PRIMARY KEY (owner, key))`);
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS draft_versions (
        owner TEXT NOT NULL, key TEXT NOT NULL, revision TEXT NOT NULL, message TEXT NOT NULL,
        PRIMARY KEY (owner, key, revision))`);
      this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS active_draft_versions
        ON draft_versions (owner, key, revision) WHERE message <> '[]'`);
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS push_devices (
				owner TEXT NOT NULL, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
				created_at INTEGER NOT NULL, until INTEGER, session_id TEXT, PRIMARY KEY (owner, endpoint))`);
      ensureColumn("push_devices", "until", "INTEGER");
      ensureColumn("push_devices", "session_id", "TEXT");
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS files (
				id TEXT PRIMARY KEY, owner TEXT NOT NULL, requester TEXT NOT NULL, agent_id TEXT NOT NULL,
				target_agent_id TEXT, name TEXT NOT NULL, content_type TEXT NOT NULL, size INTEGER NOT NULL,
				r2_key TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL)`);
      ensureColumn("files", "part_of", "TEXT");
      this.ctx.storage.sql.exec(
        "CREATE INDEX IF NOT EXISTS idx_files_owner_agent ON files (owner, agent_id, created_at DESC)",
      );
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS slack_threads (
				channel TEXT NOT NULL, thread_ts TEXT NOT NULL, owner TEXT NOT NULL, agent_id TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				PRIMARY KEY (channel, thread_ts))`);
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS jobs (name TEXT PRIMARY KEY, created_at INTEGER NOT NULL)",
      );
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS added_connectors (id TEXT PRIMARY KEY, connector TEXT NOT NULL, created_at INTEGER NOT NULL)",
      );
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS runners (
				id TEXT PRIMARY KEY,
				owner TEXT NOT NULL,
				name TEXT NOT NULL,
				token_hash TEXT NOT NULL,
				default_cwd TEXT,
				hostname TEXT,
				platform TEXT,
				capabilities TEXT,
				online INTEGER NOT NULL DEFAULT 0,
				last_seen_at INTEGER,
				created_at INTEGER NOT NULL,
				revoked_at INTEGER)`);
      ensureColumn("runners", "problem", "TEXT");
    });
  }

  putCredential(owner: string, provider: string, credential: Credential): CredentialSummary {
    const summary = this.#write(owner, provider, credential);
    if (provider === CLOUDFLARE_KEY) {
      this.#cloudflare.invalidate();
    } else if (provider === GITHUB_BILLING_KEY) {
      this.#github.invalidate();
    } else if (provider === "github") {
      this.#forgetRepositories(owner);
    }
    this.#forgetLimits(owner, provider);
    this.ctx.waitUntil(this.#listModels(owner, provider));
    return summary;
  }

  putInstructions(owner: string, source: keyof Instructions, text: string): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO instructions (owner, source, text, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (owner, source) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
      owner,
      source,
      text,
      Date.now(),
    );
  }

  /** What a new agent of `owner` is told: the published file as it is now, or as it last was, and the owner's own. */
  async instructions(owner: string): Promise<Instructions> {
    if (this.env.SHARED_INSTRUCTIONS_URL !== "") {
      try {
        this.putInstructions(
          owner,
          "shared",
          await fetchInstructions(this.env.SHARED_INSTRUCTIONS_URL),
        );
      } catch (error: unknown) {
        // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
        console.log(
          JSON.stringify({ event: "shared_instructions_failed", error: formatError(error) }),
        );
      }
    }
    const kept: Instructions = {};
    for (const { source, text } of this.ctx.storage.sql.exec<{ source: string; text: string }>(
      "SELECT source, text FROM instructions WHERE owner = ?",
      owner,
    )) {
      if (
        source === "personal" ||
        (source === "shared" && this.env.SHARED_INSTRUCTIONS_URL !== "")
      ) {
        kept[source] = text;
      }
    }
    return kept;
  }

  credentialInfo(owner: string): Array<CredentialSummary> {
    return this.ctx.storage.sql
      .exec<{ provider: string; credential: string; updated_at: number }>(
        "SELECT provider, credential, updated_at FROM credentials WHERE owner = ? ORDER BY provider",
        owner,
      )
      .toArray()
      .map((row) =>
        credentialSummary(row.provider, parseStoredCredential(row.credential), row.updated_at),
      );
  }

  /** The providers `owner` can sign in to, and which they are signed in to. */
  signIns(owner: string): Array<SignInRow> {
    const stored = new Map(
      this.credentialInfo(owner).map((summary) => [summary.provider, summary]),
    );
    return signIns(this.#customProviders()).map((signIn) => {
      const signedIn = stored.get(signIn.provider);
      if (signedIn === undefined) {
        return signIn;
      }
      // Kept as the CLI's files, which the page would call a key.
      return {
        ...signIn,
        signedIn: signIn.provider === ANTIGRAVITY ? { ...signedIn, type: "oauth" } : signedIn,
      };
    });
  }

  #loginsOf(owner: string): Logins {
    let logins = this.#logins.get(owner);
    if (logins === undefined) {
      logins = new Logins(async (provider, interaction, type) => {
        if (provider === ANTIGRAVITY) {
          await this.#signInToAntigravity(owner, interaction);
        } else {
          const known = this.#provider(provider);
          if (known === undefined) {
            throw new Error(`There is no model provider ${provider}`);
          }
          const models = createModels({ credentials: this.#store(owner) });
          models.setProvider(known);
          await models.login(provider, type, interaction, { getDeviceId: () => this.#deviceId() });
          this.#forgetLimits(owner, provider);
          await this.#listModels(owner, provider);
        }
        return this.signIns(owner).find((row) => row.provider === provider);
      });
      this.#logins.set(owner, logins);
    }
    return logins;
  }

  async #signInToAntigravity(owner: string, interaction: AuthInteraction): Promise<void> {
    const machine = exports.Agent.getByName(signInMachine(owner));
    const ticket = this.#signInTickets.issue(owner, interaction.signal);
    const run = (script: string, env: Record<string, string>) =>
      machine.runSignIn(owner, script, { ...env, AGY_ATTEMPT: ticket });
    try {
      const models = await signInToAntigravity(
        run,
        interaction,
        finishSignIn(CA, ENVIRONMENT_HOST),
      );
      if (this.secret(owner, ANTIGRAVITY) === undefined) {
        throw new Error("The sign-in was not stored.");
      }
      this.ctx.storage.kv.put("antigravityModels", models ?? "");
      this.ctx.storage.kv.delete("antigravityPlan");
    } finally {
      this.#signInTickets.end(owner, ticket);
      this.ctx.waitUntil(run(END_SIGN_IN, {}).catch(() => {}));
    }
  }

  /**
   * Keeps the files the Antigravity CLI holds `owner`'s sign-in in, base64 of a gzipped tar of them. Only their newest
   * sign-in may store them, from its machine, or any sandbox could sign its owner in as somebody else.
   */
  keepAntigravitySignIn(owner: string, agentId: string, files: string, ticket: string): boolean {
    if (!this.#signInTickets.allows(owner, ticket) || agentId !== signInMachine(owner)) {
      return false;
    }
    this.putCredential(owner, ANTIGRAVITY, { type: "api_key", key: files });
    return true;
  }

  /** Whether `agentId` or any ancestor in its spawn chain runs an Antigravity sandbox. */
  hasAntigravityLineage(owner: string, agentId: string): boolean {
    const visited = new Set<string>();
    let currentId: string | undefined = agentId;
    while (currentId !== undefined && !visited.has(currentId)) {
      visited.add(currentId);
      const record = this.agent(owner, currentId);
      if (record === undefined) {
        return false;
      }
      if (usesAntigravity(owner, currentId, record)) {
        return true;
      }
      currentId = record.parentId;
    }
    return false;
  }

  antigravitySignIn(owner: string, agentId: string): string | undefined {
    if (owner !== this.#owner() || !usesAntigravity(owner, agentId, this.agent(owner, agentId))) {
      return undefined;
    }
    return this.secret(owner, ANTIGRAVITY);
  }

  /** The models of `owner`'s Antigravity plan, as far as they are known; undefined when they are not signed in. */
  antigravityPlan(owner: string): PlanModels | undefined {
    const { kv } = this.ctx.storage;
    return this.secret(owner, ANTIGRAVITY) === undefined
      ? undefined
      : (kv.get<PlanModels>("antigravityPlan") ?? {
          models: printedModels(kv.get<string>("antigravityModels") ?? ""),
        });
  }

  /** Keeps what a session of the Antigravity CLI offers, which is surer than what the CLI printed at the sign-in. */
  setAntigravityPlan(plan: PlanModels): void {
    this.ctx.storage.kv.put("antigravityPlan", plan);
  }

  #customProviders(): Array<CustomProvider> {
    return this.ctx.storage.kv.get<Array<CustomProvider>>("customProviders") ?? [];
  }

  #provider(id: string): Provider | undefined {
    const custom = this.#customProviders().find((one) => one.id === id);
    return custom === undefined
      ? modelProviders().find((one) => one.id === id)
      : customProvider(custom);
  }

  #catalogues(): ModelsStore {
    const { kv } = this.ctx.storage;
    return {
      read: async (id) => kv.get<ModelsStoreEntry>(`${CATALOGUE}${id}`),
      write: async (id, entry) => kv.put(`${CATALOGUE}${id}`, entry),
      delete: async (id) => void kv.delete(`${CATALOGUE}${id}`),
    };
  }

  /** Has `provider` list its models again, if it does. What it listed before stays when it can't. */
  async #listModels(owner: string, provider: string): Promise<void> {
    const known = this.#provider(provider);
    if (known?.refreshModels === undefined) {
      return;
    }
    this.#askedForModels.set(provider, Date.now());
    const models = createModels({
      credentials: this.#store(owner),
      modelsStore: this.#catalogues(),
    });
    models.setProvider(known);
    const { errors } = await models.refresh({ signal: AbortSignal.timeout(CATALOGUE_MS) });
    for (const error of errors.values()) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.error(
        JSON.stringify({ event: "models_unlisted", provider, error: formatError(error) }),
      );
    }
  }

  /** What `owner`'s sign-ins say of the model providers, asking those again that listed their models a while ago. */
  ownProviders(owner: string): OwnProviders {
    const own: OwnProviders = { custom: this.#customProviders(), catalogues: {}, allowed: {} };
    const signedIn = new Set(this.credentialInfo(owner).map(({ provider }) => provider));
    for (const known of [...modelProviders(), ...own.custom.map(customProvider)]) {
      const { id } = known;
      if (!signedIn.has(id)) {
        continue;
      }
      if (known.refreshModels !== undefined) {
        const kept = this.ctx.storage.kv.get<ModelsStoreEntry>(`${CATALOGUE}${id}`);
        if (kept !== undefined) {
          own.catalogues[id] = kept;
        }
        const last = Math.max(kept?.checkedAt ?? 0, this.#askedForModels.get(id) ?? 0);
        if (Date.now() - last > CATALOGUE_STALE_MS) {
          this.ctx.waitUntil(this.#listModels(owner, id));
        }
      }
      if (known.filterModels !== undefined) {
        const models = known.filterModels(known.getModels(), this.#read(owner, id));
        own.allowed[id] = models.map((model) => model.id);
      }
    }
    return own;
  }

  /** Adds a model provider of the owner's own once it has listed its models with `key`, unless they named them. */
  async addProvider(
    owner: string,
    of: CustomProvider,
    key: string,
  ): Promise<(CustomProvider & { row: SignInRow }) | { error: string }> {
    const credential: Credential = { type: "api_key", key };
    const modelsStore = new InMemoryModelsStore();
    if (of.models === undefined) {
      const credentials = new InMemoryCredentialStore();
      await credentials.modify(of.id, async () => credential);
      const models = createModels({ credentials, modelsStore });
      models.setProvider(customProvider(of));
      const { errors } = await models.refresh({ signal: AbortSignal.timeout(CATALOGUE_MS) });
      if (models.getModels().length === 0) {
        const why = errors.get(of.id)?.message ?? `${of.name} lists no models.`;
        return { error: `${why} If the address and key are right, name its models below.` };
      }
    }
    const others = this.#customProviders();
    if (others.some(({ id }) => id === of.id)) {
      return { error: `There is already a provider called ${of.name}.` };
    }
    const listed = await modelsStore.read(of.id);
    if (listed !== undefined) {
      await this.#catalogues().write(of.id, listed);
    }
    this.ctx.storage.kv.put("customProviders", [...others, of]);
    const signedIn = this.#write(owner, of.id, credential);
    return { ...of, row: { ...customSignIn(of), signedIn } };
  }

  /** Removes a model provider of the owner's own, with its key. */
  removeProvider(owner: string, id: string): void {
    const kept = this.#customProviders().filter((one) => one.id !== id);
    if (kept.length < this.#customProviders().length) {
      this.ctx.storage.kv.put("customProviders", kept);
      this.deleteCredential(owner, id);
    }
  }

  /** What a provider's sign-in knows this installation by, the same at every sign-in. */
  #deviceId(): string {
    const { kv } = this.ctx.storage;
    const id = kv.get<string>("deviceId") ?? crypto.randomUUID();
    kv.put("deviceId", id);
    return id;
  }

  /** Starts signing `owner` in to a model provider; the answer says what to do next. */
  startLogin(owner: string, provider: string, method?: string): Promise<LoginStep> {
    return this.#loginsOf(owner).start(provider, method);
  }

  loginStep(owner: string, id: string): LoginStep | undefined {
    return this.#loginsOf(owner).step(id);
  }

  answerLogin(owner: string, id: string, text: string): Promise<LoginStep | undefined> {
    return this.#loginsOf(owner).answer(id, text);
  }

  cancelLogin(owner: string, id: string): boolean {
    return this.#loginsOf(owner).cancel(id);
  }

  /** Returns the provider's credential, serialising OAuth refresh per (owner, provider). */
  async credential(owner: string, provider: string): Promise<Credential | undefined> {
    if (provider === ANTIGRAVITY) {
      // Only sandboxes get it, from Egress.
      return undefined;
    }
    const models = createModels({ credentials: this.#store(owner) });
    const known = this.#provider(provider);
    if (known !== undefined) {
      models.setProvider(known);
      await models.getAuth(provider);
    }
    return this.#read(owner, provider);
  }

  /** Raw secret string for stateless Egress injection. */
  secret(owner: string, provider: string): string | undefined {
    const credential = this.#read(owner, provider);
    if (credential === undefined) {
      return undefined;
    }
    return credential.type === "api_key" ? credential.key : credential.access;
  }

  /** The same, renewing a sign-in that has run out first. */
  async renewedSecret(owner: string, provider: string): Promise<string | undefined> {
    await this.credential(owner, provider);
    return this.secret(owner, provider);
  }

  /** Renewed OAuth access token only (undefined for API keys or signed-out providers). */
  async renewedOAuthSecret(owner: string, provider: string): Promise<string | undefined> {
    const credential = await this.credential(owner, provider);
    return credential?.type === "oauth" ? credential.access : undefined;
  }

  /** For an `Agent` or a Worker from before `lendTestLogin`. */
  lendModelLogin(owner: string, copy: TestCopy, agentId?: string): Promise<LendResult> {
    return this.lendTestLogin(owner, copy, agentId);
  }

  /**
   * Signs a test copy of this Worker in to Anthropic through this one (`model-proxy.ts`), so agents there can run without
   * the owner's own sign-in. The copy is reached directly, so the token never passes through a sandbox.
   */
  async lendTestLogin(owner: string, copy: TestCopy, agentId?: string): Promise<LendResult> {
    const { worker } = copy;
    if (agentId !== undefined) {
      const serviceRepo = this.env.SERVICE_REPO?.trim() ?? "";
      // agent-rule (not a user rule): 2026-12-30 — agents on other repositories have no test copies, so none of them can spend the key through one.
      if (!isServiceRepo(this.agentRepo(agentId), serviceRepo)) {
        return {
          ok: false,
          error:
            serviceRepo === ""
              ? "SERVICE_REPO is not configured, so agents cannot sign in test copies"
              : `Only agents started in ${serviceRepo} sign in test copies`,
        };
      }
      const deployer = this.testCopyOwner(worker);
      if (deployer !== undefined && deployer.agentId !== agentId) {
        return { ok: false, error: `Test copy ${worker} belongs to another agent` };
      }
    }
    if ((await this.credential(owner, "anthropic"))?.type !== "oauth") {
      return { ok: false, error: "There is no Anthropic sign-in to lend" };
    }
    if (!this.env.WORKER_ORIGIN) {
      return { ok: false, error: "WORKER_ORIGIN is not configured" };
    }
    const origin = new URL(this.env.WORKER_ORIGIN);
    origin.hostname = [worker, ...origin.hostname.split(".").slice(1)].join(".");
    return this.#locked(`lend/${worker}`, async () => {
      const { token, expires } = await this.#lentLogins.issue(worker, Date.now());
      let problem: string | undefined;
      try {
        const response = await putTestLogin(
          new URL("/credentials/anthropic", origin),
          copy.token,
          JSON.stringify({
            type: "oauth",
            access: token,
            refresh: "kept-by-the-live-service",
            expires,
            baseUrl: proxyAddress(this.env.WORKER_ORIGIN, owner),
          }),
        );
        problem = response.ok ? undefined : `${worker} answered ${response.status}`;
      } catch (error) {
        problem = `${worker} could not be reached: ${formatError(error)}`;
      }
      if (problem !== undefined) {
        await this.#lentLogins.end(token);
        return { ok: false, error: problem };
      }
      await this.#lentLogins.replace(worker, token);
      return { ok: true, expires };
    });
  }

  /** For the stateless Worker: the owner's sign-in for one request that a test copy makes with the token it was lent. */
  async useLentLogin(owner: string, token: string): Promise<LentUse> {
    const refusal = await this.#lentLogins.use(token, Date.now());
    if (refusal !== undefined) {
      return { refusal };
    }
    const credential = await this.credential(owner, "anthropic");
    if (credential?.type !== "oauth") {
      return { refusal: "signed-out" };
    }
    const { access, baseUrl } = credential;
    return { access, ...(typeof baseUrl === "string" && { baseUrl }) };
  }

  /** For stateless Egress: ends what a test copy was lent, as when an agent deletes it. */
  revokeLentLogin(worker: string): void {
    this.#lentLogins.revoke(worker);
  }

  secrets(): Array<SecretSummary> {
    return this.#secrets.all();
  }

  /** The secrets an agent in `repo` gets, or in none. */
  secretsFor(repo: string | undefined): Array<SecretSummary> {
    return this.#secrets.forRepo(repo);
  }

  async saveSecret(change: SecretChange): Promise<{ secret: SecretSummary } | { error: string }> {
    const named = { ...change };
    const had = this.#secrets.sharing(change.name, change.repos);
    const keys = (["repos", "moveTo"] as const).filter((key) => change[key] !== undefined);
    const resolved = await Promise.all(
      keys.map(async (key) => {
        const asked = change[key] ?? [];
        const found = await Promise.all(asked.map((repo) => this.#secretRepo(repo, had)));
        return { key, found };
      }),
    );
    for (const { key, found } of resolved) {
      const failed = found.find((one) => "error" in one);
      if (failed !== undefined) {
        return failed;
      }
      named[key] = found.flatMap((one) => ("repo" in one ? [one.repo] : []));
    }
    try {
      const hadForSetups = this.#secrets.reachesSetups(change.name);
      const secret = this.#secrets.set(named);
      if (hadForSetups || this.#secrets.reachesSetups(change.name)) {
        this.#forgetSetups([...had, ...(secret.repos ?? [""])]);
      }
      return { secret };
    } catch (error) {
      return { error: formatError(error) };
    }
  }

  /** A repository as GitHub spells it. One that has the secret already may be gone from there. */
  async #secretRepo(
    asked: string,
    had: ReadonlyArray<string>,
  ): Promise<{ repo: string } | { error: string }> {
    const known = had.find((repo) => isSameRepo(repo, asked));
    if (known !== undefined) {
      return { repo: known };
    }
    const ref = parseRepo(asked);
    if (ref === undefined) {
      return { error: "Name a GitHub repository as owner/name or owner/name@branch." };
    }
    try {
      const { repo } = await resolveRepository(ref, this.#gitHub());
      return { repo };
    } catch (error) {
      return { error: formatError(error) };
    }
  }

  takeSecret(name: string, repos?: Array<string>): boolean {
    const hadForSetups = this.#secrets.reachesSetups(name);
    const isRemoved = this.#secrets.remove(name, repos);
    if (hadForSetups) {
      this.#forgetSetups(repos ?? [""]);
    }
    return isRemoved;
  }

  /** A setup may have used a secret that has changed since. An empty name stands for every repository. */
  #forgetSetups(repos: ReadonlyArray<string>): void {
    for (const repo of repos.includes("") ? [undefined] : uniqueRepos(repos)) {
      this.#projectImages.forget(repo);
    }
  }

  /** Whether the agent's sandbox has the code of its repository, whose secrets it gets only then. */
  setCheckedOut(agentId: string, isThere: boolean): void {
    this.ctx.storage.sql.exec(
      "UPDATE agents SET checkout_failed = ? WHERE id = ?",
      isThere ? 0 : 1,
      agentId,
    );
  }

  saying(key: string): KeptSaying | undefined {
    return this.#sayings.get(key);
  }

  keepSaying(saying: KeptSaying): KeptSaying {
    return this.#sayings.keep(saying, Date.now());
  }

  changeSaying(saying: KeptSaying): void {
    this.#sayings.change(saying);
  }

  details(): ShownDetails {
    return shownDetails(this.#details.get());
  }

  changeDetails(change: JsonObject): { details: ShownDetails } | { error: string } {
    try {
      return { details: shownDetails(this.#details.change(change)) };
    } catch (error) {
      return { error: formatError(error) };
    }
  }

  /** Its owner's details as the agent gets them, with what each of its cards is billed to. */
  agentDetails(agentId: string): string {
    const cards = this.#secrets
      .forAgent(agentId)
      .flatMap(({ name, use }) =>
        use.kind === "typed" && use.form === "card" ? [{ name, billing: use.billing }] : [],
      );
    return detailsText(this.#details.get(), cards);
  }

  /** What the agent may know of its secrets. */
  agentSecrets(agentId: string): Array<SecretSummary> {
    return this.#secrets.forAgent(agentId);
  }

  agentEnvironmentVersion(agentId: string): string {
    return this.#secrets.environmentVersion(agentId);
  }

  /** For stateless Egress: the hosts whose requests from the agent's sandbox may get a secret. */
  agentSecretHosts(agentId: string): Array<string> {
    return secretHosts(this.#secrets.forAgent(agentId));
  }

  /** For stateless Egress: what a request from the agent's sandbox gets. */
  agentSecretHeaders(agentId: string, host: string, path: string): Array<RequestHeader> {
    return secretHeaders(this.#secrets.valuesForAgent(agentId, false), { host, path });
  }

  /** For stateless Egress: what the agent's sandbox has in its environment. */
  agentSecretExports(agentId: string): string {
    return secretExports(this.#secrets.valuesForAgent(agentId, false));
  }

  /** For stateless Egress: reads a single non-typed secret value by name without exposing it to the agent. */
  agentSecretValue(agentId: string, name: string): string | undefined {
    const found = this.#secrets
      .valuesForAgent(agentId, false)
      .find((secret) => secret.name === name && secret.use.kind !== "typed");
    return found?.value;
  }

  /**
   * For an `Agent` whose owner approved typing the secret `name`, or one part of that card, into a page: what its
   * sandbox trades for the value.
   */
  typedSecretTicket(
    agentId: string,
    name: string,
    part: CardPart | undefined,
    site?: string,
  ): { ticket: string } | { error: string } {
    if (isOnceName(name)) {
      return this.#givenOnce.ticket(agentId, name, site ?? "");
    }
    try {
      return { ticket: this.#secrets.typedTicket(agentId, name, part, Date.now()) };
    } catch (error) {
      return { error: formatError(error) };
    }
  }

  /** For stateless Egress: what a ticket stands for, once. */
  redeemTypedSecret(agentId: string, ticket: string): ToType | undefined {
    return (
      this.#givenOnce.redeem(agentId, ticket) ??
      this.#secrets.redeemTyped(agentId, ticket, Date.now())
    );
  }

  /** Keeps what an owner entered for one use by their agent. */
  async giveOnce(agentId: string, given: Given): Promise<void> {
    await this.#givenOnce.give(agentId, given);
  }

  /** For an `Agent`: why what its owner gave for one use can't be typed on `site`, if it can't. */
  givenOnceProblem(agentId: string, name: string, site: string): string | undefined {
    return this.#givenOnce.problem(agentId, name, site);
  }

  /** For an `Agent`: what a tool printed, without the values of secrets that were typed into a page or taken off one. */
  withoutTypedSecrets(agentId: string, outputs: ReadonlyArray<string>): Array<string> {
    const typed = [
      ...this.#secrets.typedForAgent(agentId),
      ...this.#keptBy(agentId),
      ...this.#givenOnce.typedFor(agentId),
    ];
    return outputs.map((output) => withoutTyped(output, typed));
  }

  #keptBy(agentId: string): Array<TypedSecret> {
    const secrets = this.#secrets.valuesForAgent(agentId);
    return this.#keepTickets.keptBy(agentId).flatMap((place): Array<TypedSecret> => {
      if (place.kind === "secret") {
        const found = secrets.find(({ name, use }) => name === place.name && use.kind !== "typed");
        return found === undefined ? [] : [{ name: found.name, form: "text", value: found.value }];
      }
      const connector = this.connector(place.connector);
      const app =
        place.purpose === "send"
          ? this.#senders.appOf(place.connector, true)
          : connector && this.#ownApp(connector);
      return app === undefined ? [] : [{ name: "client secret", form: "text", value: app.secret }];
    });
  }

  /** The repository of `agentId`, if any, for Egress policy checks. */
  agentRepo(agentId: string): string | undefined {
    return this.#secrets.repoOf(agentId);
  }

  /** Who deployed a test copy Worker, when, and whether that agent is still running or awaiting approval. */
  testCopyOwner(
    worker: string,
  ): { agentId: string; deployedAt: number | null; active: boolean } | undefined {
    const owner = this.#cloudflare.resources.deployerOf(worker);
    if (owner === undefined) {
      return undefined;
    }
    const row = this.ctx.storage.sql
      .exec<{ status: string | null; archived_at: number | null }>(
        "SELECT status, archived_at FROM agents WHERE id = ? LIMIT 1",
        owner.agentId,
      )
      .toArray()[0];
    const status = row === undefined ? undefined : parseRunState(row.status);
    const active =
      row !== undefined &&
      row.archived_at === null &&
      (status === "running" || status === "waiting_approval");
    return { ...owner, active };
  }

  /** Prefers a repo-scoped api.github.com secret when present, falling back to the general GitHub login. */
  #githubTokenFor(repo?: string): string | undefined {
    if (repo !== undefined && repo !== "") {
      const headers = secretHeaders(this.#secrets.valuesForRepoOnly(repo), {
        host: "api.github.com",
        path: "/",
      });
      const auth = headers.find(({ name }) => name === "authorization")?.value;
      const match = auth === undefined ? null : /^(?:Bearer|token)\s+(.+)$/i.exec(auth.trim());
      if (match?.[1]) {
        return match[1];
      }
    }
    return this.secret(this.#owner(), "github");
  }

  /** Current access gate for a connector tool, checked at call time by awake agents. */
  connectorToolGate(connectorId: string, name: string, read: boolean): Gate | undefined {
    const connector = this.connector(connectorId);
    if (connector === undefined) {
      return undefined;
    }
    if (mailSend(connector, name) !== undefined) {
      return gate(connector, { name });
    }
    return gate(connector, { name, annotations: { readOnlyHint: read } });
  }

  /** For an `Agent` that has its sandbox take a secret off a page: what the sandbox hands it in with. */
  keepTicket(
    agentId: string,
    to: KeepIn,
    approved = false,
  ): { ticket: string } | { error: string } {
    const problem = this.#cannotKeep(agentId, to);
    return problem === undefined
      ? { ticket: this.#keepTickets.issue(agentId, to, Date.now(), approved) }
      : { error: problem };
  }

  // agent-rule (not a user rule): 2026-12-30 — require approval when keep_secret overwrites an existing secret/app or creates a global secret (prevents cross-repo env pivots and silent secret swaps).
  /** Whether a `keep_secret` call requires owner approval before running. */
  keepNeedsApproval(agentId: string, to: KeepIn): boolean {
    if (this.#cannotKeep(agentId, to) !== undefined) {
      return false;
    }
    if (to.kind === "app") {
      const connector = this.connector(to.connector);
      if (connector === undefined) {
        return false;
      }
      const before =
        to.purpose === "send" ? this.#senders.appOf(to.connector, true) : this.#ownApp(connector);
      return before !== undefined;
    }
    const existing = this.#secrets.forAgent(agentId).find(({ name }) => name === to.name);
    const repo = this.#secrets.repoOf(agentId);
    return existing !== undefined || repo === undefined;
  }

  #cannotKeep(agentId: string, to: KeepIn): string | undefined {
    if (to.kind === "app") {
      const connector = this.connector(to.connector);
      if (connector === undefined) {
        return `There is no connection ${to.connector}. connect_account adds one, and says what app it needs.`;
      }
      const takesApp = to.purpose === "send" ? isGmail(connector) : connector.client !== undefined;
      return takesApp ? undefined : `${to.connector} signs in without an app of its owner's.`;
    }
    const existing = this.#secrets.forAgent(agentId).find(({ name }) => name === to.name);
    const effectiveKind = to.use?.kind ?? existing?.use.kind;
    if (
      (effectiveKind === "env" || effectiveKind === "proxy") &&
      isBlockedKeepSecretName(to.name)
    ) {
      return `${to.name} is a reserved runtime variable and cannot be kept as an exported secret.`;
    }
    if (existing === undefined) {
      return to.use === undefined
        ? `There is no secret ${to.name} yet, so say how it is used: kind, and hosts for a request.`
        : undefined;
    }
    if (existing.use.kind === "typed" && existing.use.form === "card") {
      return `${to.name} is a payment card. Pick another name.`;
    }
    // agent-rule (not a user rule): 2026-12-30 — sent to another host, a secret an agent can't read would be one it can.
    // Thomas was told of this limit when he agreed to the tool.
    return to.use === undefined || isSameUse(to.use, existing.use)
      ? undefined
      : `There is a secret ${to.name} already, ${describeUse(existing.use)}. Only its value can change from here: leave out kind and hosts, or pick another name.`;
  }

  /** For stateless Egress: keeps what a sandbox took off a page, once for each ticket. */
  async keepTaken(
    agentId: string,
    ticket: string,
    kept: Kept,
  ): Promise<{ said: string } | { error: string }> {
    const redeemed = this.#keepTickets.redeem(agentId, ticket, Date.now());
    if (redeemed === undefined) {
      return { error: "This took too long, or was done already." };
    }
    const { to, approved } = redeemed;
    const problem =
      this.#cannotKeep(agentId, to) ??
      (!approved && this.keepNeedsApproval(agentId, to)
        ? "This now requires owner approval because a matching secret or app already exists. Call keep_secret again."
        : undefined);
    const result =
      problem === undefined
        ? to.kind === "secret"
          ? await this.#keepSecret(agentId, to, kept.secret)
          : await this.#keepApp(to, kept)
        : { error: problem };
    if ("said" in result) {
      this.#keepTickets.note(agentId, to);
    }
    return result;
  }

  async #keepSecret(
    agentId: string,
    { name, use }: Extract<KeepIn, { kind: "secret" }>,
    value: string,
  ): Promise<{ said: string } | { error: string }> {
    const existing = this.#secrets.forAgent(agentId).find((one) => one.name === name);
    const repo = this.#secrets.repoOf(agentId);
    const mine = repo === undefined ? undefined : [repo];
    const repos = existing === undefined ? mine : existing.repos;
    const saved = await this.saveSecret({
      name,
      value,
      ...(repos !== undefined && { repos }),
      ...(existing === undefined && use !== undefined && { use, createOnly: true }),
    });
    if ("error" in saved) {
      return saved;
    }
    const whose = saved.secret.repos?.join(", ") ?? "every repository";
    return {
      said: `${existing === undefined ? "Kept as" : "Gave a new value to"} ${name} for the agents of ${whose}: ${describeUse(saved.secret.use)}. You have it from your next step on.`,
    };
  }

  async #keepApp(
    { connector: id, purpose }: Extract<KeepIn, { kind: "app" }>,
    { secret, id: clientId }: Kept,
  ): Promise<{ said: string } | { error: string }> {
    const app = readOwnApp({ id: clientId, secret });
    const connector = this.connector(id);
    if (app === undefined || connector === undefined) {
      return { error: "An app has an ID and a secret." };
    }
    const before =
      purpose === "send"
        ? this.#senders.appOf(id, true)
        : (await this.#isAppInUse(connector))
          ? this.#ownApp(connector)
          : undefined;
    if (before !== undefined && before.id !== app.id) {
      return {
        error: `Your owner's connections to ${serviceName(connector.service ?? id)} already go through another app, ${before.id}, and would all end with a new one. Give that app a new secret instead, or your owner changes it in Settings, under Connections.`,
      };
    }
    this.#write(this.#owner(), purpose === "send" ? senderAppKey(id) : appKey(connector), {
      type: "api_key",
      key: JSON.stringify(app),
    });
    return {
      said: `Kept with the app ${app.id} for ${id}. connect_account signs in through it.`,
    };
  }

  /** What a sign-in that an agent asks its owner for is about, or why there can't be one yet. */
  async signInAbout(
    connectorId: string,
    purpose: Purpose,
  ): Promise<Omit<ConnectAsk, "connector" | "purpose"> | { error: string }> {
    const connector = this.connector(connectorId);
    if (connector === undefined) {
      return { error: `There is no connection ${connectorId}. connect_account adds one` };
    }
    const service = accountName(connector);
    const needsApp = purpose === "send" || connector.client !== undefined;
    if (purpose === "send" && !isGmail(connector)) {
      return { error: `Only a connection to Gmail sends, and ${connectorId} is none` };
    }
    if (connector.auth === "bearer") {
      return { error: `${connectorId} takes an API key, which your owner adds in Settings` };
    }
    const app =
      purpose === "send"
        ? this.#senders.appOf(connectorId, true)
        : await this.#appToSignIn(connector);
    if (needsApp && app === undefined) {
      return { error: `${connectorId} needs an app first. connect_account says how` };
    }
    return {
      service,
      serviceId: connector.service ?? connectorId,
      ...(needsApp && app !== undefined && { client: app.id }),
    };
  }

  /** Starts a sign-in that an agent asked for, on its desktop or from the card that its owner pressed. */
  async askToSignIn(
    by: AskedBy,
    connectorId: string,
    purpose: Purpose,
    { returnsTo, isAgain = false }: { returnsTo?: string; isAgain?: boolean } = {},
  ): Promise<SignInStart> {
    const owner = this.#owner();
    if (this.ctx.storage.kv.get<string>("origin") === undefined) {
      return { error: "Your owner connects their first service in Settings, under Connections." };
    }
    if (this.agent(owner, by.agentId) === undefined) {
      return { error: "There is no such agent." };
    }
    if (this.connector(connectorId) === undefined && purpose === "agents") {
      try {
        await this.addConnector(parseAddedConnector(connectorId, { service: connectorId }));
      } catch (error) {
        return { error: formatError(error) };
      }
    }
    const connector = this.connector(connectorId);
    if (connector === undefined || (purpose === "send" && !isGmail(connector))) {
      return { error: `There is no connection to Gmail called ${connectorId}.` };
    }
    const service = accountName(connector);
    const asked = { by, ...(returnsTo !== undefined && { returnsTo }) };
    if (purpose === "send") {
      const started = await this.#senders.connect(connectorId, asked);
      return "authUrl" in started
        ? this.#opened(started.authUrl, service)
        : { needsApp: { ...started.needsApp, name: "Google" } };
    }
    if (connector.auth === "bearer") {
      return { error: `${connectorId} takes an API key, which your owner adds in Settings.` };
    }
    await this.lifecycle.start();
    const now = (await this.connectors.status()).find(({ id }) => id === connectorId);
    if (now?.state === "ready" && !isAgain) {
      return { isConnected: true, service };
    }
    const started = await this.connectConnector(this.#origin(), connectorId, {
      ...asked,
    });
    if ("status" in started) {
      return { error: started.error };
    }
    if (started.needsApp !== undefined) {
      return { needsApp: started.needsApp };
    }
    if (started.authUrl !== undefined) {
      return this.#opened(started.authUrl, service);
    }
    return started.state === "ready"
      ? { isConnected: true, service }
      : { error: started.error ?? `${service} couldn't be reached.` };
  }

  /** `Directory` sends whoever comes back with this state here. */
  async #opened(authUrl: string, service: string): Promise<SignInStart> {
    const state = new URL(authUrl).searchParams.get("state") ?? "";
    await exports.Directory.getByName("directory").registerOAuthState(state, this.#owner());
    return { authUrl, service };
  }

  /** The address that a connection to Gmail reaches, when its sign-in can say so. */
  async #gmailAddress(id: string): Promise<string | undefined> {
    const owner = this.#owner();
    try {
      const token = await this.connectorBearer(owner, id);
      let answer = await gmailProfile(token);
      if (answer?.status === 401) {
        await answer.body?.cancel();
        answer = await gmailProfile(await this.refreshConnectorBearer(owner, id, token));
      }
      const body: unknown = answer?.ok === true ? await answer.json() : undefined;
      const address = isJsonObject(body) ? body["emailAddress"] : undefined;
      return typeof address === "string" ? address.toLowerCase() : undefined;
    } catch {
      return undefined;
    }
  }

  async #tellConnected(id: string, by: AskedBy, problem: string | undefined): Promise<void> {
    this.ctx.storage.kv.delete(`connectorAsked:${id}`);
    const connector = this.connector(id);
    if (connector === undefined) {
      return;
    }
    const service = accountName(connector);
    if (problem !== undefined) {
      const { error } = connectionFailure(problem, connector.auth);
      this.#tellSignIn(by, { connector: id, service, problem: error });
      return;
    }
    const account = isGmail(connector) ? await this.#gmailAddress(id) : undefined;
    this.#tellSignIn(by, {
      connector: id,
      service,
      serviceId: connector.service ?? id,
      purpose: "agents",
      ...(account !== undefined && { account }),
      allows: `Agents: ${describeAccess(connector.access)}`,
      where: by.where,
      at: Date.now(),
    });
  }

  #tellSignIn({ agentId }: AskedBy, news: SignInNews): void {
    this.ctx.waitUntil(
      exports.Agent.getByName(agentId)
        .hearSignIn(news)
        .catch((error: unknown) => {
          // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
          console.error(
            JSON.stringify({ event: "sign_in_not_told", agentId, error: formatError(error) }),
          );
        }),
    );
  }

  /** Bearer token for a connector, read by stateless Egress so tokens never enter Agent DOs. */
  async connectorBearer(owner: string, id: string): Promise<string | undefined> {
    const connector = this.connector(id);
    if (connector === undefined) {
      return undefined;
    }
    if (connector.auth === "bearer") {
      const stored = this.secret(owner, `connector:${id}`);
      if (stored !== undefined) {
        return stored;
      }
      await this.lifecycle.start();
      await this.connectors.mcp.waitForConnections({ timeout: 10_000 });
      return this.connectors.storedBearer(id);
    }
    await this.lifecycle.start();
    await this.connectors.mcp.waitForConnections({ timeout: 10_000 });
    return this.connectors.oauthAccessToken(id);
  }

  /** Serialises OAuth refresh per connector after an upstream 401 from Egress, skipping duplicate rotations. */
  async refreshConnectorBearer(
    owner: string,
    id: string,
    staleToken?: string,
  ): Promise<string | undefined> {
    const connector = this.connector(id);
    if (connector === undefined || connector.auth === "bearer") {
      return this.connectorBearer(owner, id);
    }
    return this.#locked(`connector/${id}`, async () => {
      await this.lifecycle.start();
      await this.connectors.mcp.waitForConnections({ timeout: 10_000 });
      const current = await this.connectors.oauthAccessToken(id);
      if (staleToken !== undefined && current !== undefined && current !== staleToken) {
        return current;
      }
      return this.connectors.renew(connector, staleToken);
    });
  }

  #store(owner: string): CredentialStore {
    return {
      read: async (provider) => this.#read(owner, provider),
      list: async () =>
        this.credentialInfo(owner).map(({ provider, type }) => ({
          providerId: provider,
          type,
        })),
      modify: (provider, fn) =>
        this.#locked(`${owner}/${provider}`, async () => {
          const next = await fn(this.#read(owner, provider));
          if (next !== undefined) {
            this.#write(owner, provider, next);
          }
          return this.#read(owner, provider);
        }),
      delete: async (provider) => {
        this.ctx.storage.sql.exec(
          "DELETE FROM credentials WHERE owner = ? AND provider = ?",
          owner,
          provider,
        );
      },
    };
  }

  #read(owner: string, provider: string): Credential | undefined {
    const row = this.ctx.storage.sql
      .exec<{ credential: string }>(
        "SELECT credential FROM credentials WHERE owner = ? AND provider = ?",
        owner,
        provider,
      )
      .toArray()[0];
    return row === undefined ? undefined : parseStoredCredential(row.credential);
  }

  #write(owner: string, provider: string, credential: Credential): CredentialSummary {
    const updatedAt = Date.now();
    if (provider === CLOUDFLARE_KEY || provider === GITHUB_BILLING_KEY || provider === "github") {
      this.#nextCostCheck = 0;
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO credentials (owner, provider, credential, updated_at) VALUES (?, ?, ?, ?)
			 ON CONFLICT (owner, provider) DO UPDATE SET credential = excluded.credential, updated_at = excluded.updated_at`,
      owner,
      provider,
      JSON.stringify(credential),
      updatedAt,
    );
    return credentialSummary(provider, credential, updatedAt);
  }

  async #locked<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.#locks.set(key, next);
    try {
      return await next;
    } finally {
      if (this.#locks.get(key) === next) {
        this.#locks.delete(key);
      }
    }
  }

  #owner(): string {
    return controlOwnerFromName(objectName(this.ctx), this.env.OWNER);
  }

  #origin(): string {
    const origin = this.ctx.storage.kv.get<string>("origin");
    if (origin === undefined) {
      throw new Error("Control has no public origin yet");
    }
    return origin;
  }

  /** `returnsTo` is where the sign-in ends once it worked, instead of on a page that says so. */
  async connectConnector(
    origin: string,
    id: string,
    {
      key,
      app,
      returnsTo,
      by,
    }: { key?: string; app?: OwnApp | "other"; returnsTo?: string; by?: AskedBy } = {},
  ): Promise<ConnectResult | { status: 400 | 404; error: string }> {
    const owner = this.#owner();
    const connector = this.connector(id);
    if (connector === undefined) {
      const known = this.connectorList().map((one) => one.id);
      return { status: 404, error: `Unknown connector ${id}; known: ${known.join(", ")}` };
    }
    const bearer =
      connector.auth === "bearer" ? (key ?? this.secret(owner, `connector:${id}`)) : undefined;
    if (
      connector.auth === "bearer" &&
      (bearer === undefined || bearer.trim() === "" || !isHeaderValue(bearer))
    ) {
      return { status: 400, error: `${id} needs an API key (--key-cmd)` };
    }
    const { kv } = this.ctx.storage;
    kv.put("origin", origin);
    await this.lifecycle.start();
    if (returnsTo === undefined) {
      kv.delete(`connectorReturn:${id}`);
    } else {
      kv.put(`connectorReturn:${id}`, returnsTo);
    }
    if (by === undefined) {
      kv.delete(`connectorAsked:${id}`);
    } else {
      kv.put(`connectorAsked:${id}`, by);
    }
    if (connector.client !== undefined) {
      const given = app === "other" ? this.#otherApp(connector) : app;
      if (given !== undefined) {
        this.#write(owner, appKey(connector), { type: "api_key", key: JSON.stringify(given) });
      }
      if (given === undefined && (await this.#appToSignIn(connector)) === undefined) {
        const { name, setup, guide } = APPS[connector.client.app];
        const hasOther = this.#otherApp(connector) !== undefined;
        const redirectUri = this.connectors.callbackUrl();
        return { state: "not connected", needsApp: { name, setup, guide, redirectUri, hasOther } };
      }
      return this.connectors.connect(connector);
    }
    if (bearer === undefined) {
      return this.connectors.connect(connector);
    }
    this.#write(owner, `connector:${id}`, { type: "api_key", key: bearer });
    return this.connectors.connect(connector, bearer);
  }

  /** The owner's app that a connection's sign-in goes through. One account's connections share it. */
  #ownApp(connector: Connector): OwnApp | undefined {
    return parseOwnApp(this.secret(this.#owner(), appKey(connector)));
  }

  /** Whether a connection through its account's app is signed in, which another app would end. */
  async #isAppInUse(connector: Connector): Promise<boolean> {
    await this.lifecycle.start();
    const matchingConnectors = this.connectorList().filter(
      (one) => one.client !== undefined && appKey(one) === appKey(connector),
    );
    const tokens = await Promise.all(
      matchingConnectors.map((one) => this.connectors.oauthAccessToken(one.id)),
    );
    return tokens.some((token) => token !== undefined);
  }

  /**
   * The app for a new sign-in. Google lets only the account that made a personal app through it, and doesn't come back to
   * say so, so another account's app counts once a sign-in through it has worked.
   */
  async #appToSignIn(connector: Connector): Promise<OwnApp | undefined> {
    const own = this.#ownApp(connector);
    const isBorrowed = own !== undefined && own.id === this.#otherApp(connector)?.id;
    return isBorrowed && !(await this.#isAppInUse(connector)) ? undefined : own;
  }

  /** One they gave for another account at the same provider. */
  #otherApp(connector: Connector): OwnApp | undefined {
    const other = this.ctx.storage.sql
      .exec<{ provider: string }>(
        "SELECT provider FROM credentials WHERE owner = ? AND provider LIKE ? AND provider <> ? ORDER BY updated_at DESC LIMIT 1",
        this.#owner(),
        `connector:app:${connector.client?.app}%`,
        appKey(connector),
      )
      .toArray()[0]?.provider;
    return other === undefined ? undefined : parseOwnApp(this.secret(this.#owner(), other));
  }

  /** Ends a connector's sign-in. One the owner added goes altogether. */
  async disconnectConnector(id: string): Promise<{ removed: boolean }> {
    await this.lifecycle.start();
    const owner = this.#owner();
    const [registered] = await Promise.all([
      this.connectors.disconnect(id),
      forgetDraftFiles(this.env.FILES, owner, id),
      this.#senders.disconnect(id),
    ]);
    this.deleteCredential(owner, senderAppKey(id));
    const stored = this.secret(owner, `connector:${id}`) !== undefined;
    this.deleteCredential(owner, `connector:${id}`);
    const { rowsWritten } = this.ctx.storage.sql.exec(
      "DELETE FROM added_connectors WHERE id = ?",
      id,
    );
    return { removed: registered || stored || rowsWritten > 0 };
  }

  /** The built-in connectors (with any saved access override), then those this owner added. */
  connectorList(): Array<Connector> {
    const stored = this.ctx.storage.sql
      .exec<{ connector: string }>("SELECT connector FROM added_connectors ORDER BY created_at")
      .toArray()
      // oxlint-disable-next-line typescript/no-unsafe-return -- Written by `addConnector` alone.
      .map(({ connector }): Connector => JSON.parse(connector));
    const overrides = new Map(
      stored.filter(({ id }) => connectorById(id) !== undefined).map((one) => [one.id, one.access]),
    );
    const builtIns = CONNECTORS.map((one) => {
      const access = overrides.get(one.id);
      return access === undefined ? one : { ...one, access };
    });
    const added = stored.filter(({ id }) => connectorById(id) === undefined);
    return [...builtIns, ...added];
  }

  connector(id: string): Connector | undefined {
    const [row] = this.ctx.storage.sql
      .exec<{ connector: string }>("SELECT connector FROM added_connectors WHERE id = ?", id)
      .toArray();
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Written by `addConnector` alone.
    const saved = row === undefined ? undefined : (JSON.parse(row.connector) as Connector);
    const builtIn = connectorById(id);
    if (builtIn !== undefined) {
      return saved === undefined ? builtIn : { ...builtIn, access: saved.access };
    }
    return saved;
  }

  /** Adds an MCP server of the owner's, or saves a connector's updated access. Connecting it is a step of its own. */
  async addConnector(connector: Connector): Promise<void> {
    const prev =
      connectorById(connector.id) === undefined ? this.connector(connector.id) : undefined;
    const originChanged =
      prev !== undefined && new URL(prev.url).origin !== new URL(connector.url).origin;
    this.ctx.storage.sql.exec(
      `INSERT INTO added_connectors (id, connector, created_at) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET connector = excluded.connector`,
      connector.id,
      JSON.stringify(connector),
      Date.now(),
    );
    if (originChanged) {
      const owner = this.#owner();
      this.deleteCredential(owner, `connector:${connector.id}`);
      this.deleteCredential(owner, senderAppKey(connector.id));
      await this.#senders.disconnect(connector.id);
      await this.lifecycle.start();
      await this.connectors.disconnect(connector.id);
    }
  }

  deleteCredential(owner: string, provider: string): void {
    this.ctx.storage.sql.exec(
      "DELETE FROM credentials WHERE owner = ? AND provider = ?",
      owner,
      provider,
    );
    this.#forgetLimits(owner, provider);
    if (provider === "github") {
      this.#forgetRepositories(owner);
    }
    this.ctx.storage.kv.delete(`${CATALOGUE}${provider}`);
    this.#askedForModels.delete(provider);
  }

  async connectorStatus(): Promise<Array<ConnectorStatusRow>> {
    await this.lifecycle.start();
    const rows = await this.connectors.status();
    return rows.map((row) => {
      const connector = this.connector(row.id);
      return connector === undefined || !isGmail(connector)
        ? row
        : { ...row, sender: this.#senders.of(row.id)?.address ?? null };
    });
  }

  /** Starts the owner's own sign-in to Gmail, through which goes out what they approve, or says what it needs first. */
  async connectSender(
    origin: string,
    connector: string,
    of: { app?: OwnApp; returnsTo?: string },
  ): Promise<{ authUrl: string } | { needsApp: SenderSetup }> {
    this.ctx.storage.kv.put("origin", origin);
    return this.#senders.connect(connector, of);
  }

  async disconnectSender(connector: string): Promise<{ removed: boolean }> {
    return { removed: await this.#senders.disconnect(connector) };
  }

  // Agents that run since before the last release ask for it.
  hasSender(connector: string): boolean {
    return this.senderAddress(connector) !== undefined;
  }

  senderAddress(connector: string): string | undefined {
    return this.#senders.of(connector)?.address;
  }

  /** For `Egress` alone: a token that sends, given only for an email that its owner approved. */
  async senderToken(
    connector: string,
    call: ApprovedCall,
    stale?: string,
  ): Promise<{ token: string } | { problem: string }> {
    return this.#isApprovedToSend(connector, call)
      ? this.#senders.token(connector, stale)
      : { problem: "There is no approval for this email." };
  }

  /** Whether this is the one time that an approval may be used to send. */
  claimSend(connector: string, call: ApprovedCall): boolean {
    return (
      this.#isApprovedToSend(connector, call) &&
      this.ctx.storage.sql.exec(
        "UPDATE approvals SET sent_at = ? WHERE agent_id = ? AND task_id = ? AND key = ? AND sent_at IS NULL",
        Date.now(),
        call.agentId,
        call.taskId,
        call.key,
      ).rowsWritten > 0
    );
  }

  #isApprovedToSend(connector: string, { agentId, taskId, key }: ApprovedCall): boolean {
    const card = this.approvedCard(agentId, taskId, key);
    const mail = card?.draftJson === undefined ? {} : parseJsonObject(card.draftJson);
    return mail["isOwnSend"] === true && mail["connection"] === connector;
  }

  async connectorCatalog(): Promise<Array<CatalogTool>> {
    await this.lifecycle.start();
    return this.connectors.catalog();
  }

  /** For an `Agent`: which of its owner's connections don't work, and why. */
  async connectorProblems(): Promise<Array<ConnectionProblem>> {
    await this.lifecycle.start();
    return this.connectors.problems();
  }

  /** For an `Agent` cold start: catalog, list and connection problems in a single RPC and discovery pass. */
  async agentConnections(): Promise<{
    catalog: Array<CatalogTool>;
    connectors: Array<Connector>;
    problems: Array<ConnectionProblem>;
  }> {
    await this.lifecycle.start();
    const { catalog, problems } = await this.connectors.agentInfo();
    return { catalog, connectors: this.connectorList(), problems };
  }

  async requestApproval(agentId: string, ask: ApprovalAsk): Promise<ApprovalDecision | undefined> {
    const now = Date.now();
    const inserted = this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO approvals (key, agent_id, task_id, tool, arguments, draft, until, created_at, owner, requester, alert_at, prompts, result_task_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ask.key,
      agentId,
      ask.taskId,
      ask.tool,
      ask.argumentsJson,
      ask.draftJson ?? null,
      ask.until,
      now,
      ask.owner,
      ask.requester,
      now,
      ask.prompts === undefined ? null : JSON.stringify(ask.prompts),
      ask.resultTaskId ?? null,
    ).rowsWritten;
    this.#syncAgentApprovalCount(agentId);
    await this.#approvalAlerts.arm(inserted > 0);
    if (inserted > 0) {
      return undefined;
    }
    const existing = this.ctx.storage.sql
      .exec<{ decision: string | null }>(
        "SELECT decision FROM approvals WHERE agent_id = ? AND task_id = ? AND key = ? AND withdrawn_at IS NULL",
        agentId,
        ask.taskId,
        ask.key,
      )
      .toArray()[0];
    if (existing?.decision) {
      const decision = parseDecision(existing.decision);
      if (decision !== undefined) {
        this.markApprovalDelivered(agentId, ask.taskId, ask.key);
        return decision;
      }
    }
    return undefined;
  }

  /** What the card of a call that its owner approved showed next to its arguments; undefined unless they approved it. */
  approvedCard(
    agentId: string,
    taskId: string,
    key: string,
  ): { draftJson?: string; edit?: MailEdit } | undefined {
    const now = Date.now();
    const row = this.ctx.storage.sql
      .exec<{
        decision: string | null;
        draft: string | null;
        delivered_at: number | null;
        withdrawn_at: number | null;
        until: number;
      }>(
        "SELECT decision, draft, delivered_at, withdrawn_at, until FROM approvals WHERE agent_id = ? AND task_id = ? AND key = ?",
        agentId,
        taskId,
        key,
      )
      .toArray()[0];
    if (row === undefined || row.until <= now) {
      return undefined;
    }
    const decision = row.decision === null ? undefined : parseDecision(row.decision);
    const phase = approvalPhaseOf(
      {
        until: row.until,
        ...(decision !== undefined && { decision }),
        ...(row.delivered_at !== null && { deliveredAt: row.delivered_at }),
        ...(row.withdrawn_at !== null && { withdrawnAt: row.withdrawn_at }),
      },
      now,
    );
    if ((phase.kind !== "decided" && phase.kind !== "delivered") || !phase.decision.allow) {
      return undefined;
    }
    return {
      ...(row.draft !== null && { draftJson: row.draft }),
      ...(phase.decision.edit !== undefined && { edit: phase.decision.edit }),
    };
  }

  approvals(pendingOnly: boolean): Array<ApprovalRecord> {
    return this.#approvalRows(pendingOnly ? "pending" : "history");
  }

  #approvalRows(kind: "pending" | "history" | "undelivered"): Array<ApprovalRecord> {
    const query = {
      pending:
        "WHERE decision IS NULL AND withdrawn_at IS NULL AND until > ? ORDER BY created_at DESC",
      undelivered:
        "WHERE decision IS NOT NULL AND delivered_at IS NULL AND withdrawn_at IS NULL AND until > ?",
      history: "WHERE ? IS NOT NULL ORDER BY created_at DESC LIMIT 100",
    };
    return this.ctx.storage.sql
      .exec<{
        key: string;
        agent_id: string;
        task_id: string;
        tool: string;
        arguments: string;
        draft: string | null;
        until: number;
        created_at: number;
        decision: string | null;
        delivered_at: number | null;
        withdrawn_at: number | null;
        owner: string | null;
        requester: string | null;
        prompts: string | null;
      }>(`SELECT * FROM approvals ${query[kind]}`, Date.now())
      .toArray()
      .map((row) => {
        const owner = this.#owner();
        const record: ApprovalRecord = {
          owner: row.owner ?? owner,
          requester: row.requester ?? row.owner ?? owner,
          ...storedPrompts(row.prompts),
          key: row.key,
          agentId: row.agent_id,
          taskId: row.task_id,
          tool: row.tool,
          argumentsJson: row.arguments,
          until: row.until,
          createdAt: row.created_at,
        };
        if (row.draft !== null) {
          record.draftJson = row.draft;
        }
        if (row.decision !== null) {
          const decision = parseDecision(row.decision);
          if (decision !== undefined) {
            record.decision = decision;
          }
        }
        if (row.withdrawn_at !== null) {
          record.withdrawnAt = row.withdrawn_at;
        }
        if (row.delivered_at !== null) {
          record.deliveredAt = row.delivered_at;
        }
        return record;
      });
  }

  /** What every reader of this tool result can see, without the private request, service login or decision text. */
  approvalOutcomes(agent: string, task: string): Array<ApprovalOutcome> {
    const now = Date.now();
    return this.ctx.storage.sql
      .exec<{
        tool: string;
        owner: string | null;
        decision: string | null;
        delivered_at: number | null;
        withdrawn_at: number | null;
        until: number;
        prompts: string | null;
      }>(
        `SELECT tool, owner, decision, delivered_at, withdrawn_at, until, prompts FROM approvals
      WHERE agent_id = ? AND COALESCE(result_task_id, task_id) = ? ORDER BY created_at, rowid`,
        agent,
        task,
      )
      .toArray()
      .flatMap((row): Array<ApprovalOutcome> => {
        const decision = row.decision === null ? undefined : parseDecision(row.decision);
        if (row.withdrawn_at === null && row.decision !== null && decision === undefined) {
          return [];
        }
        const phase = approvalPhaseOf(
          {
            until: row.until,
            ...(decision !== undefined && { decision }),
            ...(row.delivered_at !== null && { deliveredAt: row.delivered_at }),
            ...(row.withdrawn_at !== null && { withdrawnAt: row.withdrawn_at }),
          },
          now,
        );
        const outcome = approvalOutcomeOf(phase);
        if (outcome === undefined) {
          return [];
        }
        return [
          {
            tool: row.tool,
            owner: row.owner ?? this.#owner(),
            ...storedPrompts(row.prompts),
            ...outcome,
          },
        ];
      });
  }

  #onlyCall(key: string): AskingCall | undefined {
    if (!WHOLE_KEY.test(key)) {
      return undefined;
    }
    const asked = this.ctx.storage.sql
      .exec<AskingCall>(
        "SELECT agent_id AS agentId, task_id AS taskId FROM approvals WHERE key = ? LIMIT 2",
        key,
      )
      .toArray();
    return onlyCall(asked, key);
  }

  decide(
    prefix: string,
    allow: boolean,
    reason?: string,
    of?: AskingCall,
    slackActor?: string,
    edit?: MailEdit,
  ): DecidedApproval | { conflict: string } {
    try {
      return this.#decide(prefix, allow, reason, of, slackActor, edit);
    } catch (error) {
      if (error instanceof Error && error.name === "ApprovalConflict") {
        return { conflict: error.message };
      }
      throw error;
    }
  }

  #decide(
    prefix: string,
    allow: boolean,
    reason?: string,
    of?: AskingCall,
    slackActor?: string,
    edit?: MailEdit,
  ): DecidedApproval {
    const now = Date.now();
    const { agentId, taskId, key, tool, argumentsJson, draftJson, decision } = approvalToDecide(
      { pending: this.approvals(true), recent: this.#approvalRows("undelivered") },
      { prefix, allow, of: of ?? this.#onlyCall(prefix) },
      now,
    );
    const requestedChanges =
      edit === undefined
        ? undefined
        : changesOn({ argumentsJson, ...(draftJson !== undefined && { draftJson }) }, edit);
    if (
      decision !== undefined &&
      JSON.stringify(requestedChanges ?? null) !== JSON.stringify(decision.edit ?? null)
    ) {
      throw new ApprovalConflict(
        decision.edit !== undefined
          ? "This call was already approved with different edits."
          : "This call was already approved without edits.",
      );
    }
    const made = decision ?? {
      allow,
      at: now,
      ...(reason && { reason }),
      ...(requestedChanges !== undefined && { edit: requestedChanges }),
    };
    if (decision === undefined) {
      this.ctx.storage.sql.exec(
        "UPDATE approvals SET decision = ?, slack_actor = ? WHERE agent_id = ? AND task_id = ? AND key = ? AND decision IS NULL AND withdrawn_at IS NULL AND delivered_at IS NULL",
        JSON.stringify(made),
        slackActor ?? null,
        agentId,
        taskId,
        key,
      );
      this.#slackCards.changed();
      this.#syncAgentApprovalCount(agentId);
    }
    return {
      decision: made,
      agentId,
      taskId,
      key,
      tool,
      argumentsJson,
      ...(draftJson !== undefined && { draftJson }),
    };
  }

  /** Puts aside the calls of an agent that wait for its owner, who wrote to it instead. The agent still has to be told. */
  overtakeApprovals(
    agentId: string,
    waiting?: ReadonlyArray<Pick<ApprovalAsk, "taskId" | "key">>,
  ): Array<Pick<ApprovalAsk, "taskId" | "key">> {
    const made: ApprovalDecision = { allow: false, wrote: true, at: Date.now() };
    const selected = waiting === undefined ? null : JSON.stringify(waiting);
    const calls = this.ctx.storage.sql
      .exec<Pick<ApprovalAsk, "taskId" | "key">>(
        `UPDATE approvals SET decision = coalesce(decision, ?) WHERE agent_id = ? AND withdrawn_at IS NULL
         AND until > ? AND delivered_at IS NULL AND (decision IS NULL OR json_extract(decision, '$.wrote') = 1)
         AND (? IS NULL OR (task_id, key) IN (SELECT json_extract(value, '$.taskId'), json_extract(value, '$.key') FROM json_each(?)))
         RETURNING task_id AS taskId, key`,
        JSON.stringify(made),
        agentId,
        made.at,
        selected,
        selected,
      )
      .toArray();
    if (calls.length > 0) {
      this.#slackCards.changed();
      this.#syncAgentApprovalCount(agentId);
    }
    return calls;
  }

  markApprovalDelivered(agentId: string, taskId: string, key: string): void {
    this.ctx.storage.sql.exec(
      "UPDATE approvals SET delivered_at = COALESCE(delivered_at, ?) WHERE agent_id = ? AND task_id = ? AND key = ? AND decision IS NOT NULL AND withdrawn_at IS NULL",
      Date.now(),
      agentId,
      taskId,
      key,
    );
    this.#slackCards.changed();
  }

  async #resolveSlackBotToken(owner: string): Promise<string | undefined> {
    const own = this.slackBotToken(owner);
    if (own !== undefined) {
      return own;
    }
    if (owner !== this.env.OWNER) {
      return exports.Control.getByName("control").slackBotToken(this.env.OWNER);
    }
    return undefined;
  }

  /**
   * Sends a notification with `words` to the devices that asked for them, and the owner a direct message in Slack,
   * whose thread then reaches the agent, unless a signed-in device took the notification. A new message each time,
   * as Slack need not notify about a reply in a thread.
   */
  async #messageOwner(
    agentId: string,
    {
      text,
      blocks,
      words,
      active,
    }: { text: string; blocks: Array<SlackBlock>; words: string; active?: () => boolean },
    onSent: (sent?: SlackPostResult) => void = () => {},
  ): Promise<Delivery> {
    const { delivery, inSlack } = await tellOwner({
      notify: () => this.#push(agentId, words, active),
      slack: () => this.#messageInSlack(agentId, text, blocks, onSent, active),
    });
    if (delivery.kind === "delivered" && !inSlack) {
      onSent();
    }
    return delivery;
  }

  async #messageInSlack(
    target: string | { signal: AbortSignal; active: () => boolean },
    text: string,
    blocks?: Array<SlackBlock>,
    onSent?: (sent: SlackPostResult) => void,
    active?: () => boolean,
  ): Promise<Delivery> {
    const owner = this.#owner();
    const delivery = await deliverToOwner({
      post: async () => {
        const [botToken, directoryUser] = await Promise.all([
          this.#resolveSlackBotToken(owner),
          exports.Directory.getByName("directory").user(owner),
        ]);
        const user = slackPerson(directoryUser);
        if (botToken === undefined || user === undefined || active?.() === false) {
          return undefined;
        }
        if (typeof target !== "string") {
          target.signal.throwIfAborted();
          return target.active()
            ? slackPostMessage({ botToken, user, text, signal: target.signal })
            : undefined;
        }
        return slackPostMessage({ botToken, user, text: slackEscape(text), blocks });
      },
      keep: (sent) => {
        onSent?.(sent);
        const { channel, ts } = sent;
        if (channel !== undefined && ts !== undefined) {
          if (typeof target === "string") {
            this.bindSlackThread(channel, ts, owner, target);
          } else {
            this.ctx.storage.kv.put(jobThread(channel, ts), true);
          }
        }
      },
      register: async ({ channel, ts }) => {
        if (channel !== undefined && ts !== undefined) {
          await exports.Directory.getByName("directory").bindSlackThreadOwner(channel, ts, owner);
        }
      },
    });
    if (delivery.kind !== "delivered") {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "slack_message_failed",
          agentId: typeof target === "string" ? target : undefined,
          ...delivery,
        }),
      );
    }
    return delivery;
  }

  /** What the owner wrote for `key` and has not sent: its message as JSON, and when it was written. */
  draft(key: string): { message: string; at: number } | undefined {
    return this.ctx.storage.sql
      .exec<{ message: string; at: number }>(
        "SELECT message, at FROM drafts WHERE owner = ? AND key = ?",
        this.#owner(),
        key,
      )
      .toArray()[0];
  }

  /** Keeps `draft` unless a newer one is kept already; an empty one dates the clearing. */
  keepDraft(key: string, draft: { message: string; at: number }): void {
    const { sql } = this.ctx.storage;
    sql.exec(
      `INSERT INTO drafts (owner, key, message, at) VALUES (?, ?, ?, ?)
       ON CONFLICT (owner, key) DO UPDATE SET message = excluded.message, at = excluded.at
       WHERE excluded.at >= drafts.at`,
      this.#owner(),
      key,
      draft.message,
      draft.at,
    );
    this.#invalidateDrafts();
  }

  /** Forgets the text but remembers the revision so a retried save cannot restore it. */
  dropDraft(key: string, revision?: string): void {
    this.#invalidateDrafts();
    if (revision !== undefined) {
      this.ctx.storage.sql.exec(
        `UPDATE draft_versions SET message = '[]'
         WHERE owner = ? AND key = ? AND revision = ? AND message <> '[]'`,
        this.#owner(),
        key,
        revision,
      );
      return;
    }
    this.ctx.storage.sql.exec(
      "UPDATE drafts SET message = '[]', at = at + 1 WHERE owner = ? AND key = ?",
      this.#owner(),
      key,
    );
  }

  #adoptDraft(key: string) {
    const draft = this.draft(key);
    if (draft === undefined || draft.message === "[]") {
      return;
    }
    this.ctx.storage.sql.exec(
      "INSERT INTO draft_versions VALUES (?, ?, ?, ?)",
      this.#owner(),
      key,
      crypto.randomUUID(),
      draft.message,
    );
    this.dropDraft(key);
  }

  #draftCount(key: string) {
    return this.ctx.storage.sql
      .exec<{ n: number }>(
        "SELECT count(*) AS n FROM draft_versions WHERE owner = ? AND key = ? AND message <> '[]'",
        this.#owner(),
        key,
      )
      .one().n;
  }

  /** Prefers the revision in this editor, then the newest, or cycles to the next older copy. */
  draftVersion(key: string, revision: string, next: boolean) {
    this.#adoptDraft(key);
    const row = this.ctx.storage.sql
      .exec<{ message: string; revision: string }>(
        `SELECT message, revision FROM draft_versions WHERE owner = ? AND key = ? AND message <> '[]'
       ORDER BY ${
         next
           ? "rowid < (SELECT rowid FROM draft_versions WHERE owner = ? AND key = ? AND revision = ?) DESC"
           : "revision = ? DESC"
       }, rowid DESC LIMIT 1`,
        this.#owner(),
        key,
        ...(next ? [this.#owner(), key] : []),
        revision,
      )
      .toArray()[0];
    return {
      message: row?.message ?? "[]",
      revision: row?.revision ?? "",
      count: this.#draftCount(key),
    };
  }

  /** Consumes only the edited revision. Two edits of the same base leave both drafts recoverable. */
  editDraft(
    key: string,
    edit: { message: string; base: string; revision: string; replaces: ReadonlyArray<string> },
  ) {
    this.#adoptDraft(key);
    if (edit.message !== "[]") {
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO draft_versions VALUES (?, ?, ?, ?)",
        this.#owner(),
        key,
        edit.revision,
        edit.message,
      );
    }
    this.dropDraft(key, edit.base);
    for (const revision of edit.replaces) {
      // One that is still on its way finds its place taken.
      this.ctx.storage.sql.exec(
        `INSERT INTO draft_versions VALUES (?, ?, ?, '[]')
         ON CONFLICT (owner, key, revision) DO UPDATE SET message = '[]'`,
        this.#owner(),
        key,
        revision,
      );
    }
    this.#invalidateDrafts();
    return { count: this.#draftCount(key) };
  }

  /** The key browsers subscribe with, made the first time one asks. */
  async pushKey(): Promise<string> {
    return (await this.#pushKeys()).publicKey;
  }

  #pushKeys(): Promise<PushKeys> {
    return this.#locked("web-push", async () => {
      const kept = this.secret(this.#owner(), "web-push");
      if (kept !== undefined) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only this method writes that credential.
        return JSON.parse(kept) as PushKeys;
      }
      const made = await makePushKeys();
      this.#write(this.#owner(), "web-push", { type: "api_key", key: JSON.stringify(made) });
      return made;
    });
  }

  /**
   * Has `device` notified of what the owner is told from now on, and of no more than that something waits once
   * its sign-in has ended at `until`. With `tellsIt`, only if it gets a first notification that says so; without,
   * for a device that is notified already and shows that it is still signed in.
   */
  async addPushDevice(
    device: PushDevice,
    until: number | undefined,
    tellsIt: boolean,
    sessionId?: string,
  ): Promise<Delivery> {
    if (!tellsIt && !this.hasPushDevice(device.endpoint)) {
      return { kind: "unavailable", why: "Notifications are off for this device" };
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO push_devices (owner, endpoint, p256dh, auth, created_at, until, session_id) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (owner, endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, until = excluded.until, session_id = excluded.session_id`,
      this.#owner(),
      device.endpoint,
      device.p256dh,
      device.auth,
      Date.now(),
      until ?? null,
      sessionId ?? null,
    );
    if (!tellsIt) {
      return { kind: "delivered" };
    }
    const first = await this.#pushTo([{ ...device, until: until ?? null }], {
      title: "Notifications are on",
      body: "You’ll get a notification here when an agent asks you something, fails or needs your approval.",
      url: "/",
      needing: this.#needing(),
    });
    if (first.kind !== "delivered") {
      this.removePushDevice(device.endpoint);
    }
    return first;
  }

  removePushDevice(endpoint: string): void {
    this.ctx.storage.sql.exec(
      "DELETE FROM push_devices WHERE owner = ? AND endpoint = ?",
      this.#owner(),
      endpoint,
    );
  }

  /** Removes Web Push subscriptions bound to a revoked browser session, or all session-bound ones when omitted. */
  removePushDevicesForSession(sessionId?: string): void {
    if (sessionId === undefined) {
      this.ctx.storage.sql.exec(
        "DELETE FROM push_devices WHERE owner = ? AND session_id IS NOT NULL",
        this.#owner(),
      );
      this.listEvents.revokeSession();
      return;
    }
    this.ctx.storage.sql.exec(
      "DELETE FROM push_devices WHERE owner = ? AND session_id = ?",
      this.#owner(),
      sessionId,
    );
    this.listEvents.revokeSession(sessionId);
  }

  /** Whether `endpoint` is told what the owner is told. */
  hasPushDevice(endpoint: string): boolean {
    return (
      this.ctx.storage.sql
        .exec(
          "SELECT 1 FROM push_devices WHERE owner = ? AND endpoint = ?",
          this.#owner(),
          endpoint,
        )
        .toArray().length > 0
    );
  }

  /** Notifies every device of the owner's about `agentId`, under its name; none of someone who may no longer sign in. */
  async #push(agentId: string, words: string, active?: () => boolean): Promise<Notified> {
    const owner = this.#owner();
    const user = await exports.Directory.getByName("directory").user(owner);
    if (user?.disabledAt !== undefined) {
      return { kind: "unavailable", why: "This user is disabled", inFull: false };
    }
    const devices = this.ctx.storage.sql
      .exec<PushDevice & { until: number | null }>(
        "SELECT endpoint, p256dh, auth, until FROM push_devices WHERE owner = ?",
        owner,
      )
      .toArray();
    return this.#pushTo(
      devices,
      {
        title: this.agent(owner, agentId)?.name ?? agentId,
        body: words,
        url: `/a/${agentId}`,
        tag: agentId,
        needing: this.#needing(),
      },
      active,
    );
  }

  /** The number that the app's icon shows. */
  #needing(): number {
    const { rows } = this.#currentList(this.#owner());
    return countNeeding(Array.from(rows.values()), Date.now());
  }

  /** A device whose sign-in has ended is told only that something waits, not what or from whom. */
  async #pushTo(
    devices: ReadonlyArray<PushDevice & { until: number | null }>,
    message: { title: string; body: string; url: string; tag?: string; needing: number },
    active?: () => boolean,
  ): Promise<Notified> {
    if (devices.length === 0) {
      return { kind: "unavailable", why: "No device has notifications turned on", inFull: false };
    }
    const keys = await this.#pushKeys();
    const said = JSON.stringify(message);
    const hinted = JSON.stringify(SIGNED_OUT_PUSH);
    const sender = this.env.DOMAIN === "" ? this.env.WORKER_ORIGIN : `https://${this.env.DOMAIN}`;
    const results = await Promise.all(
      devices.map(async (device): Promise<{ pushed: Pushed; isSignedIn: boolean }> => {
        const isSignedIn = device.until === null || device.until > Date.now();
        try {
          const text = isSignedIn ? said : hinted;
          const request = await pushRequest(device, text, keys, sender, Date.now());
          if (active?.() === false) {
            return { pushed: "refused", isSignedIn };
          }
          const response = await fetch(request, { signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) });
          const pushed = pushedBy(response.status);
          if (pushed !== "delivered") {
            // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
            console.log(
              JSON.stringify({
                event: "push_not_delivered",
                status: response.status,
                host: new URL(device.endpoint).hostname,
                answer: (await response.text()).slice(0, 300),
              }),
            );
          }
          if (pushed === "gone") {
            this.removePushDevice(device.endpoint);
          }
          return { pushed, isSignedIn };
        } catch (error) {
          // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
          console.log(JSON.stringify({ event: "push_failed", error: formatError(error) }));
          return { pushed: "failed", isSignedIn };
        }
      }),
    );
    const took = results.filter(({ pushed }) => pushed === "delivered");
    if (took.length > 0) {
      return { kind: "delivered", inFull: took.some(({ isSignedIn }) => isSignedIn) };
    }
    return results.some(({ pushed }) => pushed === "failed")
      ? { kind: "failed", why: "A push service didn’t respond", inFull: false }
      : { kind: "unavailable", why: "No device accepted the notification", inFull: false };
  }

  async slackApprovalWriters({ agentId, taskId, key }: SlackCall): Promise<Array<SlackWriter>> {
    const raw = this.ctx.storage.sql
      .exec<{ prompts: string | null }>(
        "SELECT prompts FROM approvals WHERE agent_id = ? AND task_id = ? AND key = ?",
        agentId,
        taskId,
        key,
      )
      .toArray()[0]?.prompts;
    if (!raw) {
      return [];
    }
    const { prompts } = storedPrompts(raw);
    const owner = this.#owner();
    const page = agentPage({
      domain: this.env.DOMAIN,
      isPrimary: owner === this.env.OWNER,
      agentId,
    });
    return Promise.all(
      (prompts ?? []).map(async ({ author, entry }) => {
        const member =
          author === owner
            ? undefined
            : await exports.Directory.getByName("directory").user(author);
        const name =
          author === owner
            ? "you"
            : member?.disabledAt === undefined
              ? (member?.displayName ?? "a member")
              : "a member";
        return { name, ...(page !== undefined && { url: `${page}#m${entry}` }) };
      }),
    );
  }

  async #notify(ask: ApprovalNotice): Promise<Delivery> {
    const { agentId, active, sent } = ask;
    const name = this.agent(this.#owner(), agentId)?.name ?? agentId;
    const view = viewOf(ask);
    const blocks = buildApprovalBlocks({
      writers: await this.slackApprovalWriters(ask),
      url: agentPage({
        domain: this.env.DOMAIN,
        isPrimary: this.#owner() === this.env.OWNER,
        agentId,
      }),
      agentName: name,
      agentId,
      taskId: ask.taskId,
      view,
      key: ask.key,
    });
    return this.#messageOwner(
      agentId,
      {
        text: `${name}: ${view.title}`,
        blocks,
        active,
        words: pushedWords(
          [
            view.title,
            ...(view.why === undefined ? [] : [view.why]),
            ...view.fields.map(({ name, value }) => `${name}: ${value}`),
          ].join("\n"),
        ),
      },
      (posted) => {
        sent();
        if (posted !== undefined) {
          this.#slackCards.keep({ agentId, taskId: ask.taskId, key: ask.key }, posted);
        }
      },
    );
  }

  /** Answers what went wrong, if anything did. */
  async alertOwner(agentId: string, text: string): Promise<string | undefined> {
    const delivery = await this.#alert(agentId, text, false);
    return delivery.kind === "delivered" ? undefined : delivery.why;
  }

  #alert(agentId: string, text: string, isAsking: boolean, onSent?: () => void): Promise<Delivery> {
    const agent = this.agent(this.#owner(), agentId);
    const agentName = agent?.name ?? agentId;
    const url = agentPage({
      domain: this.env.DOMAIN,
      isPrimary: this.#owner() === this.env.OWNER,
      agentId,
    });
    const open = isAsking ? (this.agent(this.#owner(), agentId)?.asks ?? []) : [];
    const blocks = buildAlertBlocks({
      agentName,
      text,
      asks: { agentId, open },
      ...(url !== undefined && { url }),
    });
    return this.#messageOwner(
      agentId,
      {
        text: `${agentName}: ${text}`,
        blocks,
        words: pushedWords(text, isAsking && agent?.status !== "failed" ? "outcome" : "message"),
      },
      onSent,
    );
  }

  /**
   * Alerts the owner about a run that ended with entry `through`, unless they saw it or this message went out before.
   * False when it should be tried again.
   */
  async alertUnlessSeen(
    owner: string,
    agentId: string,
    through: number,
    text: string,
  ): Promise<boolean> {
    const { sql } = this.ctx.storage;
    const row = sql
      .exec<{ seen_through: number | null; told_through: number | null }>(
        "SELECT seen_through, told_through FROM agents WHERE owner = ? AND id = ?",
        owner,
        agentId,
      )
      .toArray()[0];
    if (Math.max(row?.seen_through ?? 0, row?.told_through ?? 0) >= through) {
      return true;
    }
    const delivery = await this.#alert(agentId, text, true, () => {
      sql.exec(
        "UPDATE agents SET told_through = ? WHERE owner = ? AND id = ?",
        through,
        owner,
        agentId,
      );
    });
    return delivery.kind !== "failed";
  }

  slackBotToken(owner: string): string | undefined {
    return this.secret(owner, "slack-bot");
  }

  slackSigningSecret(owner: string): string | undefined {
    return this.secret(owner, "slack-signing-secret");
  }

  bindSlackThread(channel: string, threadTs: string, owner: string, agentId: string): void {
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO slack_threads (channel, thread_ts, owner, agent_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      channel,
      threadTs,
      owner,
      agentId,
      Date.now(),
    );
  }

  slackThread(channel: string, threadTs: string): { agentId: string } | { job: true } | undefined {
    if (this.ctx.storage.kv.get(jobThread(channel, threadTs)) === true) {
      return { job: true };
    }
    const row = this.ctx.storage.sql
      .exec<{ agent_id: string }>(
        "SELECT agent_id FROM slack_threads WHERE channel = ? AND thread_ts = ?",
        channel,
        threadTs,
      )
      .toArray()[0];
    return row && { agentId: row.agent_id };
  }

  async postSlackReply(
    owner: string,
    channel: string,
    threadTs: string,
    text: string,
    blocksJson?: string,
    call?: SlackCall,
  ): Promise<boolean> {
    const botToken = await this.#resolveSlackBotToken(owner);
    if (botToken === undefined) {
      return false;
    }
    const parsed: unknown = blocksJson === undefined ? undefined : JSON.parse(blocksJson);
    const blocks = Array.isArray(parsed) ? parsed.filter(isJsonObject) : undefined;
    for (const chunk of blocks ? [text] : chunkSlackText(text)) {
      const result = await slackPostMessage({
        botToken,
        channel,
        threadTs,
        text: chunk,
        ...(blocks && { blocks }),
      });
      if (!result.ok) {
        if (result.error && !transientSlackError(result.error)) {
          return false;
        }
        throw new Error(`Slack chat.postMessage failed: ${result.error ?? "unknown"}`);
      }
      if (call) {
        this.#slackCards.keep(call, result);
      }
    }
    return true;
  }

  /** A stopped tool cannot act on a later decision, even if a new run asks for the same arguments. */
  withdrawApprovals(agentId: string, tasks: ReadonlyArray<string>, status: AgentRunState): void {
    let changed = false;
    for (const taskId of tasks) {
      const result = this.ctx.storage.sql.exec(
        `UPDATE approvals SET withdrawn_at = ? WHERE agent_id = ? AND task_id = ?
         AND decision IS NULL AND withdrawn_at IS NULL AND until > ?`,
        Date.now(),
        agentId,
        taskId,
        Date.now(),
      );
      if (result.rowsWritten > 0) {
        changed = true;
      }
    }
    if (changed) {
      this.#slackCards.changed();
      this.#syncAgentApprovalCount(agentId, status);
    }
  }

  /** True when the call already picked up a decision on wake, before the signal reached it. */
  closeUndelivered(agentId: string, taskId: string, key: string): boolean {
    const delivered =
      this.ctx.storage.sql.exec(
        `UPDATE approvals SET withdrawn_at = COALESCE(withdrawn_at, ?) WHERE agent_id = ? AND task_id = ? AND key = ? AND delivered_at IS NULL`,
        Date.now(),
        agentId,
        taskId,
        key,
      ).rowsWritten === 0;
    if (!delivered) {
      this.#invalidateApprovals();
      this.#slackCards.changed();
    }
    return delivered;
  }

  #noteListChange(id: string): void {
    this.#listChanges.change(id);
    this.listEvents.poke();
  }

  #invalidateDrafts(): void {
    this.#drafts = undefined;
    this.listEvents.poke();
  }

  #invalidateApprovals(): void {
    this.#pending = undefined;
    this.listEvents.poke();
  }

  #syncAgentApprovalCount(agentId: string, status: AgentRunState = "running"): void {
    this.#invalidateApprovals();
    const row = this.ctx.storage.sql
      .exec<{ count: number; latest: number | null }>(
        "SELECT COUNT(*) AS count, MAX(created_at) AS latest FROM approvals WHERE agent_id = ? AND decision IS NULL AND withdrawn_at IS NULL AND until > ?",
        agentId,
        Date.now(),
      )
      .toArray()[0];
    this.#setAgentApprovalCount(agentId, row?.count ?? 0, status, row?.latest ?? 0);
  }

  #setAgentApprovalCount(
    agentId: string,
    count: number,
    status: AgentRunState,
    latest: number,
  ): void {
    this.ctx.storage.sql.exec(
      "UPDATE agents SET needs_at = CASE WHEN ? > COALESCE(needs_at, 0) THEN ? ELSE needs_at END, pending_approvals = ?, status = CASE WHEN ? > 0 THEN 'waiting_approval' WHEN status = 'waiting_approval' THEN ? ELSE status END, updated_at = ? WHERE id = ?",
      latest,
      latest,
      count,
      count,
      status,
      Date.now(),
      agentId,
    );
    this.#noteListChange(agentId);
  }

  /** The agent's current envd login, for Egress. Cleared when the machine is paused or removed. */
  e2bAccess(agentId: string, change?: E2bAccess | null): E2bAccess | undefined {
    const key = `e2b:${agentId}`;
    if (change === undefined) {
      return this.ctx.storage.kv.get<E2bAccess>(key);
    }
    if (change === null) {
      this.ctx.storage.kv.delete(key);
    } else {
      this.ctx.storage.kv.put(key, change);
    }
    return undefined;
  }

  #e2bBuilds = new Map<number, { key: string; ready: Promise<string> }>();

  async ensureE2bTemplate(memoryMib: number): Promise<void> {
    const key = this.e2bKey();
    if (!key) {
      throw new Error(E2B_NO_KEY);
    }
    const prior = this.#e2bBuilds.get(memoryMib);
    if (prior?.key === key) {
      await prior.ready;
      return;
    }
    const ready = ensureE2bTemplate(key, memoryMib);
    this.#e2bBuilds.set(memoryMib, { key, ready });
    try {
      await ready;
    } finally {
      if (this.#e2bBuilds.get(memoryMib)?.ready === ready) {
        this.#e2bBuilds.delete(memoryMib);
      }
    }
  }

  /** For the stateless Worker making requests to api.e2b.dev. Migrates any legacy global request secret to the platform key. */
  e2bKey(): string | undefined {
    const key = this.secret(this.#owner(), "e2b")?.trim();
    if (key) {
      return key;
    }
    const secret = this.#secrets.globalSecret("E2B_API_KEY");
    const use = secret?.use;
    if (
      use?.kind !== "proxy" ||
      !use.hosts.includes("api.e2b.dev") ||
      !("header" in use) ||
      !/^x-api-key\s*:\s*\{secret\}$/i.test(use.header.trim())
    ) {
      return undefined;
    }
    const migrated = secret?.value.trim();
    if (!migrated) {
      return undefined;
    }
    this.#write(this.#owner(), "e2b", { type: "api_key", key: migrated });
    this.#secrets.remove("E2B_API_KEY", undefined);
    return migrated;
  }

  /** The only Sailbox ID this agent may address via Egress. */
  sailboxAccess(agentId: string, change?: string | null): string | undefined {
    const key = `sailbox:${agentId}`;
    if (change === undefined) {
      return this.ctx.storage.kv.get<string>(key);
    }
    if (change === null) {
      this.ctx.storage.kv.delete(key);
    } else {
      this.ctx.storage.kv.put(key, change);
    }
    return undefined;
  }

  /** For stateless Sailbox management requests. Moves the service's original benchmark key out of guest-facing secrets. */
  sailboxKey(): string | undefined {
    const key = this.secret(this.#owner(), "sailbox")?.trim();
    if (key) {
      return key;
    }
    const serviceRepo = this.env.SERVICE_REPO?.trim() ?? "";
    if (serviceRepo === "") {
      return undefined;
    }
    const name = "SAIL_API_KEY";
    const secret = this.#secrets
      .valuesForRepoOnly(serviceRepo)
      .find((value) => value.name === name);
    const use = secret?.use;
    if (
      !secret ||
      secret.repos?.length !== 1 ||
      use?.kind !== "proxy" ||
      use.hosts.length !== 2 ||
      !use.hosts.includes("api.sailresearch.com") ||
      !use.hosts.includes("sailbox-api.sailresearch.com") ||
      !("header" in use) ||
      !/^authorization\s*:\s*bearer\s+\{secret\}$/i.test(use.header.trim())
    ) {
      return undefined;
    }
    const migrated = secret.value.trim();
    if (!migrated) {
      return undefined;
    }
    this.#write(this.#owner(), "sailbox", { type: "api_key", key: migrated });
    this.#secrets.remove(name, [serviceRepo]);
    return migrated;
  }

  #trialUntil(): number | undefined {
    const until = this.ctx.storage.kv.get<number>("sandboxTrialUntil");
    return until !== undefined && until > Date.now() ? until : undefined;
  }

  setSandboxTrial(until: number | null): SandboxProviderSettings | { error: string } {
    if (until === null) {
      this.ctx.storage.kv.delete("sandboxTrialUntil");
    } else {
      if (until <= Date.now()) {
        return { error: "Choose an end date in the future." };
      }
      const error = this.#missingProviderKey("e2b") ?? this.#missingProviderKey("sailbox");
      if (error) {
        return { error };
      }
      this.ctx.storage.kv.put("sandboxTrialUntil", until);
    }
    return this.sandboxProvider();
  }

  sandboxProvider(): SandboxProviderSettings {
    const trialUntil = this.#trialUntil();
    return {
      ...(trialUntil !== undefined && { trialUntil }),
      provider: this.ctx.storage.kv.get<SandboxProvider>("sandboxProvider") ?? "cloudflare",
      hasKey: this.e2bKey() !== undefined,
      ...(this.sailboxKey() !== undefined && { hasSailboxKey: true }),
    };
  }

  #missingProviderKey(provider: SandboxProvider) {
    if (provider === "e2b" && !this.e2bKey()) {
      return E2B_NO_KEY;
    }
    if (provider === "sailbox" && !this.sailboxKey()) {
      return SAILBOX_NO_KEY;
    }
    return undefined;
  }

  setSandboxProvider(provider: SandboxProvider): SandboxProviderSettings | { error: string } {
    const error = this.#missingProviderKey(provider);
    if (error) {
      return { error };
    }
    this.ctx.storage.kv.put("sandboxProvider", provider);
    return this.sandboxProvider();
  }

  defaultSandboxProvider(): SandboxProvider {
    const provider = this.ctx.storage.kv.get<SandboxProvider>("sandboxProvider") ?? "cloudflare";
    return this.#missingProviderKey(provider) ? "cloudflare" : provider;
  }

  #providerFor(input: SpawnAgentInput): Pick<AgentRecord, "sandboxProvider" | "sandboxTrial"> {
    const runner = input.target?.startsWith("runner:");
    const incompatible =
      runner ||
      input.profile !== undefined ||
      (input.network !== undefined && input.network !== "off") ||
      input.model.startsWith(`${ANTIGRAVITY}/`);
    if (incompatible) {
      if (input.sandboxProvider === "sailbox") {
        throw new Error(SAILBOX_UNSUPPORTED);
      }
      if (input.sandboxProvider === "e2b") {
        throw new Error(E2B_UNSUPPORTED);
      }
      return runner ? {} : { sandboxProvider: "cloudflare" };
    }
    if (!input.sandboxProvider) {
      if (this.#trialUntil() !== undefined) {
        if (needsFullImage(input.task) || !this.e2bKey() || !this.sailboxKey()) {
          return { sandboxProvider: "cloudflare" };
        }
        const arm = trialArm();
        return { sandboxProvider: arm, sandboxTrial: arm };
      }
      return { sandboxProvider: this.defaultSandboxProvider() };
    }
    const missing = this.#missingProviderKey(input.sandboxProvider);
    if (missing) {
      throw new Error(missing);
    }
    return { sandboxProvider: input.sandboxProvider };
  }

  moveTrialToCloudflare(id: string, at: number): void {
    const matched = this.ctx.storage.sql
      .exec(
        `UPDATE agents SET sandbox_provider = 'cloudflare', sandbox_egress = NULL,
       sandbox_switched_at = COALESCE(sandbox_switched_at, ?)
       WHERE owner = ? AND id = ? AND sandbox_trial IN ('e2b','sailbox') RETURNING id`,
        at,
        this.#owner(),
        id,
      )
      .toArray();
    if (matched.length === 0) {
      throw new Error("Not a trial machine");
    }
    this.#noteListChange(id);
  }

  async sandboxReport(window: ReportWindow): Promise<string> {
    return formatSandboxReport(await this.#sandboxReport(window), window.scope, window.agentCosts);
  }

  async sandboxTrialReport(from: number, to: number) {
    return this.#sandboxReport({ from, to, scope: "trial" });
  }

  async #sandboxReport({ from, to, scope }: ReportWindow) {
    const owner = this.#owner();
    const sql = this.ctx.storage.sql;
    const trialIds =
      scope === "trial"
        ? sql
            .exec<{ id: string }>(
              `SELECT id FROM agents WHERE owner = ? AND sandbox_trial IS NOT NULL AND created_at >= ? AND created_at < ?`,
              owner,
              from,
              to,
            )
            .toArray()
            .map(({ id }) => id)
        : undefined;
    if (trialIds?.length === 0) {
      return { from, to, agents: [], events: [], tests: [], meters: [], notCopied: [] };
    }
    const sessions = exports.Sessions.getByName(owner);
    const stale = await sessions.copy(owner);
    const { events, tests, active, e2bIds, carryIn } = await sessions.trialMetrics(
      from,
      to,
      trialIds,
    );
    const cohort = sql
      .exec<{
        agentId: string;
        arm: SandboxProvider;
        provider: SandboxProvider;
        switchedAt: number | null;
      }>(
        `SELECT id AS agentId, COALESCE(sandbox_trial, sandbox_provider, 'cloudflare') AS arm,
       COALESCE(sandbox_provider, 'cloudflare') AS provider, sandbox_switched_at AS switchedAt
       FROM agents WHERE owner = ? AND (target IS NULL OR target = 'sandbox')
       AND id IN (SELECT value FROM json_each(?))`,
        owner,
        JSON.stringify(active.map(({ agentId }) => agentId)),
      )
      .toArray();
    const selected = new Set(cohort.map(({ agentId }) => agentId));
    const notCopied = stale.filter((id) => selected.has(id));
    const activity = new Map(active.map(({ agentId, activeMs }) => [agentId, activeMs]));
    const agents = cohort.map(({ agentId, arm, provider, switchedAt }) => ({
      agentId,
      arm,
      activeMs: activity.get(agentId) ?? 0,
      provider: switchedAt !== null && switchedAt >= to ? arm : provider,
      ...(switchedAt !== null && switchedAt < to && { switchedAt }),
    }));
    const expected = new Map<string, TrialMeterRequest["agents"][number]>();
    for (const { agentId, provider } of carryIn) {
      if (selected.has(agentId)) {
        expected.set(`${agentId}:${provider}`, { agentId, provider });
      }
    }
    for (const { agentId, event, provider } of events) {
      if (selected.has(agentId) && event !== "assigned" && event !== "fallback") {
        expected.set(`${agentId}:${provider}`, { agentId, provider });
      }
    }
    for (const { agentId, machineId } of e2bIds) {
      const target = expected.get(`${agentId}:e2b`);
      if (target) {
        (target.sandboxIds ??= []).push(machineId);
      }
    }
    const meters = await trialMeters(
      { from, to, agents: [...expected.values()] },
      {
        account: this.env.ACCOUNT_ID,
        cloudflare: this.secret(owner, CLOUDFLARE_KEY),
        e2b: this.e2bKey(),
        sailbox: this.sailboxKey(),
      },
    );
    return { from, to, agents, events, tests, meters, notCopied };
  }

  /** Idempotently registers a new agent. Replaying with the same `(owner, requestId)` returns the existing record. */
  spawnAgent(input: SpawnAgentInput): SpawnAgentResult {
    if (input.requestId !== undefined) {
      const existing = this.ctx.storage.sql
        .exec<AgentSqlRow>(
          `SELECT ${AGENT_COLUMNS} FROM agents WHERE owner = ? AND request_id = ?`,
          input.owner,
          input.requestId,
        )
        .toArray()[0];
      if (existing !== undefined) {
        return this.#registration(this.#agentRecord(existing), false);
      }
    }
    if (input.id !== undefined) {
      const kept = this.agent(input.owner, input.id);
      if (kept !== undefined) {
        return this.#registration(kept, false);
      }
    }
    const parent =
      input.parentId === undefined ? undefined : this.agent(input.owner, input.parentId);
    if (input.parentId !== undefined && parent === undefined) {
      throw new Error(NO_PARENT_AGENT);
    }
    const { sandboxProvider, sandboxTrial } = this.#providerFor(input);
    const now = Date.now();
    const record: AgentRecord = {
      ...(sandboxProvider !== undefined && { sandboxProvider }),
      ...(sandboxTrial && { sandboxTrial }),
      ...(sandboxProvider && sandboxProvider !== "cloudflare" && { sandboxEgress: "proxy" }),
      id: input.id ?? crypto.randomUUID(),
      owner: input.owner,
      requester: input.requester,
      name: onOneLine(input.name),
      task: input.task,
      model: input.model,
      createdAt: now,
      status: input.status ?? "running",
      sandbox: false,
      pendingApprovals: 0,
      usageInput: 0,
      usageOutput: 0,
      usageCost: 0,
      updatedAt: now,
    };
    if (input.parentId !== undefined) {
      record.parentId = input.parentId;
    }
    if (input.requestId !== undefined) {
      record.requestId = input.requestId;
    }
    if (input.startedIn !== undefined && input.parentId === undefined) {
      record.startedIn = input.startedIn;
    }
    if (input.allowedDomains !== undefined) {
      record.allowedDomains = [...input.allowedDomains];
    }
    if (input.target !== undefined) {
      record.target = input.target;
    }
    if (input.cwd !== undefined) {
      record.cwd = input.cwd;
    }
    if (input.repo !== undefined) {
      record.repo = input.repo;
    }
    const own = parent === undefined ? this.#projectOfNew(input) : undefined;
    const project = own ?? parent?.project;
    if (project !== undefined) {
      record.project = { id: project.id, name: project.name };
    }
    const sharing =
      parent === undefined
        ? (input.sharing ?? own?.sharing ?? input.workspaceSharing)
        : parent.sharing;
    if (sharing !== undefined && sharing !== "private") {
      record.sharing = sharing;
    }
    this.ctx.storage.transactionSync(() => {
      if (input.profile) {
        this.selectProfile(record.id, input.profile);
      }
      if (input.network) {
        this.ctx.storage.kv.put(`network:${record.id}`, input.network);
      }
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO agents (
				id, owner, requester, parent_id, request_id, name, task, model, target, cwd, allowed_domains, created_at,
				status, activity, sandbox, pending_approvals, usage_input, usage_output, usage_cost, updated_at, repo, sharing,
				project, sandbox_provider, sandbox_egress, started_in, sandbox_trial
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        record.id,
        record.owner,
        record.requester,
        record.parentId ?? null,
        record.requestId ?? null,
        record.name,
        record.task,
        record.model,
        record.target ?? null,
        record.cwd ?? null,
        record.allowedDomains !== undefined ? JSON.stringify(record.allowedDomains) : null,
        record.createdAt,
        record.status,
        null,
        0,
        0,
        0,
        0,
        0,
        record.updatedAt,
        record.repo ?? null,
        record.sharing ?? null,
        record.project?.id ?? null,
        record.sandboxProvider ?? null,
        record.sandboxEgress ?? null,
        record.startedIn ?? null,
        record.sandboxTrial ?? null,
      );
    });
    this.#noteListChange(record.id);
    return this.#registration(record, true);
  }

  #projectOfNew({ project, repo }: SpawnAgentInput): AgentProject | undefined {
    if (project !== undefined) {
      return this.#projects.get(project);
    }
    return repo === undefined ? undefined : this.#projects.ofRepo(repo);
  }

  #registration(record: AgentRecord, created: boolean): SpawnAgentResult {
    const usesSandboxSettings =
      this.#networkRoute(record.id) !== "off" ||
      this.ctx.storage.kv.get(`selectedProfile:${record.id}`) !== undefined;
    return { record, created, usesSandboxSettings };
  }

  /** Returns the tasks still asking, for the agent to check against Pi's task records. */
  reportAgentState(owner: string, id: string, report: AgentFleetReport): Array<string> {
    const waiting = this.ctx.storage.sql
      .exec<{ task_id: string }>(
        "SELECT task_id FROM approvals WHERE agent_id = ? AND decision IS NULL AND withdrawn_at IS NULL AND until > ?",
        id,
        Date.now(),
      )
      .toArray();
    const pendingApprovals = Math.max(report.pendingApprovals, waiting.length);
    const status: AgentRunState =
      pendingApprovals > 0 && report.status !== "stopped" ? "waiting_approval" : report.status;
    if (
      writeReport(
        this.ctx.storage.sql,
        owner,
        id,
        { ...report, status, pendingApprovals },
        Date.now(),
      )
    ) {
      this.#noteListChange(id);
    }
    if (report.models !== undefined) {
      const agent = this.ctx.storage.sql
        .exec<{ created_at: number }>(
          "SELECT created_at FROM agents WHERE owner = ? AND id = ?",
          owner,
          id,
        )
        .toArray()[0];
      if (agent !== undefined) {
        const now = Date.now();
        this.#usage.record({ id, createdAt: agent.created_at }, report.models, now);
        const day = this.#usage.dayOf(now);
        if (report.misses !== undefined) {
          this.#misses.record(id, report.misses, day);
        }
        if (now >= this.#nextHitCheck) {
          this.#nextHitCheck = now + HIT_CHECK_MS;
          this.ctx.waitUntil(this.#checkHits(owner, day));
        }
      }
    }
    if (Date.now() >= this.#nextCostCheck) {
      this.ctx.waitUntil(this.#checkCosts());
    }
    this.keepPlanLimits(owner, {
      ...(report.limits !== undefined && { anthropic: report.limits }),
      ...report.plans,
    });
    return waiting.map((row) => row.task_id);
  }

  /** What `owner`'s agents used of models. */
  usageReport(owner: string, days: number): UsageReport {
    const report = this.#usage.report(owner, days, Date.now());
    const { missed, warmth } = this.#misses.between(
      owner,
      report.days[0] ?? "",
      report.days.at(-1) ?? "",
    );
    const { cache: alerts, warm } = this.costSettings();
    return {
      ...report,
      misses: {
        since: this.ctx.storage.kv.get<number>("missesSince") ?? Date.now(),
        rows: missed,
        alerts,
        warm: {
          ...warm,
          rows: warmth,
          rules: warmRules(
            this.ctx.storage.kv.get<KeptRests>(`rests:${owner}`)?.rests ?? [],
            RENEWAL_SHARE,
          ),
        },
      },
      rows: report.rows.map(apiPriced),
      byKey: [...this.#providersByKey(owner)],
      projects: this.#costProjects(),
    };
  }

  /** What `owner` is charged for `month`, this one when left out; at once, however old, when `isKept`. */
  async bills(owner: string, month?: string, isKept = false): Promise<Bills> {
    const today = new Date().toISOString().slice(0, 10);
    const now = today.slice(0, 7);
    const shown = month ?? now;
    const days = daysOf(shown, today);
    const key = this.sailboxKey();
    const [, spend, e2b] = await Promise.all([
      isKept ? Promise.resolve() : this.#readCosts(COSTS_STALE_MS.looked),
      key === undefined
        ? Promise.resolve(undefined)
        : (this.#sailboxLedger ??= new SailboxLedger(this.ctx.storage.sql)).bill(
            owner,
            shown,
            Date.now(),
            COSTS_STALE_MS.looked,
            isKept,
            key,
            sailboxAppId,
          ),
      exports.Sessions.getByName(owner)
        .e2bCosts(shown)
        .catch((error: unknown) => {
          // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
          console.error(JSON.stringify({ event: "e2b_costs_failed", error: formatError(error) }));
          return undefined;
        }),
    ]);
    const isOld = isKept && this.#areCostsOld(COSTS_STALE_MS.looked);
    const { months, since } = this.#cloudflare.months();
    const keyed = this.#providersByKey(owner);
    const pushesSince = this.#github.pushesSince();
    const cloudflare = this.#hasKey(CLOUDFLARE_KEY)
      ? this.#cloudflare.bill(owner, shown, this.#github.builds(shown))
      : undefined;
    const github = this.#hasKey(GITHUB_BILLING_KEY) ? this.#github.bill(owner, shown) : undefined;
    const { true: byKey = [], false: covered = [] } = Object.groupBy(
      this.#usage.rowsOn(owner, days, "utc"),
      ({ model }) => (keyed.has(model.split("/")[0] ?? "") ? "true" : "false"),
    );
    return {
      month: shown,
      months: [
        ...new Set([...months, ...(e2b?.months ?? []), ...(spend?.months ?? []), now]),
      ].sort(),
      ...(spend?.sailbox !== undefined && { sailbox: spend.sailbox }),
      ...(e2b === undefined ? { e2bUnavailable: true as const } : { e2b: e2b.rows }),
      days,
      ...(since !== undefined && { since }),
      ...(pushesSince !== undefined && { pushesSince }),
      ...(cloudflare !== undefined && { cloudflare }),
      ...(github !== undefined && { github }),
      keys: byKey.map(({ day, model, agentId, cost }) => ({ day, model, agentId, cost })),
      covered: costByDay(covered.map(apiPriced)),
      sources: this.#projects.homesOf([
        ...(cloudflare?.rows ?? []).flatMap(({ source }) => source ?? []),
        ...(github?.rows ?? []).flatMap(({ agentId, repo }) =>
          agentId === undefined && repo !== undefined ? `repo:${repo}` : [],
        ),
      ]),
      projects: this.#costProjects(),
      plans: this.#plans(owner),
      settings: this.costSettings(),
      ...((isOld || spend?.isOld) && { isOld: true as const }),
    };
  }

  #costProjects(): Array<CostProject> {
    return this.#projects
      .catalog()
      .map(({ id, name, repo }) => ({ id, name, ...(repo !== undefined && { repo }) }));
  }

  /** The resulting project, including any inheritance when a choice is removed. Undefined for an unknown project. */
  setCostProject(source: CostSource, project: string | undefined): SourceHome | undefined {
    return this.#projects.chooseHome(source, project)
      ? this.#projects.homesOf([source])[0]
      : undefined;
  }

  /** Whether it pays to renew the cache of agent `id` after `renewals` in a row; `share` as in `renewalsThatPay`. */
  async renewalPays(owner: string, id: string, renewals: number, share: number): Promise<boolean> {
    const agent = this.agent(owner, id);
    if (!this.costSettings().warm.isOn || agent === undefined || agent.archivedAt !== undefined) {
      return false;
    }
    const [rests, turns] = await Promise.all([
      this.#restsOf(owner),
      exports.Sessions.getByName(owner).turnsOf(id),
    ]);
    const kind = {
      project: agent.project?.name ?? null,
      isHelper: agent.parentId !== undefined,
      turns: turnsKind(turns),
    };
    return renewals < renewalsThatPay(rests, kind, share);
  }

  /** How long `owner`'s agents paused before, read anew once a day while somebody asks. */
  async #restsOf(owner: string): Promise<Rests> {
    const { kv } = this.ctx.storage;
    const kept = kv.get<KeptRests>(`rests:${owner}`);
    if (kept !== undefined && Date.now() - kept.at < RESTS_KEPT_MS) {
      return kept.rests;
    }
    this.#readingRests ??= exports.Sessions.getByName(owner)
      .rests(owner)
      .then((rests) => {
        kv.put(`rests:${owner}`, { at: Date.now(), rests } satisfies KeptRests);
        return rests;
      })
      .finally(() => {
        this.#readingRests = undefined;
      });
    return this.#readingRests;
  }

  costSettings(): CostSettings {
    const kept = this.ctx.storage.kv.get<Partial<CostSettings>>("costSettings");
    return {
      alerts: USUAL_ALERTS,
      sleep: USUAL_SLEEP,
      warm: USUAL_WARMTH,
      ...kept,
      // The first release of these alerts kept an amount of dollars instead of the rate.
      cache: { ...USUAL_CACHE_ALERTS, ...kept?.cache },
    };
  }

  setCostSettings(next: Partial<CostSettings>): void {
    this.ctx.storage.kv.put("costSettings", { ...this.costSettings(), ...next });
    this.#nextHitCheck = 0;
  }

  /** Sets what `owner` pays a month for the plan of `provider`; null takes it away. */
  setPlanPrice(owner: string, provider: string, monthly: number | null): void {
    const { [provider]: _, ...others } = this.#planPrices(owner);
    this.ctx.storage.kv.put(
      `planPrices:${owner}`,
      monthly === null ? others : { ...others, [provider]: monthly },
    );
  }

  #planPrices(owner: string): { [provider: string]: number } {
    return this.ctx.storage.kv.get(`planPrices:${owner}`) ?? {};
  }

  /** The model providers whose bill grows with use, as `owner` is not signed in to a subscription there. */
  #providersByKey(owner: string): Set<string> {
    return new Set(
      this.signIns(owner).flatMap((signIn) =>
        signIn.signedIn !== undefined && !isPlan(signIn) ? [signIn.provider] : [],
      ),
    );
  }

  #plans(owner: string): Array<PlanPrice> {
    const prices = this.#planPrices(owner);
    const providers = this.signIns(owner).flatMap((signIn) =>
      isPlan(signIn) ? [signIn.provider] : [],
    );
    return [
      ...new Set([
        ...providers,
        ...(this.#hasKey("github") ? ["github"] : []),
        ...Object.keys(prices),
      ]),
    ].map((provider) => {
      const monthly = prices[provider];
      return { provider, ...(monthly !== undefined && { monthly }) };
    });
  }

  #hasKey(name: string): boolean {
    return this.secret(this.#owner(), name) !== undefined;
  }

  /** What `id` and the agents below it have added to the owner's bills, as far as Control may read them. */
  billedOf(owner: string, id: string): Billed {
    const below = this.agentTree(owner, id).filter((one) => one !== id);
    const sumBelow = (costOf: (one: string) => number | undefined) =>
      below.reduce((sum, one) => sum + (costOf(one) ?? 0), 0);
    const billed: Billed = {};
    if (this.#hasKey(CLOUDFLARE_KEY)) {
      const cacheKey = `${this.#cloudflare.version}:${this.#github.version}`;
      let spent = this.#cfSpentCache?.key === cacheKey ? this.#cfSpentCache.map : undefined;
      if (spent === undefined) {
        spent = this.#cloudflare.spentByAgent((month) => this.#github.builds(month));
        this.#cfSpentCache = { key: cacheKey, map: spent };
      }
      billed.cloudflare = { own: spent.get(id) ?? 0, below: sumBelow((one) => spent.get(one)) };
    }
    if (this.#hasKey(GITHUB_BILLING_KEY)) {
      const spent = this.#github.spentByAgent();
      const { cost, minutes } = spent.get(id) ?? { cost: 0, minutes: 0 };
      billed.github = { own: cost, below: sumBelow((one) => spent.get(one)?.cost), minutes };
    }
    return billed;
  }

  /** Notes the commits an agent put on GitHub, whose checks and builds are then its own. */
  recordPushes(agentId: string, pushes: Array<Push>): void {
    this.#github.notePushes(agentId, pushes, Date.now());
  }

  /** Notes that an agent deployed a test copy, and which namespaces it has while Cloudflare still says so. */
  async recordTestCopy(agentId: string, worker: string): Promise<void> {
    this.#cloudflare.resources.noteDeploy(agentId, worker);
    const read = this.#cloudflareApi();
    if (read !== undefined) {
      await this.#cloudflare.resources.readNamespaces(read);
    }
  }

  /** Undefined without the login that lists the account's Workers. */
  #cloudflareApi(): ReadCloudflare | undefined {
    const token = this.secret(this.#owner(), CLOUDFLARE_LOGIN);
    return token === undefined
      ? undefined
      : (path) => readCloudflareApi(token, this.env.ACCOUNT_ID, path);
  }

  /** Reads which Worker each resource belongs to. Without it their costs are still counted, only less well named. */
  async #readCloudflareResources(): Promise<void> {
    const read = this.#cloudflareApi();
    if (read === undefined) {
      return;
    }
    const { resources } = this.#cloudflare;
    const parts = await Promise.allSettled([
      resources.readNamespaces(read),
      resources.readWorkers(read),
    ]);
    for (const { reason } of parts.filter((part) => part.status === "rejected")) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.error(
        JSON.stringify({ event: "cloudflare_resources_unread", error: formatError(reason) }),
      );
    }
  }

  async #checkCosts(): Promise<void> {
    this.#nextCostCheck = Infinity;
    try {
      await this.#readCosts(COSTS_STALE_MS.quiet);
      const first = Math.min(
        this.#hasKey(CLOUDFLARE_KEY) ? (this.#cloudflare.readAt() ?? 0) : Infinity,
        this.#hasKey(GITHUB_BILLING_KEY) ? (this.#github.readAt("usage") ?? 0) : Infinity,
        this.#hasKey("github") ? (this.#github.readAt("checks") ?? 0) : Infinity,
      );
      this.#nextCostCheck = first + COSTS_STALE_MS.quiet;
    } catch (error) {
      this.#nextCostCheck = 0;
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.error(JSON.stringify({ event: "costs_read_failed", error: formatError(error) }));
    }
  }

  /** Reads what Cloudflare and GitHub charge again when what Control has is older than `stale`. */
  async #readCosts(stale: number): Promise<void> {
    await Promise.all([this.#readCloudflare(stale), this.#readGitHub(stale)]);
  }

  /** The keys to what of GitHub was last read longer than `stale` ago. */
  #oldAtGitHub(stale: number) {
    const keyIfOld = (part: "checks" | "usage", name: string) =>
      isOlder(this.#github.readAt(part), stale) ? this.secret(this.#owner(), name) : undefined;
    return { checks: keyIfOld("checks", "github"), usage: keyIfOld("usage", GITHUB_BILLING_KEY) };
  }

  #areCostsOld(stale: number): boolean {
    const { checks, usage } = this.#oldAtGitHub(stale);
    return this.#isCloudflareOld(stale) || checks !== undefined || usage !== undefined;
  }

  #isCloudflareOld(stale: number): boolean {
    return this.#hasKey(CLOUDFLARE_KEY) && isOlder(this.#cloudflare.readAt(), stale);
  }

  #readGitHub(stale: number): Promise<void> {
    const { checks, usage } = this.#oldAtGitHub(stale);
    if (checks === undefined && usage === undefined) {
      return Promise.resolve();
    }
    this.#readingGitHub ??= Promise.all([
      checks !== undefined &&
        this.#github.readChecks(askGitHub(checks, this.#githubCopies), Date.now()),
      usage !== undefined && this.#github.readUsage(askGitHub(usage), Date.now()),
    ])
      .then(() => {
        if (usage !== undefined && this.secret(this.#owner(), GITHUB_BILLING_KEY) !== usage) {
          this.#github.invalidate();
        }
        const problem = this.#github.problemOf("checks");
        if (checks !== undefined && problem !== undefined) {
          // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
          console.error(JSON.stringify({ event: "github_checks_unread", error: problem }));
        }
      })
      .finally(() => {
        this.#readingGitHub = undefined;
      });
    return this.#readingGitHub;
  }

  /** Reads Cloudflare's analytics again when what Control has is older than `stale`; never fails. */
  #readCloudflare(stale: number): Promise<void> {
    const key = this.secret(this.#owner(), CLOUDFLARE_KEY);
    if (key === undefined || !isOlder(this.#cloudflare.readAt(), stale)) {
      return Promise.resolve();
    }
    this.#readingCloudflare ??= this.#readCloudflareResources()
      .then(() =>
        this.#cloudflare.read(
          (query) => askCloudflare(key, query),
          this.env.ACCOUNT_ID,
          new Set(
            this.ctx.storage.sql
              .exec<{ id: string }>("SELECT id FROM agents")
              .toArray()
              .map(({ id }) => id),
          ),
          Date.now(),
        ),
      )
      .then(async () => {
        if (this.secret(this.#owner(), CLOUDFLARE_KEY) !== key) {
          this.#cloudflare.invalidate();
          return;
        }
        await this.#tellCloudflareJump(Date.now());
      })
      .finally(() => {
        this.#readingCloudflare = undefined;
      });
    return this.#readingCloudflare;
  }

  /**
   * Once a day, when yesterday's Cloudflare costs jumped, starts an agent to find out why and fix what is safe to, and
   * tells the owner in Slack.
   */
  async #tellCloudflareJump(now: number): Promise<void> {
    const { kv } = this.ctx.storage;
    const day = new Date(now - CLOUDFLARE_COUNTED_MS).toISOString().slice(0, 10);
    const yesterday = new Date(now - 86_400_000).toISOString().slice(0, 10);
    if (day !== yesterday || kv.get<string>("cloudflareToldDay") === day) {
      return;
    }
    const { alerts } = this.costSettings();
    if (alerts.then === "nothing") {
      return;
    }
    kv.put("cloudflareToldDay", day);
    const jump = this.#cloudflare.jump(day, alerts);
    const toldDear = kv.get<string>("cloudflareToldDear");
    const isRepeat =
      jump?.jumped === false &&
      toldDear !== undefined &&
      Date.parse(day) - Date.parse(toldDear) < CLOUDFLARE_DEAR_AGAIN_MS;
    if (jump === undefined || isRepeat) {
      return;
    }
    if (!jump.jumped) {
      kv.put("cloudflareToldDear", day);
    }
    const owner = this.#owner();
    const names = this.#agentNames(owner);
    const task = investigationTask({
      jump,
      day,
      account: this.env.ACCOUNT_ID,
      usage: `${this.#pageOrigin()}/cost`,
      mayFix: alerts.then === "fix",
      dearest: this.#cloudflare.dearest(day, CLOUDFLARE_DEAREST).map(({ payer, cost }) => ({
        name: names.get(payer.agentId ?? "") ?? sourceName(payer.source ?? ""),
        cost,
      })),
    });
    await this.#haveLookedInto(owner, {
      event: "cloudflare_jump",
      requestId: `cloudflare-jump:${day}`,
      name: `Cloudflare costs on ${day}`,
      task,
      text: jump.text,
    });
  }

  #pageOrigin(): string {
    return this.env.DOMAIN === "" ? this.env.WORKER_ORIGIN : `https://${this.env.DOMAIN}`;
  }

  /** What an investigation calls each of `owner`'s agents. */
  #agentNames(owner: string): Map<string, string> {
    return new Map(
      this.ctx.storage.sql
        .exec<{ id: string; name: string }>("SELECT id, name FROM agents WHERE owner = ?", owner)
        .toArray()
        .map(({ id, name }) => [id, `${name} (agent ${id})`]),
    );
  }

  /** Starts an agent on what `text` tells, in this Worker's own project, and tells the owner in Slack. */
  async #haveLookedInto(
    owner: string,
    {
      event,
      requestId,
      name,
      task,
      text: what,
    }: { event: string; requestId: string; name: string; task: string; text: string },
  ): Promise<void> {
    const worker = URL.parse(this.env.WORKER_ORIGIN)?.hostname.split(".")[0];
    const [home] = worker === undefined ? [] : this.#projects.homesOf([`worker:${worker}`]);
    const { record } = this.spawnAgent({
      owner,
      requester: owner,
      requestId,
      name,
      task,
      ...(home?.project !== undefined && { project: home.project }),
      model: DEFAULT_MODEL,
    });
    await startAgent(record);
    const text = `${what} An agent is finding out why: ${this.#pageOrigin()}/a/${record.id}`;
    const delivery = await this.#messageInSlack(record.id, text);
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(
      JSON.stringify({
        event,
        owner,
        agentId: record.id,
        told: delivery.kind === "delivered",
        text,
      }),
    );
  }

  /** Starts an agent once a provider read too little of what it was sent on `day` from its cache. */
  async #checkHits(owner: string, day: string): Promise<void> {
    const { cache } = this.costSettings();
    const { kv } = this.ctx.storage;
    const due: Array<{ provider: string; key: string; text: string }> = [];
    const { missed, warmth } = this.#misses.between(owner, day, day);
    const renewed = Map.groupBy(
      warmth.filter(({ kind }) => kind === "renewed"),
      providerOf,
    );
    for (const [provider, used] of Map.groupBy(
      this.#usage.rowsOn(owner, [day], "local"),
      providerOf,
    )) {
      const key = `lowHits:${owner}:${provider}`;
      const sent = sentIn(used, sumOfMisses(renewed.get(provider) ?? []).tokens);
      const calls = lookFor(sent, day, cache, kv.get<string>(key));
      if (calls === "recovered") {
        kv.delete(key);
      } else if (calls === "look") {
        kv.put(key, day);
        due.push({ provider, key, text: hitText(provider, day, sent, cache.below) });
      }
    }
    if (due.length === 0) {
      return;
    }
    const names = this.#agentNames(owner);
    const misses = Map.groupBy(missed, providerOf);
    for (const { provider, key, text } of due) {
      try {
        await this.#haveLookedInto(owner, {
          event: "low_cache_hits",
          requestId: `low-cache-hits:${provider}:${day}`,
          name: `Low cache hits at ${provider} on ${day}`,
          task: hitTask({
            text,
            rows: misses.get(provider) ?? [],
            names,
            page: `${this.#pageOrigin()}/settings/models`,
            mayFix: cache.then === "fix",
          }),
          text,
        });
      } catch (error: unknown) {
        kv.delete(key);
        // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
        console.error(
          JSON.stringify({ event: "low_cache_hits_untold", provider, error: formatError(error) }),
        );
      }
    }
  }

  /** What is known to be left of each of `owner`'s subscriptions, asking the providers that can be when what they said is old. */
  async planLimits(owner: string, force = false): Promise<Limits> {
    const now = Date.now();
    const previous = this.#keptPlans(owner);
    await Promise.all(
      ASKED.map((provider) => {
        const hadPrior =
          limitsLeft(previous[provider], now) !== undefined ||
          this.#askedLimitAt(owner, provider) > 0;
        const asked = this.#askLimits(owner, provider, now, previous[provider], force);
        this.ctx.waitUntil(asked);
        return !force && hadPrior ? undefined : Promise.race([asked, scheduler.wait(PLAN_WAIT_MS)]);
      }),
    );
    const readAt = Date.now();
    const kept = Object.entries(this.#keptPlans(owner)).flatMap(([provider, limits]) => {
      const left = limitsLeft(limits, readAt);
      return left === undefined ? [] : [[provider, left] as const];
    });
    const plans = Object.fromEntries(kept);
    const unread = ASKED.filter((provider) => this.#unreadLimits.has(`${provider}:${owner}`));
    return { ...(plans["anthropic"] ?? { at: 0, windows: [] }), plans, unread };
  }

  async #askLimits(
    owner: string,
    provider: Asked,
    now: number,
    previous: PlanLimits | undefined,
    force = false,
  ): Promise<void> {
    const key = `${provider}:${owner}`;
    const { at = 0, windows = [] } = previous ?? {};
    const heardAt = windows.length > 0 && !HAS_MODEL_LIMITS.has(provider) ? at : 0;
    const last = Math.max(
      heardAt,
      this.#askedLimits.get(key)?.at ?? 0,
      this.#askedLimitAt(owner, provider),
    );
    if (!force && now - last < PLAN_LIMITS_MS) {
      return;
    }
    const credential = this.#read(owner, provider);
    if (credential === undefined || !mayHavePlan(provider, credential.type)) {
      return;
    }
    const request = { at: now };
    this.#askedLimits.set(key, request);
    this.#recordAskedLimit(owner, provider, now);
    try {
      const secret = await this.renewedSecret(owner, provider);
      if (this.#askedLimits.get(key) !== request) {
        return;
      }
      const heard = secret === undefined ? undefined : await USAGE_READERS[provider](secret, now);
      if (heard === undefined) {
        throw new Error("The answer has no usage in it");
      }
      if (this.#askedLimits.get(key) === request) {
        this.#saveLimits(owner, { [provider]: heard }, "provider");
        this.#unreadLimits.delete(key);
      }
    } catch (error) {
      if (this.#askedLimits.get(key) !== request) {
        return;
      }
      this.#unreadLimits.add(key);
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.error(
        JSON.stringify({ event: "plan_usage_unread", provider, error: formatError(error) }),
      );
    }
  }

  #askedLimitsKey(owner: string): string {
    return `planLimitsAsked:${owner}`;
  }

  #askedLimitAt(owner: string, provider: Asked): number {
    return (
      this.ctx.storage.kv.get<Record<string, number>>(this.#askedLimitsKey(owner))?.[provider] ?? 0
    );
  }

  #recordAskedLimit(owner: string, provider: Asked, at: number): void {
    const key = this.#askedLimitsKey(owner);
    const saved = this.ctx.storage.kv.get<Record<string, number>>(key) ?? {};
    this.ctx.storage.kv.put(key, { ...saved, [provider]: at });
  }

  #clearAskedLimit(owner: string, provider: string): void {
    const key = this.#askedLimitsKey(owner);
    const saved = this.ctx.storage.kv.get<Record<string, number>>(key);
    if (saved !== undefined && provider in saved) {
      const { [provider]: _, ...rest } = saved;
      if (Object.keys(rest).length === 0) {
        this.ctx.storage.kv.delete(key);
      } else {
        this.ctx.storage.kv.put(key, rest);
      }
    }
  }

  #keptPlans(owner: string): { [provider: string]: PlanLimits } {
    const { kv } = this.ctx.storage;
    const saved = kv.get<Record<string, PlanLimits>>(`planLimits:${owner}`);
    if (saved !== undefined) {
      return saved;
    }
    const claude = kv.get<PlanLimits>(`claudeLimits:${owner}`);
    return claude === undefined ? {} : { anthropic: claude };
  }

  keepPlanLimits(owner: string, heard: { [provider: string]: PlanLimits }): void {
    this.#saveLimits(owner, heard, "agent");
  }

  #saveLimits(
    owner: string,
    heard: { [provider: string]: PlanLimits },
    from: "agent" | "provider" | "sign-in",
  ): void {
    const plans = Object.entries(heard);
    if (plans.length === 0) {
      return;
    }
    const kept = this.#keptPlans(owner);
    const newer = plans.flatMap(([id, next]) => {
      const previous = kept[id];
      if (from === "sign-in" || previous === undefined) {
        return [[id, next] as const];
      }
      const isNewer =
        next.at > previous.at ||
        (from === "provider" && next.at === previous.at && previous.windows.length === 0);
      if (from === "provider") {
        return [[id, isNewer ? next : withModelLimits(previous, next)] as const];
      }
      return isNewer ? [[id, withModelLimits(next, previous)] as const] : [];
    });
    if (newer.length > 0) {
      this.ctx.storage.kv.put(`planLimits:${owner}`, { ...kept, ...Object.fromEntries(newer) });
    }
  }

  /** What an agent heard before now was about another sign-in. */
  #forgetLimits(owner: string, provider: string): void {
    this.#saveLimits(owner, { [provider]: { at: Date.now(), windows: [] } }, "sign-in");
    this.#askedLimits.delete(`${provider}:${owner}`);
    this.#unreadLimits.delete(`${provider}:${owner}`);
    this.#clearAskedLimit(owner, provider);
  }

  setAgentStep(owner: string, id: string, step: string | undefined): void {
    writeStep(this.ctx.storage.sql, owner, id, step, Date.now());
    this.#noteListChange(id);
  }

  /** Keeps when a person last wrote to or answered an agent, and what questions remain open. */
  noteAsked(owner: string, id: string, asks: ReadonlyArray<Ask> = []): void {
    writeAsked(this.ctx.storage.sql, owner, id, asks, Date.now());
    this.#noteListChange(id);
  }

  markSeen(owner: string, id: string, through: number): void {
    writeSeen(this.ctx.storage.sql, owner, id, through, Date.now());
    this.#noteListChange(id);
    if (through > 0) {
      for (const child of writeSeenBelow(this.ctx.storage.sql, owner, id)) {
        this.#noteListChange(child.id);
      }
    }
  }

  /** A newly pinned agent goes to the top of the pinned ones; one pinned already keeps its place. */
  pinAgent(owner: string, id: string, pinned: boolean): void {
    if (pinned) {
      this.ctx.storage.sql.exec(
        `UPDATE agents SET pinned = 1, pin_order = COALESCE((SELECT MIN(pin_order) FROM agents WHERE owner = ?1 AND pinned = 1), 0) - 1
         WHERE owner = ?1 AND id = ?2 AND pinned IS NOT 1`,
        owner,
        id,
      );
    } else {
      this.ctx.storage.sql.exec(
        "UPDATE agents SET pinned = 0, pin_order = NULL WHERE owner = ? AND id = ?",
        owner,
        id,
      );
    }
    this.#noteListChange(id);
  }

  /** The pinned families in the order their owner put them, top first, by the agent at the head of each. */
  orderPins(owner: string, order: ReadonlyArray<string>): void {
    this.ctx.storage.transactionSync(() => {
      order.forEach((id, place) => {
        this.ctx.storage.sql.exec(
          "UPDATE agents SET pin_order = ? WHERE owner = ? AND id = ?",
          place,
          owner,
          id,
        );
      });
    });
    for (const id of order) {
      this.#noteListChange(id);
    }
  }

  putOffAgent(owner: string, id: string, later: AgentRecord["later"] | undefined): void {
    writeLater(this.ctx.storage.sql, owner, id, later);
    if (later?.pin === true) {
      this.pinAgent(owner, id, true);
    }
    this.#noteListChange(id);
  }

  #listRows(owner: string, ids: ReadonlyArray<string> | undefined): Array<AgentSqlRow> {
    if (ids?.length === 0) {
      return [];
    }
    return this.ctx.storage.sql
      .exec<AgentSqlRow>(
        `SELECT ${AGENT_COLUMNS} FROM agents WHERE owner = ? ${ids === undefined ? "" : "AND id IN (SELECT value FROM json_each(?))"}`,
        owner,
        ...(ids === undefined ? [] : [JSON.stringify(ids)]),
      )
      .toArray();
  }

  /** All agents for Sessions on first read, then only those that may have changed. */
  sessionsAgents(owner: string, since?: string) {
    const { cursor, ids } = this.#listChanges.since(since);
    return {
      cursor,
      full: ids === undefined,
      agents: this.#listRows(owner, ids).map((row) => sessionAgent(this.#agentRecord(row))),
    };
  }

  querySessions(query: string) {
    const owner = this.#owner();
    return this.#sessionQueries.run(owner, query, () => exports.Sessions.getByName(owner));
  }

  #watched(ids?: ReadonlyArray<string>) {
    const watched = this.#watches.addresses(ids);
    for (const { agentId, url } of [
      ...this.#workerWatches.all(ids),
      ...this.#runnerWatches.all(ids),
    ]) {
      watched.set(agentId, [...(watched.get(agentId) ?? []), url]);
    }
    return watched;
  }

  #rowsById(owner: string): Map<string, AgentRecord> {
    const { cursor, ids } = this.#listChanges.since(
      this.#listed?.owner === owner ? this.#listed.cursor : undefined,
    );
    if (ids === undefined || this.#listed === undefined) {
      const watched = this.#watched();
      const landed = this.#landings.book.all();
      const rows = new Map<string, AgentRecord>();
      for (const row of this.#listRows(owner, undefined)) {
        const watches = watched.get(row.id);
        const landings = landed.get(row.id);
        rows.set(row.id, {
          ...this.#agentRecord(row),
          ...(watches !== undefined && { watches }),
          ...(landings !== undefined && { landings }),
        });
      }
      this.#listed = { owner, cursor, rows };
    } else if (ids.length > 0) {
      const { rows } = this.#listed;
      const watched =
        this.#detailsChanged.size === 0 ? undefined : this.#watched([...this.#detailsChanged]);
      for (const row of this.#listRows(owner, ids)) {
        const fresh = this.#detailsChanged.has(row.id);
        const prior = rows.get(row.id);
        const watches = fresh ? watched?.get(row.id) : prior?.watches;
        const landings = fresh ? this.#landings.book.all(row.id).get(row.id) : prior?.landings;
        rows.set(row.id, {
          ...this.#agentRecord(row),
          ...(watches !== undefined && watches.length > 0 && { watches }),
          ...(landings !== undefined && { landings }),
        });
      }
      this.#listed.cursor = cursor;
    }
    this.#detailsChanged.clear();
    return this.#listed.rows;
  }

  #activeAgents(owner: string): Array<AgentRecord> {
    return Array.from(this.#rowsById(owner).values()).filter(
      (agent) => agent.archivedAt === undefined,
    );
  }

  /** Newest first; archived agents only when asked for. */
  listAgents(owner: string, includeArchived = false): Array<AgentRecord> {
    return (
      includeArchived ? Array.from(this.#rowsById(owner).values()) : this.#activeAgents(owner)
    ).sort(listOrder);
  }

  async fleetText(owner: string, forAgent?: ForAgent): Promise<string> {
    const rows = this.listAgents(owner);
    return fleetText(
      rows,
      forAgent,
      forAgent === undefined ? undefined : await this.planLimits(owner),
    );
  }

  /** Takes the branches an agent's sandbox says it committed to, and asks GitHub how far each has got. */
  async reportBranches(agentId: string, heads: ReadonlyArray<BranchHead>): Promise<void> {
    await this.#landings.report(agentId, heads);
  }

  /** Archives the agents that have been quiet for long enough, each with those below it, and closes their portals. */
  async archiveQuiet(owner: string, waitForPortals = true): Promise<Array<string>> {
    this.#quietCheckedAt = Date.now();
    const quiet = quietFamilies(this.#activeAgents(owner), this.#quietCheckedAt);
    const archived = quiet.map(({ id }) => id);
    this.#markArchived(owner, archived);
    const withPortals = quiet.filter(({ portals }) => portals !== undefined);
    if (withPortals.length > 0) {
      const closeAll = Promise.allSettled(
        withPortals.map(({ id }) => exports.Agent.getByName(id).closePortals()),
      ).then(() => {});
      if (waitForPortals) {
        await closeAll;
      } else {
        this.ctx.waitUntil(closeAll);
      }
    }
    return archived;
  }

  /** Moves all images of an agent archived long enough that its files go to R2, where they are cheaper to keep. */
  async #coolAllImages(id: string): Promise<void> {
    try {
      const agent = exports.Agent.getByName(id);
      let more = true;
      while (more) {
        more = await agent.coolImages(true);
      }
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "images_not_cooled", id, error: formatError(error) }));
    }
  }

  async #deleteBackupsOf(owner: string, id: string): Promise<void> {
    try {
      const at = Date.now();
      if (await exports.Agent.getByName(id).deleteBackups()) {
        this.#projectImages.release(id, at);
        this.ctx.storage.sql.exec(
          "UPDATE agents SET backups_deleted_at = ? WHERE owner = ? AND id = ?",
          Date.now(),
          owner,
          id,
        );
        // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
        console.log(JSON.stringify({ event: "backups_deleted", id }));
      }
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "backups_not_deleted", id, error: formatError(error) }));
    }
  }

  async #deleteOldBackups(owner: string): Promise<void> {
    if (this.#isDeletingBackups) {
      return;
    }
    this.#isDeletingBackups = true;
    try {
      await runBackupPool(withOldBackups(this.ctx.storage.sql, owner, Date.now()), async (id) => {
        await this.#coolAllImages(id);
        await this.#deleteBackupsOf(owner, id);
      });
      const helpers = helpersWithOldBackups(
        this.ctx.storage.sql,
        owner,
        this.#rowsById(owner),
        Date.now(),
      );
      await runBackupPool(helpers, async (id) => {
        // `withOldBackups` passes over an archived one from here on.
        if (this.#rowsById(owner).get(id)?.archivedAt !== undefined) {
          await this.#coolAllImages(id);
        }
        // It may have been given work while others' files were deleted.
        if (
          isHelperWithOldBackups(
            this.ctx.storage.sql,
            owner,
            id,
            this.#rowsById(owner).get(id),
            Date.now(),
          )
        ) {
          await this.#deleteBackupsOf(owner, id);
        }
      });
      await runBackupPool(
        withEarlierBackups(this.ctx.storage.sql, owner, Date.now()),
        async (id) => {
          if (await exports.Agent.getByName(id).keepLatestBackup()) {
            this.ctx.storage.sql.exec(
              "UPDATE agents SET backups_thinned_at = ? WHERE owner = ? AND id = ?",
              Date.now(),
              owner,
              id,
            );
          }
        },
      );
      await this.#deleteUnusedImages();
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "backups_not_deleted", error: formatError(error) }));
    } finally {
      this.#isDeletingBackups = false;
    }
  }

  /** The ids of the agents that no other agent started. */
  threadIds(owner: string): Array<string> {
    return [...this.#rowsById(owner).values()].flatMap(({ id, parentId }) =>
      parentId === undefined ? [id] : [],
    );
  }

  matchingAgents(owner: string, query: string) {
    return matching([...this.#rowsById(owner).values()], query).map(({ id }) => id);
  }

  #currentList(owner: string) {
    const now = Date.now();
    if (this.#pending === undefined || this.#pending.some(({ until }) => until <= now)) {
      const pending = this.#pending?.filter(({ until }) => until > now) ?? this.approvals(true);
      const byAgent = Map.groupBy(pending, ({ agentId }) => agentId);
      for (const { id, pendingApprovals, needsAt = 0 } of this.#rowsById(owner).values()) {
        const calls = byAgent.get(id);
        const count = calls?.length ?? 0;
        const latest = calls?.[0]?.createdAt ?? 0;
        if (pendingApprovals !== count || latest > needsAt) {
          this.#setAgentApprovalCount(id, count, "running", latest);
        }
      }
      this.#pending = pending;
      this.#pendingRevision = pending.length === 0 ? "-" : listDigest(pending);
    }
    return { rows: this.#rowsById(owner), approvals: this.#pending };
  }

  #currentDrafts(owner: string): { map: Record<string, string>; revision: string } {
    if (this.#drafts !== undefined && this.#drafts.owner === owner) {
      return this.#drafts;
    }
    const map: Record<string, string> = {};
    for (const row of this.ctx.storage.sql
      .exec<{ key: string; revision: string }>(
        "SELECT key, revision FROM draft_versions WHERE owner = ? AND message <> '[]' ORDER BY rowid ASC",
        owner,
      )
      .toArray()) {
      map[row.key] = row.revision;
    }
    for (const row of this.ctx.storage.sql
      .exec<{ key: string; at: number }>(
        "SELECT key, at FROM drafts WHERE owner = ? AND message <> '[]'",
        owner,
      )
      .toArray()) {
      if (!(row.key in map)) {
        map[row.key] = String(row.at);
      }
    }
    const revision = draftsDigest(map);
    this.#drafts = { owner, map, revision };
    return this.#drafts;
  }

  /** Own agents (checking for quiet ones periodically) and pending approvals in one call. */
  async pageList(owner: string, includeArchived = true, since?: string, compact = false) {
    if (Date.now() - this.#quietCheckedAt >= QUIET_CHECK_MS) {
      await this.archiveQuiet(owner, false);
      this.ctx.waitUntil(this.#deleteOldBackups(owner));
    }
    const [from, approvalsAt, draftsAt] = since?.split("/") ?? [];
    const { rows, approvals } = this.#currentList(owner);
    const drafts = this.#currentDrafts(owner);
    const { cursor, ids: changed } = includeArchived
      ? this.#published.since(this.ctx.storage, owner, rows, this.#listChanges, from)
      : this.#listChanges.since();
    const ids = changed?.every((id) => rows.has(id)) ? changed : undefined;
    const agents =
      ids === undefined
        ? this.listAgents(owner, includeArchived)
        : ids.flatMap((id) => rows.get(id) ?? []);
    const sameApprovals = ids !== undefined && this.#pendingRevision === approvalsAt;
    const sameDrafts = ids !== undefined && drafts.revision === draftsAt;
    return {
      agents: compact ? agents.map(compactTask) : agents,
      approvals: sameApprovals ? [] : approvals,
      drafts: sameDrafts ? {} : drafts.map,
      cursor: `${cursor}/${this.#pendingRevision}/${drafts.revision}`,
      delta: ids !== undefined,
      sameApprovals,
      sameDrafts,
    };
  }

  /** Everything the web page needs from Control on first paint, in one call. */
  async pageBoot(
    owner: string,
    compact = false,
  ): Promise<{
    cursor: string;
    agents: Array<AgentRecord>;
    approvals: Array<ApprovalRecord>;
    drafts: Record<string, string>;
    models: { default: { model: string; thinking: string }; models: Array<ModelOption> };
  }> {
    const { agents, approvals, drafts, cursor } = await this.pageList(
      owner,
      true,
      undefined,
      compact,
    );
    const signedIn = this.credentialInfo(owner).map(({ provider }) => provider);
    const offered = modelOptions(
      new Set(signedIn),
      this.antigravityPlan(owner),
      await withOwn(modelProviders(), this.ownProviders(owner)),
    );
    const models = {
      default: defaultModelOf(offered) ?? { model: "", thinking: DEFAULT_THINKING },
      models: offered,
    };
    return { agents, approvals, drafts, models, cursor };
  }

  /** The agents of `owner` that the workspace's members may see, newest first. Archived ones are not among them. */
  sharedAgents(owner: string): Array<AgentRecord> {
    return this.ctx.storage.sql
      .exec<AgentSqlRow>(
        `SELECT ${AGENT_COLUMNS} FROM agents WHERE owner = ? AND sharing IN ('view', 'prompt') AND archived_at IS NULL ORDER BY created_at DESC`,
        owner,
      )
      .toArray()
      .map(toAgentRecord);
  }

  /** Only ids that were visible to members enter this separate change history. */
  sharedChanges(owner: string, since?: string) {
    const { cursor, ids } = this.#listChanges.since(this.#sharedCursor);
    if (ids === undefined) {
      for (const row of this.sharedAgents(owner)) {
        this.#sharedRows.set(row.id, row);
      }
    } else {
      for (const row of this.#listRows(owner, ids)) {
        if (row.archived_at === null && (row.sharing === "view" || row.sharing === "prompt")) {
          this.#sharedRows.set(row.id, toAgentRecord(row));
        } else {
          this.#sharedRows.delete(row.id);
        }
      }
    }
    this.#sharedCursor = cursor;
    const changes = this.#sharedChanges.since(
      this.ctx.storage,
      owner,
      this.#sharedRows,
      this.#listChanges,
      since,
    );
    return {
      cursor: changes.cursor,
      delta: changes.ids !== undefined,
      removed: changes.ids?.filter((id) => !this.#sharedRows.has(id)) ?? [],
      agents:
        changes.ids === undefined
          ? Array.from(this.#sharedRows.values()).sort(listOrder)
          : changes.ids.flatMap((id) => this.#sharedRows.get(id) ?? []),
    };
  }

  /** This owner's projects by name, each with how many agents no other agent started are in it. */
  projects(): Array<AgentProject & { agents: number }> {
    return this.#projects.all();
  }

  affectedAgents(id: string) {
    return this.#projects.affected(id);
  }

  project(id: string): AgentProject | undefined {
    return this.#projects.get(id);
  }

  addProject(project: Omit<AgentProject, "id">): AgentProject | { error: string } {
    try {
      return this.#projects.add(project);
    } catch (error) {
      return { error: formatError(error) };
    }
  }

  /**
   * Changes a project; undefined when there is none. With a `sharing`, the agents in it are shared so at once. Without
   * one they follow the workspace from now on, and those that exist stay as they are.
   */
  changeProject(
    id: string,
    change: ProjectChange,
  ): { project: AgentProject; agents: Array<string> } | { error: string } | undefined {
    try {
      const project = this.#projects.change(id, change);
      if (project === undefined) {
        return undefined;
      }
      const { sharing } = change;
      const affected =
        change.name !== undefined || (sharing !== undefined && sharing !== null)
          ? this.#projects.agents(id)
          : [];
      for (const agent of affected) {
        this.#noteListChange(agent);
      }
      const agents = sharing === undefined || sharing === null ? [] : affected;
      for (const agent of agents) {
        this.ctx.storage.sql.exec(
          "UPDATE agents SET sharing = ? WHERE id = ?",
          sharing === "private" ? null : (sharing ?? null),
          agent,
        );
      }
      return { project, agents };
    } catch (error) {
      return { error: formatError(error) };
    }
  }

  /** Its agents stay as they are, in no project. */
  removeProject(id: string): boolean {
    for (const agent of this.#projects.agents(id)) {
      this.#noteListChange(agent);
    }
    return this.#projects.remove(id);
  }

  /**
   * Puts an agent in a project, or in none, with the agent that started it and every agent below that one. They are
   * then shared as a new agent there would be: as the project says, or else as `workspaceSharing` does. Undefined when
   * there is no such agent or project.
   */
  moveAgent(
    owner: string,
    agentId: string,
    projectId: string | undefined,
    workspaceSharing: Sharing,
  ): { agents: Array<string>; sharing: Sharing } | undefined {
    const project = projectId === undefined ? undefined : this.#projects.get(projectId);
    const passed = new Set<string>();
    let next: string | null = agentId;
    let root: string | undefined;
    while (next !== null && !passed.has(next)) {
      const row: { parent_id: string | null } | undefined = this.ctx.storage.sql
        .exec<{ parent_id: string | null }>(
          "SELECT parent_id FROM agents WHERE owner = ? AND id = ?",
          owner,
          next,
        )
        .toArray()[0];
      if (row === undefined) {
        break;
      }
      passed.add(next);
      root = next;
      next = row.parent_id;
    }
    if (root === undefined || (projectId !== undefined && project === undefined)) {
      return undefined;
    }
    const sharing = project?.sharing ?? workspaceSharing;
    const agents = this.agentTree(owner, root);
    this.#projects.put(agents, project?.id);
    this.#share(owner, agents, sharing);
    return { agents, sharing };
  }

  /** Shares `rootId` and every agent below it as `sharing` says. */
  shareAgentTree(owner: string, rootId: string, sharing: Sharing): Array<string> {
    const tree = this.agentTree(owner, rootId);
    this.#share(owner, tree, sharing);
    return tree;
  }

  #share(owner: string, tree: ReadonlyArray<string>, sharing: Sharing): void {
    for (const id of tree) {
      this.ctx.storage.sql.exec(
        "UPDATE agents SET sharing = ? WHERE owner = ? AND id = ?",
        sharing === "private" ? null : sharing,
        owner,
        id,
      );
      this.#noteListChange(id);
    }
  }

  /** What an archive of this family would stop, from the last reports. */
  archivePlan(owner: string, rootId: string) {
    const tree = this.agentTree(owner, rootId);
    const rows = this.ctx.storage.sql
      .exec<
        Pick<
          AgentSqlRow,
          "id" | "name" | "status" | "pending_approvals" | "schedules" | "portals" | "created_at"
        >
      >(
        `SELECT id, name, status, pending_approvals, schedules, portals, created_at FROM agents
        WHERE owner = ? AND id IN (SELECT value FROM json_each(?))`,
        owner,
        JSON.stringify(tree),
      )
      .toArray();
    const byId = new Map(rows.map((row) => [row.id, row]));
    const watched = this.#watched(tree);
    const family = tree.flatMap((id) => {
      const row = byId.get(id);
      if (row === undefined) {
        return [];
      }
      return [
        {
          id,
          name: row.name,
          status: parseRunState(row.status),
          pendingApprovals: row.pending_approvals ?? 0,
          createdAt: row.created_at,
          watches: watched.get(id) ?? [],
          ...wakesOf(row.schedules, this.env.PORTAL_DOMAIN === "" ? null : row.portals),
        },
      ];
    });
    const members = family.map(({ id, name, status, pendingApprovals }) => ({
      id,
      name,
      busy: isAgentBusy(status) || pendingApprovals > 0,
    }));
    const waiting = family
      .filter(({ watches, schedules = [] }) => watches.length + schedules.length > 0)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(({ name }) => name);
    return { family, members, ends: archiveEnds(family), waiting };
  }

  /** Whether a watch, a schedule or an agent below it that is at work may still wake `id`. */
  mayWake(owner: string, id: string): boolean {
    return this.archivePlan(owner, id).waiting.length > 0 || this.isWorkBelow(owner, id);
  }

  /**
   * Whether `id` is in the middle of work that will wake it by itself: its command, a look at it soon, GitHub, or an
   * agent below it. A runner isn't such a wait, as it may be its owner who has to bring that back.
   */
  goesOn(owner: string, id: string): boolean {
    const { family, members } = this.archivePlan(owner, id);
    const now = { updatedAt: Date.now() };
    return (
      members.some((member) => member.id !== id && member.busy) ||
      family.some(
        ({ watches, schedules = [] }) =>
          awaitedBy({ watches }).watches.some((url) => !isRunnerWatch(url)) ||
          schedules.some((row) => isOwnWork(now, row)),
      )
    );
  }

  /** Whether an agent that `id` started, or one of theirs, is at work. */
  isWorkBelow(owner: string, id: string): boolean {
    return this.archivePlan(owner, id).members.some((member) => member.id !== id && member.busy);
  }

  /** Archives `rootId` and every agent below it, or none of them while one is busy. */
  archiveAgentTree(owner: string, rootId: string, expected?: ReadonlyArray<string>): ArchiveResult {
    return this.#applyArchive(owner, this.archivePlan(owner, rootId), expected);
  }

  #applyArchive(
    owner: string,
    { members, ends }: ReturnType<Control["archivePlan"]>,
    expected?: ReadonlyArray<string>,
  ): ArchiveResult {
    if (expected !== undefined && addedSince(expected, ends)) {
      return { archived: [], busy: [], changed: true };
    }
    const tree = members.map(({ id }) => id);
    const busy = members.filter((member) => member.busy);
    if (busy.length > 0) {
      return { archived: [], busy: busy.map((agent) => agent.name) };
    }
    this.#markArchived(owner, tree);
    return { archived: tree, busy: [] };
  }

  #markArchived(owner: string, tree: ReadonlyArray<string>): void {
    const now = Date.now();
    for (const id of tree) {
      this.ctx.storage.sql.exec(
        `UPDATE agents SET archived_at = COALESCE(archived_at, ?),
           seen_through = CASE WHEN seen_through IS NULL OR seen_through < said_through THEN said_through ELSE seen_through END
         WHERE owner = ? AND id = ?`,
        now,
        owner,
        id,
      );
      this.#noteListChange(id);
    }
  }

  /** Archives an agent and every agent below it, and ends what would wake them. */
  async archive(
    owner: string,
    rootId: string,
    expected?: ReadonlyArray<string>,
  ): Promise<ArchiveResult> {
    return this.#endWakes(owner, this.archiveAgentTree(owner, rootId, expected));
  }

  async #endWakes(owner: string, result: ArchiveResult): Promise<ArchiveResult> {
    if (result.archived.length === 0) {
      return result;
    }
    const rows = this.ctx.storage.sql
      .exec<{ id: string; schedules: string | null; portals: string | null }>(
        `SELECT id, schedules, portals FROM agents
         WHERE owner = ? AND id IN (SELECT value FROM json_each(?))`,
        owner,
        JSON.stringify(result.archived),
      )
      .toArray();
    const byId = new Map(rows.map((row) => [row.id, row]));
    const queue = [...result.archived];
    // agent-default (not a user rule): 2027-01-01 — concurrent wake cleanup when archiving an agent tree.
    await Promise.all(
      Array.from({ length: Math.min(10, queue.length) }, async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          const row = byId.get(id);
          const hasSchedules = row?.schedules !== null && row?.schedules !== undefined;
          // Without a domain for portals no agent has one open, and its object need not wake to be asked.
          const hasPortals =
            this.env.PORTAL_DOMAIN !== "" && row?.portals !== null && row?.portals !== undefined;
          const agent = hasSchedules || hasPortals ? exports.Agent.getByName(id) : undefined;
          await Promise.all([
            this.unwatch(id),
            ...(hasSchedules && agent !== undefined ? [agent.unschedule()] : []),
            ...(hasPortals && agent !== undefined ? [agent.closePortals()] : []),
          ]);
        }
      }),
    );
    return result;
  }

  /**
   * As `archive`, when an agent rather than its owner asks: none of them either while one waits for a watch or a
   * schedule, which archiving would end.
   */
  async archiveAtRest(owner: string, rootId: string): Promise<ArchiveResult & Waiting> {
    const plan = this.archivePlan(owner, rootId);
    const { waiting } = plan;
    return waiting.length > 0
      ? { archived: [], busy: [], waiting }
      : { ...(await this.#endWakes(owner, this.#applyArchive(owner, plan))), waiting };
  }

  /** The names of `rootId` and the agents below it that a watch or a schedule will wake. */
  waitingIn(owner: string, rootId: string): Array<string> {
    return this.archivePlan(owner, rootId).waiting;
  }

  restoreAgents(owner: string, ids: ReadonlyArray<string>): void {
    const now = Date.now();
    for (const id of ids) {
      writeRestored(this.ctx.storage.sql, owner, id, now);
      this.#noteListChange(id);
    }
  }

  nameAgent(owner: string, id: string, name: string, task: string): void {
    this.ctx.storage.sql.exec(
      "UPDATE agents SET name = ?, task = ? WHERE owner = ? AND id = ?",
      name,
      task,
      owner,
      id,
    );
    this.#noteListChange(id);
  }

  /** Keeps an agent's schedules for the list of agents. The agent itself runs them. */
  setSchedules(owner: string, id: string, schedules: ReadonlyArray<Schedule>): void {
    this.ctx.storage.sql.exec(
      "UPDATE agents SET schedules = ? WHERE owner = ? AND id = ?",
      schedules.length === 0 ? null : JSON.stringify(schedules),
      owner,
      id,
    );
    this.#noteListChange(id);
  }

  #agentRecord(row: AgentSqlRow): AgentRecord {
    return toAgentRecord(this.env.PORTAL_DOMAIN === "" ? { ...row, portals: null } : row);
  }

  /** False, and nothing listed, for an archived agent, which has no portals. */
  setPortals(owner: string, id: string, portals: ReadonlyArray<PortalRow>): boolean {
    const isListed =
      portals.length === 0 ||
      this.ctx.storage.sql
        .exec("SELECT 1 FROM agents WHERE owner = ? AND id = ? AND archived_at IS NULL", owner, id)
        .toArray().length > 0;
    this.ctx.storage.sql.exec(
      "UPDATE agents SET portals = ? WHERE owner = ? AND id = ?",
      portals.length === 0 || !isListed ? null : JSON.stringify(portals),
      owner,
      id,
    );
    this.#noteListChange(id);
    return isListed;
  }

  setAgentModel(owner: string, id: string, model: string): void {
    this.ctx.storage.sql.exec(
      "UPDATE agents SET model = ? WHERE owner = ? AND id = ?",
      model,
      owner,
      id,
    );
    this.#noteListChange(id);
  }

  /** The identity, sharing and status fields the Worker needs before routing a call. */
  agentForRoute(owner: string, id: string): RouteAgent | undefined {
    const row = this.ctx.storage.sql
      .exec<RouteRow>(
        `SELECT id, owner, sandbox_provider, sandbox_trial, model, status, target, pending_approvals, sharing, archived_at,
        needs_answer, CASE WHEN asks IS NOT NULL THEN '' END AS asks, owed, said_through, seen_through
       FROM agents WHERE owner = ? AND id = ?`,
        owner,
        id,
      )
      .toArray()[0];
    return row === undefined ? undefined : routeAgent(row);
  }

  agent(owner: string, id: string): AgentRecord | undefined {
    const row = this.ctx.storage.sql
      .exec<AgentSqlRow>(
        `SELECT ${AGENT_COLUMNS} FROM agents WHERE owner = ? AND id = ?`,
        owner,
        id,
      )
      .toArray()[0];
    return row === undefined ? undefined : this.#agentRecord(row);
  }

  agentTree(owner: string, rootId: string): Array<string> {
    const family = this.ctx.storage.sql
      .exec<{ id: string; parent_id: string | null }>(
        `WITH RECURSIVE tree(id) AS (
         VALUES(?) UNION SELECT a.id FROM agents a JOIN tree ON a.parent_id = tree.id WHERE a.owner = ?)
       SELECT id, parent_id FROM agents WHERE owner = ? AND id IN (SELECT id FROM tree) ORDER BY created_at DESC`,
        rootId,
        owner,
        owner,
      )
      .toArray();
    return collectDescendants(
      family.map(({ id, parent_id }) => ({ id, parentId: parent_id ?? undefined })),
      rootId,
    );
  }

  /** The files with these ids, in their order; undefined when one is missing. */
  fileRefs(owner: string, ids: ReadonlyArray<string>): Array<FileRef> | undefined {
    const refs = ids.flatMap((id): Array<FileRef> => {
      const file = this.getFile(owner, id);
      return file === undefined
        ? []
        : [{ id: file.id, name: file.name, contentType: file.contentType, size: file.size }];
    });
    return refs.length === ids.length ? refs : undefined;
  }

  /** Says that a person's uploads `ids` came with a message to `agentId`, for those who may read that agent. */
  bindFiles(owner: string, ids: ReadonlyArray<string>, agentId: string): void {
    for (const id of ids) {
      this.ctx.storage.sql.exec(
        "UPDATE files SET target_agent_id = ? WHERE owner = ? AND id = ? AND agent_id = '' AND target_agent_id IS NULL",
        agentId,
        owner,
        id,
      );
    }
  }

  /** A file of `agentId`'s conversation, for a member who may read it: one the agent made or was sent. */
  agentFile(owner: string, agentId: string, id: string): FileRecord | undefined {
    const row = this.ctx.storage.sql
      .exec<FileSqlRow>(
        `SELECT * FROM files WHERE owner = ? AND id = ?
         AND (agent_id = ? OR target_agent_id = ?)`,
        owner,
        id,
        agentId,
        agentId,
      )
      .toArray()[0];
    return row === undefined ? undefined : toFileRecord(row);
  }

  registerFile(record: FileRecord): void {
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO files (
				id, owner, requester, agent_id, target_agent_id, name, content_type, size, r2_key, note, part_of, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      record.id,
      record.owner,
      record.requester,
      record.agentId,
      record.targetAgentId ?? null,
      record.name,
      record.contentType,
      record.size,
      record.r2Key,
      record.note ?? null,
      record.partOf ?? null,
      record.createdAt,
    );
  }

  getFile(owner: string, id: string): FileRecord | undefined {
    const row = this.ctx.storage.sql
      .exec<FileSqlRow>("SELECT * FROM files WHERE owner = ? AND id = ?", owner, id)
      .toArray()[0];
    return row === undefined ? undefined : toFileRecord(row);
  }

  listFiles(owner: string, agentId?: string): Array<FileRecord> {
    const rows =
      agentId !== undefined
        ? this.ctx.storage.sql
            .exec<FileSqlRow>(
              "SELECT * FROM files WHERE owner = ? AND (agent_id = ? OR target_agent_id = ?) ORDER BY created_at DESC LIMIT 100",
              owner,
              agentId,
              agentId,
            )
            .toArray()
        : this.ctx.storage.sql
            .exec<FileSqlRow>(
              "SELECT * FROM files WHERE owner = ? ORDER BY created_at DESC LIMIT 100",
              owner,
            )
            .toArray();
    return rows.map(toFileRecord);
  }

  /** What the agent sent its owner to keep: not what its views of the conversation are made of. */
  sentFiles(owner: string, agentId: string): Array<SentFile> {
    return this.ctx.storage.sql
      .exec<FileSqlRow>(
        `SELECT * FROM files WHERE owner = ? AND agent_id = ? AND target_agent_id IS NULL AND part_of IS NULL
         AND content_type NOT LIKE '${UI_VIEW_TYPES}%' ORDER BY created_at DESC LIMIT 100`,
        owner,
        agentId,
      )
      .toArray()
      .map(({ id, name, content_type, size, note, created_at }) => ({
        id,
        name,
        contentType: content_type,
        size,
        createdAt: created_at,
        ...(note !== null && { note }),
      }));
  }

  deleteFile(owner: string, id: string): FileRecord | undefined {
    const existing = this.getFile(owner, id);
    if (existing === undefined) {
      return undefined;
    }
    this.ctx.storage.sql.exec("DELETE FROM files WHERE owner = ? AND id = ?", owner, id);
    return existing;
  }

  recordEgress(entry: EgressLogEntry): void {
    this.#egressLog.write(entry);
  }

  listEgress(owner: string, agentId?: string, limit = 100): Array<EgressLogEntry> {
    const capped = Math.max(1, Math.min(limit, 500));
    const rows = this.#egressLog.list<EgressSqlRow>(owner, agentId, capped);
    return rows.map(toEgressLogEntry);
  }

  async registerRunner(
    owner: string,
    id: string,
    name?: string,
    defaultCwd?: string,
  ): Promise<RegisteredRunnerResult> {
    const token = generateBearerToken("rnr");
    const tokenHash = await hashToken(token);
    const now = Date.now();
    const cleanName = name && name.trim() !== "" ? name.trim() : id;
    const cleanCwd = defaultCwd && defaultCwd.trim() !== "" ? defaultCwd.trim() : null;
    const existing = this.getRunner(owner, id);
    const rotating = existing !== undefined && existing.revokedAt === undefined;
    this.ctx.storage.sql.exec(
      `INSERT INTO runners (id, owner, name, token_hash, default_cwd, online, created_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, NULL)
       ON CONFLICT (id) DO UPDATE SET
         name = excluded.name,
         token_hash = excluded.token_hash,
         default_cwd = COALESCE(excluded.default_cwd, runners.default_cwd),
         revoked_at = NULL`,
      id,
      owner,
      cleanName,
      tokenHash,
      cleanCwd,
      now,
    );
    await exports.Directory.getByName("directory").registerRunnerToken(owner, id, tokenHash);
    if (rotating) {
      await exports.Runner.getByName(runnerDoName(owner, id))
        .disconnect("runner token rotated")
        .catch(() => {});
    }
    const saved = this.getRunner(owner, id);
    if (saved === undefined) {
      throw new Error(`Failed to save runner ${id}`);
    }
    return { runner: saved, token };
  }

  /** Active runner token hash while not revoked; undefined when unknown or revoked. */
  runnerTokenHash(owner: string, id: string): string | undefined {
    const row = this.ctx.storage.sql
      .exec<{ token_hash: string }>(
        "SELECT token_hash FROM runners WHERE owner = ? AND id = ? AND revoked_at IS NULL",
        owner,
        id,
      )
      .toArray()[0];
    return row?.token_hash;
  }

  /** Starts a watch for an agent. Refusals come back as text, for the agent to read. */
  async watchGitHub(
    agentId: string,
    target: WatchTarget,
  ): Promise<{ text: string; isError: boolean }> {
    try {
      return { text: await this.#watches.add(agentId, target), isError: false };
    } catch (error) {
      return { text: formatError(error), isError: true };
    }
  }

  gitHubWatches(agentId: string): Array<Watch> {
    return this.#watches.list(agentId);
  }

  async runnerWatches(
    agentId: string,
    change?:
      | { action: "stop"; runner?: string }
      | { action: "watch"; runner: string; id: string; message: string },
  ) {
    if (change?.action === "stop") {
      return this.#runnerWatches.remove(
        agentId,
        change.runner === undefined ? undefined : `runner:${change.runner}`,
      );
    }
    if (change?.action === "watch") {
      await this.lifecycle.start();
      const owner = this.#owner();
      const agent = this.agent(owner, agentId);
      const runner = this.getRunner(owner, change.runner);
      if (agent === undefined || agent.archivedAt !== undefined) {
        throw new Error("Agent is not active.");
      }
      if (runner === undefined || runner.revokedAt !== undefined) {
        throw new Error(`No paired runner named ${change.runner}.`);
      }
      await this.#runnerWatches.add(agentId, runner.id, change.id, change.message);
    }
    return this.#runnerWatches.all(agentId);
  }

  /** Starts a watch of a Worker; false when no alerts can arrive. */
  watchWorker(agentId: string, worker: string): boolean {
    if (this.cloudflareAlertsSecret() === undefined) {
      return false;
    }
    this.#workerWatches.add(agentId, worker);
    return true;
  }

  workerWatches(agentId: string): Array<{ url: string }> {
    return this.#workerWatches.all(agentId);
  }

  unwatchWorkers(agentId: string, url?: string): Array<{ url: string }> {
    return this.#workerWatches.remove(agentId, url);
  }

  /** What Cloudflare sends with its alerts, once the owner has set them up. */
  cloudflareAlertsSecret(): string | undefined {
    return this.secret(this.#owner(), "cloudflare-alerts");
  }

  workerFailed(issue: WorkerIssue): Promise<void> {
    return this.#workerWatches.tell(issue);
  }

  #gitHub(): AskGitHub {
    const token = this.secret(this.#owner(), "github");
    if (token === undefined) {
      throw new Error("Your owner hasn't stored a GitHub login yet.");
    }
    return askGitHub(token, this.#githubCopies);
  }

  /** The repository `text` names, or why no agent can start in it. */
  async openProject(
    text: string,
  ): Promise<{ project: Project } | { error: string; isForNow?: true }> {
    const ref = parseRepo(text);
    if (ref === undefined) {
      return { error: "Name a GitHub repository as owner/name or owner/name@branch." };
    }
    try {
      return { project: await openProject(ref, this.#gitHub()) };
    } catch (error) {
      if (error instanceof Error && error.name === "GitHubBusy") {
        return { error: error.message, isForNow: true };
      }
      if (error instanceof DOMException && error.name === "TimeoutError") {
        return { error: "GitHub didn't answer in time.", isForNow: true };
      }
      return { error: formatError(error) };
    }
  }

  /** What a new agent's workspace starts from, if anything. */
  projectImages(agentId: string, project: Project, provider: SandboxProvider): ProjectImages {
    return this.#projectImages.take(agentId, project.repo, project.branch, provider);
  }

  listProjectImages(): Array<KeptProjectImage> {
    return this.#projectImages.list();
  }

  // Cloudflare can keep a busy agent on the release before this one for an hour: it finds no snapshot, and keeps none.
  projectSetups() {
    return { generation: 0 };
  }

  projectSnapshots(): Array<never> {
    return [];
  }

  keepProjectSnapshot(): boolean {
    return false;
  }

  dropProjectSnapshot(): void {}

  forgetProjectSnapshots(repo: string): number {
    return this.forgetProjectSetups(repo);
  }

  async keepProjectImage(
    agentId: string,
    image: KeptProjectImage,
    generation: number,
  ): Promise<boolean> {
    const isKept = this.#projectImages.keep(agentId, image, generation);
    await this.#deleteUnusedImages();
    return isKept;
  }

  async #deleteUnusedImages(): Promise<void> {
    const ids = this.#projectImages.unused();
    if (ids.length > 0) {
      await this.env.FILES.delete(ids.map((id) => projectImageKey(this.#owner(), id)));
      this.#projectImages.drop(ids);
    }
  }

  /** What the project of one of the owner's agents picked for its sandboxes. */
  pickedSandboxSize(agentId: string): SizeChoice | undefined {
    const agent = this.agent(this.#owner(), agentId);
    return agent?.project && this.#projects.get(agent.project.id)?.sandboxSize;
  }

  sandboxSize(repo: string, child?: boolean, withPressure: boolean | "all sizes" = false) {
    const { size, repeatedOom, oomFloor } = rememberedSize(this.ctx.storage.kv, {
      repo,
      child: child ?? false,
    });
    if (withPressure) {
      return withPressure === "all sizes"
        ? { project: size, repeatedOom, oomFloor }
        : { ...earlierSizes(size, oomFloor), repeatedOom };
    }
    return child === undefined ? legacySize(size) : size;
  }

  outgrewSandbox(repo: string): boolean {
    return this.sandboxSize(repo) === "big";
  }

  noteOutgrownSandbox(
    repo: string,
    size: ReturnType<typeof legacySize> = "big",
    sample?: SizeSample & { child: boolean },
  ): void {
    if (sample) {
      rememberSize(this.ctx.storage.kv, sample, { repo, child: sample.child });
    } else {
      this.ctx.storage.kv.put(`${size}Sandbox:${repo}`, Date.now());
    }
  }

  forgetProjectSetups(repo: string): number {
    return this.#projectImages.forget(repo);
  }

  /** None for an owner without a GitHub login, such as a member who has stored none: that is no failure of ours. */
  async repositories(force = false): Promise<Array<RepositoryOption>> {
    const owner = this.#owner();
    const token = this.secret(owner, "github");
    if (token === undefined) {
      this.#forgetRepositories(owner);
      return [];
    }
    const cached = this.ctx.storage.kv.get<{ at: number; items: Array<RepositoryOption> }>(
      `repositories:${owner}`,
    );
    if (!force && cached !== undefined && cached.items.length > 0) {
      if (Date.now() - cached.at >= REPOSITORIES_TTL_MS) {
        this.ctx.waitUntil(this.#refreshRepositories(owner, token).catch(() => {}));
      }
      return cached.items;
    }
    return await this.#refreshRepositories(owner, token);
  }

  #refreshRepositories(owner: string, token: string): Promise<Array<RepositoryOption>> {
    const existing = this.#refreshingRepositories.get(owner);
    if (existing !== undefined) {
      return existing;
    }
    const promise = (async () => {
      const items = await listRepositories(askGitHub(token, this.#githubCopies));
      if (items.length > 0 && this.secret(owner, "github") === token) {
        this.ctx.storage.kv.put(`repositories:${owner}`, { at: Date.now(), items });
      }
      return items;
    })().finally(() => {
      if (this.#refreshingRepositories.get(owner) === promise) {
        this.#refreshingRepositories.delete(owner);
      }
    });
    this.#refreshingRepositories.set(owner, promise);
    return promise;
  }

  #forgetRepositories(owner: string): void {
    this.ctx.storage.kv.delete(`repositories:${owner}`);
    this.#refreshingRepositories.delete(owner);
  }

  /** The sites are those of the owner of this deployment. */
  async siteVisits(query: VisitsQuery): Promise<{ text: string; isError: boolean }> {
    if (this.#owner() !== this.env.OWNER) {
      return { text: "Your owner has no such sites.", isError: true };
    }
    if (this.env.VISITS === undefined) {
      return { text: "Site visits are unavailable on test copies.", isError: true };
    }
    const { results } = await this.env.VISITS.prepare(VISITS_SQL)
      .bind(...visitsParameters(query))
      .all<VisitRow>();
    return { text: visitsText(query, results), isError: false };
  }

  /** What Cloudflare has recorded, read with a key of the owner's that can change nothing. */
  async workerFailures(query: FailuresQuery): Promise<{ text: string; isError: boolean }> {
    const key = this.secret(this.#owner(), "cloudflare-observability");
    if (key === undefined) {
      const text =
        "Your owner hasn't stored a key for reading failures yet; the README of cloud-agents says how.";
      return { text, isError: true };
    }
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${this.env.ACCOUNT_ID}${failuresPath(query)}`,
      { headers: { authorization: `Bearer ${key}` } },
    );
    if (!response.ok) {
      const text = `Cloudflare answered ${response.status}: ${(await response.text()).slice(0, 500)}`;
      return { text, isError: true };
    }
    return { text: failuresText(query, parseJsonObject(await response.text())), isError: false };
  }

  unwatchGitHub(agentId: string, url?: string): Promise<Array<Watch>> {
    return this.#watches.remove(agentId, url);
  }

  /** Ends the agent's watch of `url`, wherever it is, or all of them. */
  async unwatch(agentId: string, url?: string): Promise<number> {
    const runners = this.#runnerWatches.remove(agentId, url);
    const workers = this.unwatchWorkers(agentId, url);
    return runners.length + workers.length + (await this.unwatchGitHub(agentId, url)).length;
  }

  gitHubHook(hookId: number): { repo: string; secret: string } | undefined {
    return this.#watches.hook(hookId);
  }

  gitHubNews(repo: string, news: GitHubNews): Promise<void> {
    return this.#watches.tell(repo, news);
  }

  async watchJob(name: string, enabled: boolean) {
    await this.lifecycle.start();
    if (enabled) {
      await this.#jobWatches.add(name);
    } else {
      await this.#jobWatches.remove(name);
    }
    return this.#jobWatches.list();
  }

  jobWatches() {
    return this.#jobWatches.list();
  }

  registerJob(name: string): void {
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO jobs (name, created_at) VALUES (?, ?)",
      name,
      Date.now(),
    );
  }

  removeJob(name: string): void {
    this.ctx.storage.sql.exec("DELETE FROM jobs WHERE name = ?", name);
  }

  jobNames(): Array<string> {
    return this.ctx.storage.sql
      .exec<{ name: string }>("SELECT name FROM jobs ORDER BY name")
      .toArray()
      .map(({ name }) => name);
  }

  #profileSecret(): string {
    if (!profilesEnabled(this.env.PROFILE_KEY)) {
      throw new Error(PROFILES_DISABLED);
    }
    return this.env.PROFILE_KEY;
  }

  profiles() {
    this.#profileSecret();
    return Array.from(
      this.ctx.storage.kv.list<ChromeProfile>({ prefix: "profile:" }),
      ([, profile]) => ({ name: profile.name }),
    );
  }

  profile(name: string): ChromeProfile | undefined {
    this.#profileSecret();
    return this.ctx.storage.kv.get<ChromeProfile>(`profile:${name.toLowerCase()}`);
  }

  createProfile(name: string): boolean {
    if (this.profile(name)) {
      return false;
    }
    this.ctx.storage.kv.put(`profile:${name.toLowerCase()}`, {
      name,
      id: crypto.randomUUID(),
    } satisfies ChromeProfile);
    return true;
  }

  async deleteProfile(name: string): Promise<boolean> {
    const profile = this.profile(name);
    if (!profile) {
      return false;
    }
    return this.#locked(profile.id, async () => {
      if (this.profile(name)?.id !== profile.id) {
        return false;
      }
      await this.env.FILES.delete(profileKey(this.#owner(), profile));
      this.ctx.storage.kv.delete(`profile:${name.toLowerCase()}`);
      return true;
    });
  }

  selectProfile(agentId: string, profile: ChromeProfile | null): void {
    const key = `selectedProfile:${agentId}`;
    if (profile === null) {
      this.ctx.storage.kv.delete(key);
    } else if (this.profile(profile.name)?.id === profile.id) {
      this.ctx.storage.kv.put(key, profile);
    } else {
      throw new Error("Profile was deleted");
    }
  }

  sandboxSettings(agentId: string) {
    const key = `selectedProfile:${agentId}`;
    let profile = this.ctx.storage.kv.get<ChromeProfile>(key);
    if (profile && this.profile(profile.name)?.id !== profile.id) {
      this.ctx.storage.kv.delete(key);
      profile = undefined;
    }
    return { profile, route: this.#networkRoute(agentId) };
  }

  async loadProfile(
    profile: ChromeProfile,
  ): Promise<ReadableStream<Uint8Array> | null | undefined> {
    const owner = this.#owner();
    if (this.profile(profile.name)?.id !== profile.id) {
      return undefined;
    }
    const object = await this.env.FILES.get(profileKey(owner, profile));
    return object === null
      ? null
      : profileArchive(
          "decrypt",
          this.#profileSecret(),
          owner,
          profile.id,
          object.customMetadata?.["salt"],
          object.size,
          object.body,
        );
  }

  async saveProfile(profile: ChromeProfile, body: ReadableStream, size: number): Promise<boolean> {
    return this.#locked(profile.id, async () => {
      if (this.profile(profile.name)?.id !== profile.id) {
        await body.cancel();
        return false;
      }
      const owner = this.#owner();
      const salt = crypto.randomUUID();
      const length = archiveSize(size);
      const encrypted = await profileArchive(
        "encrypt",
        this.#profileSecret(),
        owner,
        profile.id,
        salt,
        length,
        body,
      );
      await this.env.FILES.put(
        profileKey(owner, profile),
        encrypted.pipeThrough(new FixedLengthStream(length)),
        {
          customMetadata: { salt },
        },
      );
      return true;
    });
  }

  #networkRoute(agentId: string): NetworkRoute {
    // agent-default (not a user rule): 2026-12-26 — routes are opt-in per sandbox, as in Amp.
    return this.ctx.storage.kv.get<NetworkRoute>(`network:${agentId}`) ?? "off";
  }

  setNetwork(agentId: string, route: NetworkRoute) {
    const { kv } = this.ctx.storage;
    const previous = this.#networkRoute(agentId);
    const key = `networkReset:${agentId}`;
    const reset = networkReset(
      previous,
      route,
      kv.get<NetworkReset>(key),
      this.listRunners(this.#owner()),
    );
    if (reset && previous !== route) {
      kv.put(`network:${agentId}`, route);
      kv.put(key, reset);
    }
    return { ...this.network(agentId), reset };
  }

  confirmNetworkReset(agentId: string, id: string): void {
    const key = `networkReset:${agentId}`;
    if (this.ctx.storage.kv.get<NetworkReset>(key)?.id === id) {
      this.ctx.storage.kv.delete(key);
    }
  }

  network(agentId: string) {
    const route = this.#networkRoute(agentId);
    const runners = this.listRunners(this.#owner())
      .filter((r) => r.online && r.revokedAt === undefined && r.capabilities?.includes("network"))
      .map((r) => r.id);
    return { route, runners };
  }

  forwarding(agentId: string) {
    const { route, runners } = this.network(agentId);
    return { route, runners: forwardingRunners(route, runners) };
  }

  getRunner(owner: string, id: string): RunnerRecord | undefined {
    const row = this.ctx.storage.sql
      .exec<RunnerSqlRow>("SELECT * FROM runners WHERE owner = ? AND id = ?", owner, id)
      .toArray()[0];
    return row === undefined ? undefined : toRunnerRecord(row);
  }

  listRunners(owner: string): Array<RunnerRecord> {
    return this.ctx.storage.sql
      .exec<RunnerSqlRow>("SELECT * FROM runners WHERE owner = ? ORDER BY created_at DESC", owner)
      .toArray()
      .map(toRunnerRecord);
  }

  async revokeRunner(owner: string, id: string): Promise<RunnerRecord | undefined> {
    const existing = this.getRunner(owner, id);
    if (existing === undefined) {
      return undefined;
    }
    const now = Date.now();
    this.ctx.storage.sql.exec(
      "UPDATE runners SET revoked_at = COALESCE(revoked_at, ?), online = 0 WHERE owner = ? AND id = ?",
      now,
      owner,
      id,
    );
    await Promise.all([
      exports.Directory.getByName("directory").revokeRunnerToken(owner, id),
      exports.Runner.getByName(runnerDoName(owner, id))
        .disconnect("runner revoked")
        .catch(() => {}),
    ]);
    return this.getRunner(owner, id) ?? existing;
  }

  async updateRunnerPresence(
    owner: string,
    id: string,
    update: RunnerPresenceUpdate,
  ): Promise<void> {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `UPDATE runners
       SET online = ?,
           problem = ?,
           hostname = COALESCE(?, hostname),
           platform = COALESCE(?, platform),
           default_cwd = COALESCE(?, default_cwd),
           capabilities = COALESCE(?, capabilities),
           last_seen_at = ?
       WHERE owner = ? AND id = ? AND revoked_at IS NULL`,
      update.online ? 1 : 0,
      update.problem ?? null,
      update.hostname ?? null,
      update.platform ?? null,
      update.defaultCwd ?? null,
      update.capabilities !== undefined ? JSON.stringify(update.capabilities) : null,
      now,
      owner,
      id,
    );
    if (
      update.online &&
      owner === this.#owner() &&
      this.#runnerWatches.all().some((watch) => watch.runner === id)
    ) {
      await this.lifecycle.start();
      await this.#runnerWatches.check(id);
    }
  }
}

export type ArchiveResult = { archived: Array<string>; busy: Array<string>; changed?: true };
type Waiting = { waiting: Array<string> };

type AgentSqlRow = {
  id: string;
  owner: string;
  requester: string | null;
  parent_id: string | null;
  request_id: string | null;
  started_in: "page" | null;
  name: string;
  task: string;
  model: string;
  target: string | null;
  cwd: string | null;
  repo: string | null;
  allowed_domains: string | null;
  sandbox_provider: SandboxProvider | null;
  sandbox_trial: SandboxProvider | null;
  sandbox_egress: "proxy" | null;
  created_at: number;
  status: string | null;
  activity: string | null;
  sandbox: number | null;
  pending_approvals: number | null;
  usage_input: number | null;
  usage_output: number | null;
  usage_cost: number | null;
  updated_at: number | null;
  archived_at: number | null;
  seen_at: number | null;
  asked_at: number | null;
  schedules: string | null;
  said_through: number | null;
  /** 0 after the owner marked it as unread. */
  seen_through: number | null;
  owed: number | null;
  needs_answer: number | null;
  replies: string | null;
  asks: string | null;
  topics: string | null;
  plan: string | null;
  retry: string | null;
  pinned: number | null;
  pin_order: number | null;
  later: string | null;
  needs_at: number | null;
  said_at: number | null;
  portals: string | null;
  sharing: string | null;
  project: string | null;
  project_name: string | null;
};

type FileSqlRow = {
  id: string;
  owner: string;
  requester: string;
  agent_id: string;
  target_agent_id: string | null;
  name: string;
  content_type: string;
  size: number;
  r2_key: string;
  note: string | null;
  part_of: string | null;
  created_at: number;
};

type EgressSqlRow = {
  id: number;
  owner: string;
  agent_id: string;
  ts: number;
  method: string;
  scheme: string;
  host: string;
  path: string;
  status: number;
  allowed: number;
  credential: string | null;
  duration_ms: number;
  bytes: number | null;
};

type RunnerSqlRow = {
  id: string;
  owner: string;
  name: string;
  default_cwd: string | null;
  hostname: string | null;
  platform: string | null;
  capabilities: string | null;
  online: number;
  problem: string | null;
  last_seen_at: number | null;
  created_at: number;
  revoked_at: number | null;
};

function parseRunState(value: string | null): AgentRunState {
  switch (value) {
    case "running":
    case "waiting_approval":
    case "idle":
    case "failed":
    case "stopped":
      return value;
    default:
      return "idle";
  }
}

const AGENT_COLUMNS =
  "agents.*, (SELECT name FROM projects WHERE projects.id = agents.project) AS project_name";

type RouteRow = Pick<
  AgentSqlRow,
  | "id"
  | "owner"
  | "sandbox_provider"
  | "sandbox_trial"
  | "model"
  | "target"
  | "status"
  | "pending_approvals"
  | "sharing"
  | "archived_at"
  | "needs_answer"
  | "asks"
  | "owed"
  | "said_through"
  | "seen_through"
>;
export type RouteAgent = Pick<
  AgentRecord,
  | "id"
  | "owner"
  | "sandboxProvider"
  | "sandboxTrial"
  | "model"
  | "target"
  | "status"
  | "pendingApprovals"
  | "sharing"
  | "archivedAt"
  | "unread"
  | "needsYou"
>;

function routeAgent(row: RouteRow): RouteAgent {
  const status = parseRunState(row.status);
  const pendingApprovals = row.pending_approvals ?? 0;
  const sharing = parseSharing(row.sharing);
  return {
    id: row.id,
    owner: row.owner,
    ...(row.sandbox_provider !== null && { sandboxProvider: row.sandbox_provider }),
    ...(row.sandbox_trial && { sandboxTrial: row.sandbox_trial }),
    model: row.model,
    status,
    pendingApprovals,
    ...(row.target !== null && { target: row.target }),
    ...(row.archived_at !== null && { archivedAt: row.archived_at }),
    ...(sharing !== undefined && sharing !== "private" && { sharing }),
    ...attentionOf({
      status,
      pendingApprovals,
      needsAnswer: row.needs_answer === 1,
      asks: row.asks !== null,
      owed: row.owed === 1,
      archived: row.archived_at !== null,
      ...(row.said_through !== null && { saidThrough: row.said_through }),
      ...(row.seen_through !== null && { seenThrough: row.seen_through }),
    }),
  };
}

function wakesOf(schedules: string | null, portals: string | null) {
  const record: Pick<AgentRecord, "schedules" | "portals"> = {};
  if (schedules !== null) {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- Written by `setSchedules` alone.
    record.schedules = JSON.parse(schedules);
  }
  if (portals !== null) {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- Written by `setPortals` alone.
    record.portals = JSON.parse(portals);
  }
  return record;
}

function toAgentRecord(row: AgentSqlRow): AgentRecord {
  const record: AgentRecord = {
    ...routeAgent(row),
    ...(row.sandbox_egress === "proxy" && { sandboxEgress: row.sandbox_egress }),
    ...wakesOf(row.schedules, row.portals),
    requester: row.requester ?? row.owner,
    name: row.name,
    task: row.task,
    createdAt: row.created_at,
    sandbox: row.sandbox === 1,
    usageInput: row.usage_input ?? 0,
    usageOutput: row.usage_output ?? 0,
    usageCost: row.usage_cost ?? 0,
    updatedAt: row.updated_at ?? row.created_at,
  };
  if (row.said_through !== null) {
    record.saidThrough = row.said_through;
  }
  if (row.pinned === 1) {
    record.pinned = true;
  }
  if (row.pin_order !== null) {
    record.pinOrder = row.pin_order;
  }
  if (row.later !== null) {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- Written by `writeLater` alone.
    record.later = JSON.parse(row.later);
  }
  if (row.needs_at !== null && row.needs_at > 0) {
    record.needsAt = row.needs_at;
  }
  if (row.said_at !== null) {
    record.saidAt = row.said_at;
  }
  if (row.asked_at !== null) {
    record.askedAt = row.asked_at;
  }
  if (row.seen_at !== null) {
    record.seenAt = row.seen_at;
  }
  if (row.replies !== null) {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- Written by `reportAgentState` alone.
    record.replies = JSON.parse(row.replies);
  }
  if (row.asks !== null) {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- Written by `reportAgentState` alone.
    record.asks = JSON.parse(row.asks);
  }
  if (row.topics !== null) {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- Written by `reportAgentState` alone.
    record.topics = JSON.parse(row.topics);
  }
  if (row.plan !== null) {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- Written by `reportAgentState` alone.
    record.plan = JSON.parse(row.plan);
  }
  if (row.retry !== null) {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- Written by `reportAgentState` alone.
    record.retry = JSON.parse(row.retry);
  }
  if (row.parent_id !== null) {
    record.parentId = row.parent_id;
  }
  if (row.request_id !== null) {
    record.requestId = row.request_id;
  }
  if (row.started_in !== null) {
    record.startedIn = row.started_in;
  }
  if (row.activity !== null) {
    record.activity = row.activity;
  }
  if (row.cwd !== null) {
    record.cwd = row.cwd;
  }
  if (row.repo !== null) {
    record.repo = row.repo;
  }
  if (row.project !== null && row.project_name !== null) {
    record.project = { id: row.project, name: row.project_name };
  }
  if (row.allowed_domains !== null) {
    const parsed: unknown = JSON.parse(row.allowed_domains);
    if (Array.isArray(parsed)) {
      record.allowedDomains = parsed.filter((d): d is string => typeof d === "string");
    }
  }
  return record;
}

function toEgressLogEntry(row: EgressSqlRow): EgressLogEntry {
  const entry: EgressLogEntry = {
    id: row.id,
    owner: row.owner,
    agentId: row.agent_id,
    ts: row.ts,
    method: row.method,
    scheme: row.scheme,
    host: row.host,
    path: row.path,
    status: row.status,
    allowed: row.allowed === 1,
    durationMs: row.duration_ms,
  };
  if (row.bytes !== null) {
    entry.bytes = row.bytes;
  }
  if (row.credential !== null) {
    entry.credential = row.credential;
  }
  return entry;
}

function toRunnerRecord(row: RunnerSqlRow): RunnerRecord {
  const record: RunnerRecord = {
    id: row.id,
    owner: row.owner,
    name: row.name,
    online: row.online === 1 && row.revoked_at === null,
    createdAt: row.created_at,
  };
  if (row.default_cwd !== null) {
    record.defaultCwd = row.default_cwd;
  }
  if (row.hostname !== null) {
    record.hostname = row.hostname;
  }
  if (row.platform !== null) {
    record.platform = row.platform;
  }
  if (row.capabilities !== null) {
    const parsed: unknown = JSON.parse(row.capabilities);
    if (Array.isArray(parsed)) {
      record.capabilities = parsed.filter((c): c is string => typeof c === "string");
    }
  }
  if (row.problem !== null && row.revoked_at === null) {
    record.problem = row.problem;
  }
  if (row.last_seen_at !== null) {
    record.lastSeenAt = row.last_seen_at;
  }
  if (row.revoked_at !== null) {
    record.revokedAt = row.revoked_at;
  }
  return record;
}

function toFileRecord(row: FileSqlRow): FileRecord {
  const record: FileRecord = {
    id: row.id,
    owner: row.owner,
    requester: row.requester,
    agentId: row.agent_id,
    name: row.name,
    contentType: row.content_type,
    size: row.size,
    r2Key: row.r2_key,
    createdAt: row.created_at,
  };
  if (row.target_agent_id !== null) {
    record.targetAgentId = row.target_agent_id;
  }
  if (row.note !== null) {
    record.note = row.note;
  }
  if (row.part_of !== null) {
    record.partOf = row.part_of;
  }
  return record;
}

const appKey = ({ client, account }: Connector): string =>
  `connector:app:${client?.app}${account === undefined ? "" : `:${account.toLowerCase()}`}`;

const senderKey = (connector: string): string => `connector:sender:${connector}`;

/** Where the app stays that an agent made for the Send button, until a sign-in through it works. */
const senderAppKey = (connector: string): string => `connector:sender-app:${connector}`;

const gmailProfile = async (token: string | undefined): Promise<Response | undefined> =>
  token === undefined
    ? undefined
    : fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
        headers: { authorization: `Bearer ${token}` },
      });

const parseOwnApp = (stored: string | undefined): OwnApp | undefined =>
  stored === undefined ? undefined : readOwnApp(JSON.parse(stored));

function ensureColumns(sql: SqlStorage) {
  const tables = new Map<string, Set<string>>();
  return (table: string, column: string, definition: string) => {
    let columns = tables.get(table);
    if (columns === undefined) {
      columns = new Set(
        sql
          .exec<{ name: string }>(`PRAGMA table_info(${table})`)
          .toArray()
          .map((row) => row.name),
      );
      tables.set(table, columns);
    }
    if (!columns.has(column)) {
      sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      columns.add(column);
    }
  };
}

function storedPrompts(raw: string | null): Pick<ApprovalAsk, "prompts"> {
  if (raw === null) {
    return {};
  }
  const stored: unknown = JSON.parse(raw);
  if (!Array.isArray(stored)) {
    return {};
  }
  const prompts = stored
    .filter(isJsonObject)
    .flatMap(({ author, entry }) =>
      typeof author === "string" && typeof entry === "number" ? [{ author, entry }] : [],
    );
  return prompts.length === 0 ? {} : { prompts };
}

function parseDecision(raw: string): ApprovalDecision | undefined {
  const parsed: unknown = JSON.parse(raw);
  if (
    !isJsonObject(parsed) ||
    typeof parsed["allow"] !== "boolean" ||
    typeof parsed["at"] !== "number"
  ) {
    return undefined;
  }
  const decision: ApprovalDecision = { allow: parsed["allow"], at: parsed["at"] };
  if (typeof parsed["reason"] === "string") {
    decision.reason = parsed["reason"];
  }
  if (parsed["wrote"] === true) {
    decision.wrote = true;
  }
  const edit = readMailEdit(parsed["edit"]);
  if (edit !== undefined) {
    decision.edit = edit;
  }
  return decision;
}
