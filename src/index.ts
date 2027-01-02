import { startAgent, startIdleAgent } from "./start-agent";
import { waitForAgent } from "./wait-for-agent";
import {
  E2B_NO_KEY,
  E2B_UNSUPPORTED,
  SAILBOX_NO_KEY,
  SAILBOX_UNSUPPORTED,
  isSandboxProvider,
} from "./sandbox-provider";
import { queryDuringRollout, missingMethod } from "./session-queries";
import { dictate, liveCall } from "./voice";
import { parseVoiceLanguage, roomName } from "./speech";
import { profileName } from "./chrome-profile";
import { PROFILES_DISABLED } from "./profile-archive";
import { exports, waitUntil } from "cloudflare:workers";
import { askSorter } from "./ask-sorter";
import { say, sendElsewhere } from "./say";
import type { Goal, Threads } from "./say";
import { PI_SESSION_NAME } from "./agent";
import { isDaemonToken } from "./machine";
import { repoRefusal } from "./project";
import type { ProjectChange } from "./agent-projects";
import { isSandboxSize, isSizeChoice, NO_SUCH_SIZE, SIZE_CHOICES } from "./sandbox-size";
import type { Project } from "./project";
import type { JsonObject } from "@earendil-works/pi-durable";
import { parseAppBatch } from "./app-events";
import { accessEmail, accessSettings, pagePrincipal, signedInUntil } from "./access";
import {
  DEFAULT_THINKING,
  defaultModelOf,
  modelsOf,
  NO_MODELS_CONFIGURED,
  parseModes,
  readSettings,
  resolveDefaultModel,
} from "./models";
import {
  answerPairingApi,
  answerPublicPairing,
  isAccessConfigured,
  signedInBySessionCookie,
  wantsHtml,
} from "./pairing";
import {
  controlNameForOwner,
  extractBearerToken,
  hashToken,
  searchNameForOwner,
  timingSafeEqualStrings,
} from "./auth";
import { NO_PARENT_AGENT } from "./control";
import type { RouteAgent } from "./control";
import type { AuthPrincipal } from "./auth";
import type { Search } from "./said";
import { isMonth, parsePrice } from "./bills";
import { visibleMembers } from "./members";
import { readMailEdit } from "./mail-edit";
import type { MailEdit } from "./mail-edit";
import { normalizeAllowedDomains } from "./egress-policy";
import { MAX_INSTRUCTIONS } from "./instructions";
import { answerCloudflare } from "./cloudflare-events";
import { directory as serviceDirectory } from "./connector-directory";
import {
  accountLinkIn,
  accountsIn,
  parseAddedConnector,
  isGmail,
  readOwnApp,
  withAccess,
} from "./connector-policy";
import { ConnectorProxyPool } from "./connectors";
import { readAskingCall, viewOf } from "./approvals";
import { QUESTION_CLOSED, readAnswers } from "./asks";
import { addedSince } from "./archive";
import { readAgain } from "./read-again";
import { fileAnswer, noSuchPart, partOf, pictureAnswer } from "./downloads";
import { cachedMedia, entryImageCacheKey, fileCacheKey, MAX_EDGE_CACHE_BYTES } from "./edge-cache";
import { stillKey, stillOf } from "./stills";
import { entryThumb, fileThumb, parseThumbVariant, thumbKeys } from "./thumbs";
import { routeToOwner } from "./webhook-routing";
import { proxiedModel, proxyModel } from "./model-proxy";
import { answerGitHub } from "./github-events";
import { answerJobs } from "./jobs-api";
import { automaticName } from "./agent-name";
import { onOneLine } from "./clip";
import { JOB_NAME } from "./job-spec";
import { readCustomProvider } from "./own-providers";
import { formatError, parseCredential, parseJsonObject, tryParseJsonObject } from "./parse";
import { readFleet } from "./fleet";
import { isMessageSource } from "./protocol";
import type { AgentFiles, SentFile } from "./changes";
import { isPurpose } from "./keep-secret";
import { answerSecrets } from "./secrets-api";
import { parseGiven } from "./fill-ask";
import type { AgentRecord, FileRecord, FileRef, FirstMessage, MessageEnvelope } from "./protocol";
import {
  answerPortal,
  isPort,
  isPortalHost,
  notePage,
  portalEntrance,
  portalSettings,
} from "./portals";
import { parseTestCopy } from "./test-copy";
import {
  formatAgentTarget,
  parseAgentTarget,
  runnerDoName,
  networkRoute,
  normalizeRunnerId,
} from "./runner-protocol";
import { parseDesktopChannel } from "./sandbox";
import {
  buildApprovalBlocks,
  buildApprovalResolvedBlocks,
  parseSlackCommand,
  parseSlackEventPayload,
  parseSlackAnswer,
  parseSlackInteractionPayload,
  slackEscape,
  slackRespondToInteraction,
  verifySlackSignature,
} from "./slack";
import { agentPage } from "./owner-message";
import type { SlackCall } from "./slack-card-store";
import type { SlackAnswer, SlackCommand } from "./slack";
import { CALLBACK_PATH, overdueAnswer, pairingPage, settingsPage } from "./sign-in-page";
import {
  answerShared,
  sharedLink,
  sharedLinks,
  sharedRequest,
  sharedUrl,
  shareChat,
  unshareChat,
} from "./shared-links";
import type { SharedLink, SharedRequest } from "./shared-links";
import type { TimelineEntry } from "./timeline";
import { accessTo, attentionFor, forMember, mayCall, parseSharing } from "./sharing";
import type { AgentAccess } from "./sharing";
import { parseCostSettings } from "./cost-settings";
import { isCostSource } from "./cost-sources";
import { draftEdit, isDraftKey, isRevision, parseDraft } from "./drafts";
import type { DecidedApproval, SpawnAgentInput, SpawnAgentResult } from "./control";
import { parsePushDevice } from "./web-push";
import { compactTask } from "../clients/pi-roam/shared/task-preview.ts";
import { listOrder } from "../clients/pi-roam/shared/list-update.ts";
import { matching, signOf } from "../clients/pi-roam/shared/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import {
  currentTrees,
  familyOf,
  lastActive,
  pinPlace,
} from "../clients/pi-roam/shared/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/shared/agent-tree.ts";
import { isBack, isPinnedForLater, isPutOff, returnAt } from "../clients/pi-roam/shared/later.ts";
import { needsOwner } from "../clients/pi-roam/shared/needs-owner.ts";
import { moveLine, moveOf } from "../clients/pi-roam/shared/whose-move.ts";
import { isLivePage, livePageAnswer } from "./live-page";
import { parseTileRequest, tileAnswer, tileAttribution } from "./tiles";
import { uploadInParts, uploadWhole } from "./uploads";
import { withBoot, webRefusal, webRequest, assetAnswer } from "./web";
import type { WebRequest } from "./web";
import type { ApprovalRecord } from "./approvals";
import { REVISION } from "./revision";
import { readEntryIds, readStepDetail, readTimelineCursor } from "./timeline-view";

export { Agent } from "./agent";
export { Control } from "./control";
export { Directory } from "./directory";
export { Egress } from "./egress";
export { GuestRelay } from "./guest-relay";
export { Job } from "./job";
export { JobEgress } from "./job-egress";
export { Runner } from "./runner";
export { Sessions } from "./sessions-db";
export { Speech } from "./speech";

const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function countOf(text: string | undefined): number | undefined {
  return text !== undefined && /^\d+$/.test(text) && Number.isSafeInteger(Number(text))
    ? Number(text)
    : undefined;
}

async function egressLog(
  control: ReturnType<typeof controlForOwner>,
  owner: string,
  url: URL,
  agent?: string,
) {
  const limit = countOf(url.searchParams.get("limit") ?? "100");
  return limit === undefined
    ? json({ error: "limit must be a whole number" }, 400)
    : json(await control.listEgress(owner, agent, limit));
}

function controlForOwner(owner: string, defaultOwner: string) {
  return exports.Control.getByName(controlNameForOwner(owner, defaultOwner));
}

// An object still on the build from before a deploy doesn't have this method.
function revisionOf(object: { revision(): Promise<string> }): Promise<string> {
  return object.revision().catch((error: unknown) => `unknown: ${formatError(error)}`);
}

function getDirectory() {
  return exports.Directory.getByName("directory");
}

async function keepNew(defaultOwner: string, input: SpawnAgentInput): Promise<SpawnAgentResult> {
  const directory = getDirectory();
  const kept = await controlForOwner(input.owner, defaultOwner).spawnAgent({
    ...input,
    workspaceSharing: await directory.defaultSharing(),
  });
  if (kept.record.sharing !== undefined) {
    await directory.addSharer(input.owner);
  }
  return kept;
}

// The Workers runtime cancels a request's work when the client disconnects, as when a phone locks.
function toTheEnd<T>(work: Promise<T>): Promise<T> {
  waitUntil(work.catch(() => {}));
  return work;
}

function threadsOf(
  owner: string,
  defaultOwner: string,
  startedIn: SpawnAgentInput["startedIn"],
): Threads {
  const control = controlForOwner(owner, defaultOwner);
  return {
    mine: async () => control.listAgents(owner, false),
    projects: async () => control.projects(),
    ask: (context, picked) =>
      askSorter(context, picked, {
        providers: async (only) => control.ownProviders(owner, only),
        credential: async (provider) => control.credential(owner, provider),
        offered: () => modelsOf(control, owner),
      }),
    lastAnswer: async (id) => exports.Agent.getByName(id).lastAnswer(),
    start: async ({ requestId, task, name, project, files, said }) => {
      const into = project === undefined ? undefined : await control.project(project);
      const opened = into?.repo === undefined ? undefined : await control.openProject(into.repo);
      if (opened !== undefined && "error" in opened) {
        throw new Error(opened.error);
      }
      const { record, usesSandboxSettings } = await keepNew(defaultOwner, {
        owner,
        requester: owner,
        requestId,
        ...(startedIn !== undefined && { startedIn }),
        name: name ?? automaticName(task),
        task,
        model: said.model,
        ...(into !== undefined && { project: into.id }),
        ...(opened !== undefined && { repo: opened.project.repo }),
      });
      await control.bindFiles(
        owner,
        files.map(({ id }) => id),
        record.id,
      );
      await startAgent(record, undefined, {
        ...said.modes,
        ...(opened !== undefined && { project: opened.project }),
        ...(files.length > 0 && { files }),
        usesSandboxSettings,
      });
      return { id: record.id, name: record.name };
    },
    send: async (agentId, { id, text, files }) => {
      await control.bindFiles(
        owner,
        files.map((file) => file.id),
        agentId,
      );
      await exports.Agent.getByName(agentId).deliver({
        id,
        owner,
        requester: owner,
        author: owner,
        source: "user",
        text,
        steer: true,
        ...(files.length > 0 && { files }),
      });
    },
    putAway: async (id) => {
      await exports.Agent.getByName(id).stop(owner);
      await control.archive(owner, id);
    },
    kept: async (key) => control.saying(key),
    keep: async (saying) => control.keepSaying(saying),
    change: async (saying) => control.changeSaying(saying),
  };
}

function parseGoal(value: unknown): Goal | undefined {
  return typeof value !== "string" || value === ""
    ? undefined
    : value === "new" || value === "none"
      ? { kind: value }
      : { kind: "thread", id: value };
}

type ReachedAgent = {
  record: RouteAgent;
  access: AgentAccess;
  control: ReturnType<typeof controlForOwner>;
};

function forRoute(
  owner: string,
  id: string,
  defaultOwner: string,
  image = false,
): Promise<RouteAgent | undefined> {
  return readAgain(() => askForRoute(controlForOwner(owner, defaultOwner), owner, id, image));
}

async function askForRoute(
  control: ReachedAgent["control"],
  owner: string,
  id: string,
  image: boolean,
): Promise<RouteAgent | undefined> {
  try {
    return await control.agentForRoute(owner, id, image);
  } catch (error) {
    if (!missingMethod(error, "agentForRoute")) {
      throw error;
    }
    return control.agent(owner, id);
  }
}

async function reachAgent(
  person: string,
  id: string,
  defaultOwner: string,
  image = false,
): Promise<ReachedAgent | undefined> {
  const record = await forRoute(person, id, defaultOwner, image);
  if (record !== undefined) {
    return { record, access: "owner", control: controlForOwner(person, defaultOwner) };
  }
  const sharers = await readAgain(async () => getDirectory().sharers(person));
  const shared = await Promise.all(
    sharers.map(async (sharer) => {
      const theirs = await forRoute(sharer, id, defaultOwner, image);
      const access = theirs === undefined ? undefined : accessTo(theirs, person);
      return theirs === undefined || access === undefined
        ? undefined
        : { record: theirs, access, control: controlForOwner(sharer, defaultOwner) };
    }),
  );
  return shared.find((reached) => reached !== undefined);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const shared = sharedRequest(url, env.PORTAL_DOMAIN);
    if (shared !== undefined) {
      return answerSharedChat(request, shared, env, ctx);
    }
    if (isPortalHost(url.hostname, env.PORTAL_DOMAIN)) {
      return answerPortal(
        request,
        await portalSettings(env),
        ({ agent }, asked) => exports.Agent.getByName(agent).fetch(asked),
        (portalOwner) => isActiveOwner(portalOwner, env),
        async (sessionId) => {
          if (isAccessConfigured(env)) {
            return false;
          }
          try {
            return await getDirectory().isWebSessionActive(sessionId);
          } catch (error: unknown) {
            if (missingMethod(error, "isWebSessionActive")) {
              return true;
            }
            return false;
          }
        },
      );
    }
    if (url.pathname === CALLBACK_PATH) {
      if (request.method !== "GET") {
        return new Response("Not found", { status: 404 });
      }
      const state = url.searchParams.get("state");
      const owner =
        state !== null && state !== "" ? await getDirectory().consumeOAuthState(state) : undefined;
      if (owner === undefined) {
        return overdueAnswer(request, settingsPage(env.DOMAIN));
      }
      return controlForOwner(owner, env.OWNER).fetch(
        new Request(request.url, { method: "GET", redirect: "manual" }),
      );
    }
    if (url.pathname === "/slack/events" && request.method === "POST") {
      return handleSlackEvents(request, env, ctx);
    }
    const webhook = /^\/(github|cloudflare)\/events\/([^/]+)$/.exec(url.pathname);
    if (webhook?.[2] !== undefined && request.method === "POST") {
      return routeToOwner(
        webhook[2],
        env.OWNER,
        (owner) => getDirectory().user(owner),
        (owner) => {
          const control = controlForOwner(owner, env.OWNER);
          return webhook[1] === "github"
            ? answerGitHub(request, control, ctx)
            : answerCloudflare(request, control);
        },
      );
    }
    const proxied = proxiedModel(url);
    if (proxied !== undefined) {
      return routeToOwner(
        proxied.owner,
        env.OWNER,
        (owner) => getDirectory().user(owner),
        (owner) =>
          proxyModel(request, proxied.path, async (token) =>
            controlForOwner(owner, env.OWNER).useLentLogin(owner, token),
          ),
      );
    }
    if (url.pathname === "/slack/interactions" && request.method === "POST") {
      return handleSlackInteractions(request, env, ctx);
    }
    const runnerConnectMatch = /^\/runners\/([^/]+)\/connect$/.exec(url.pathname);
    if (runnerConnectMatch?.[1] !== undefined && request.method === "GET") {
      let runnerId: string;
      try {
        runnerId = normalizeRunnerId(decodeURIComponent(runnerConnectMatch[1]));
      } catch {
        return json({ error: "invalid runner id" }, 400);
      }
      return handleRunnerConnect(request, env, runnerId);
    }
    const pairing = await answerPublicPairing(request, url, env, getDirectory);
    if (pairing !== undefined) {
      return pairing;
    }
    const web = webRequest(url, env.PORTAL_DOMAIN !== "");
    if (web !== undefined) {
      return serveWeb(request, env, web);
    }
    const principal = await authenticate(request, env);
    if (principal === undefined) {
      return Response.json(
        { error: "unauthorised" },
        {
          status: 401,
          headers: { "cache-control": "no-store", "www-authenticate": "Bearer" },
        },
      );
    }
    return answerApi(request, url, principal, env, undefined);
  },
} satisfies ExportedHandler<Env>;

async function isActiveOwner(owner: string, env: Env): Promise<boolean> {
  const user = await getDirectory().user(owner);
  return owner === env.OWNER
    ? user?.disabledAt === undefined
    : user !== undefined && user.disabledAt === undefined;
}

async function answerSharedChat(
  request: Request,
  shared: SharedRequest,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const { origin } = new URL(request.url);
  return answerShared(request, shared, {
    env,
    ctx,
    isActive: (owner) => isActiveOwner(owner, env),
    picture: (agent, entry, index) => exports.Agent.getByName(agent).entryImage(entry, index),
    icon: () => env.ASSETS.fetch(new URL("/icon.png", origin)),
    page: async (chat, base) => {
      const [{ sharedPage }, { sharedMarkdown }] = await Promise.all([
        import("./shared-page"),
        import("./shared-markdown"),
      ]);
      return sharedPage(chat, { origin, base, markdown: sharedMarkdown });
    },
    gone: async () => (await import("./shared-page")).notSharedPage(),
  });
}

async function serveWeb(request: Request, env: Env, web: WebRequest): Promise<Response> {
  const principal =
    (await authenticate(request, env)) ??
    (await signedIn(request, env)) ??
    (await readAgain(() => signedInBySessionCookie(request, env, getDirectory())));
  if (principal === undefined) {
    if (web.kind === "page" && !isAccessConfigured(env) && wantsHtml(request)) {
      return pairingPage("sign-in", 401, undefined, env.OWNER);
    }
    return json({ error: "unauthorised" }, 401);
  }
  if (web.kind === "api") {
    const expected = request.headers.get("x-page-owner");
    if (expected !== null && expected !== encodeURIComponent(principal.owner)) {
      return json({ error: "The page is for a different sign-in." }, 401);
    }
    const refusal = webRefusal(request, web.url);
    return refusal === undefined
      ? answerApi(request, web.url, principal, env, "page")
      : json({ error: refusal }, 403);
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "not found" }, 404);
  }
  if (web.kind === "portal") {
    const { owner } = principal;
    const agent = await controlForOwner(owner, env.OWNER).agent(owner, web.place.agent);
    const sessionId = principal.authMode === "session" ? principal.sessionId : undefined;
    const opened = await portalEntrance(agent, web.place.port, web.path, env, owner, sessionId);
    return opened === undefined
      ? notePage(
          404,
          env.PORTAL_DOMAIN
            ? "There’s no portal open here for this account."
            : "Portals aren’t set up here.",
          { label: "All threads", href: "/" },
        )
      : new Response(null, {
          status: 303,
          headers: { location: opened.url, "cache-control": "no-store" },
        });
  }
  const pathname = new URL(request.url).pathname;
  const isOpened =
    web.kind === "page" &&
    request.method === "GET" &&
    request.headers.get("sec-fetch-mode") === "navigate";
  const focusBoot = pathname === "/focus" ? "focus" : pathname === "/" ? "threads" : undefined;
  const boot = isOpened ? bootFor(web.chatId, principal, env, focusBoot) : undefined;
  const answer = assetAnswer(
    await env.ASSETS.fetch(request),
    web.kind,
    pathname,
    env.PORTAL_DOMAIN,
  );
  return boot === undefined ? answer : withBoot(answer, boot);
}

// agent-default (not a user rule): 2026-12-27 — a page never waits longer than this for the initial state it brings.
const LIST_MS = 1000;
// agent-default (not a user rule): 2027-01-01 — how long HTML boot waits for the top Focus card's brief so a slow DO never stalls TTFB.
const FOCUS_BRIEF_MS = 400;
const THREADS_BRIEF_MS = 150;

async function deliverDecision(
  control: ReturnType<typeof controlForOwner>,
  { agentId, taskId, key, decision: { allow, reason } }: DecidedApproval,
) {
  const result = await exports.Agent.getByName(agentId).decide(taskId, key, allow, reason);
  if (result === "closed" || result === "not_found") {
    if (await control.closeUndelivered(agentId, taskId, key)) {
      return "duplicate";
    }
    return { conflict: "This request ended before your decision arrived." };
  }
  if (result !== "delivered" && result !== "duplicate") {
    throw new Error("The agent couldn’t apply this decision.");
  }
  return result;
}

function formatApprovals(rows: ReadonlyArray<ApprovalRecord>) {
  return rows.map(({ argumentsJson, draftJson, ...rest }) => ({
    ...rest,
    arguments: parseJsonObject(argumentsJson),
    ...(draftJson !== undefined && { draft: parseJsonObject(draftJson) }),
    view: viewOf({ tool: rest.tool, argumentsJson, ...(draftJson !== undefined && { draftJson }) }),
  }));
}

async function matchingOwn(
  control: ReturnType<typeof controlForOwner>,
  owner: string,
  query: string,
) {
  try {
    return await control.matchingAgents(owner, query);
  } catch (error) {
    if (!missingMethod(error, "matchingAgents")) {
      throw error;
    }
    return matching(await control.listAgents(owner, true), query).map(({ id }) => id);
  }
}

async function searchThreads(
  control: ReturnType<typeof controlForOwner>,
  owner: string,
  query: string,
  mayCorrect: boolean,
): Promise<Search> {
  const index = exports.Directory.getByName(searchNameForOwner(owner));
  try {
    const known = await index.searchKnownThreads(query, mayCorrect);
    if (known !== undefined) {
      return known;
    }
    return await index.searchThreads(query, await control.threadIds(owner), mayCorrect);
  } catch (error) {
    if (missingMethod(error, "searchKnownThreads")) {
      try {
        return await index.searchThreads(query, await control.threadIds(owner), mayCorrect);
      } catch (fallbackError) {
        if (
          !missingMethod(fallbackError, "searchThreads") &&
          !missingMethod(fallbackError, "threadIds")
        ) {
          throw fallbackError;
        }
        return { found: await index.searchSaid(query) };
      }
    }
    if (!missingMethod(error, "searchThreads") && !missingMethod(error, "threadIds")) {
      throw error;
    }
    return { found: await index.searchSaid(query) };
  }
}

async function sharedWith(
  owner: string,
  sharers: ReadonlyArray<string>,
  defaultOwner: string,
  since?: ReadonlyArray<string>,
): Promise<{
  agents: Array<AgentRecord>;
  cursors: Array<string>;
  removed: Array<string>;
  replace: boolean;
}> {
  const keep = since?.length === sharers.length;
  const batches = await Promise.all(
    sharers.map(async (sharer, index) => {
      const control = controlForOwner(sharer, defaultOwner);
      try {
        return await control.sharedChanges(sharer, keep ? since[index] : undefined);
      } catch (error) {
        if (!missingMethod(error, "sharedChanges")) {
          throw error;
        }
        return {
          agents: await control.sharedAgents(sharer),
          delta: false,
          cursor: "",
          removed: [],
        };
      }
    }),
  );
  const replace = !keep || batches.some((batch) => !batch.delta);
  if (replace && batches.some((batch) => batch.delta)) {
    return sharedWith(owner, sharers, defaultOwner);
  }
  return {
    agents: batches
      .flatMap((batch) =>
        batch.agents.flatMap((record) => {
          const access = accessTo(record, owner);
          return access === undefined || access === "owner" ? [] : [forMember(record, access)];
        }),
      )
      .sort(listOrder),
    cursors: batches.map((batch) => batch.cursor),
    removed: batches.flatMap((batch) => batch.removed),
    replace,
  };
}

const byAsked = (a: AgentNode, b: AgentNode) =>
  (b.agent.askedAt ?? b.agent.createdAt) - (a.agent.askedAt ?? a.agent.createdAt);
const byNews = (a: AgentNode, b: AgentNode) =>
  Math.max(lastActive(b), returnAt(b.agent, familyOf(b)) ?? 0) -
  Math.max(lastActive(a), returnAt(a.agent, familyOf(a)) ?? 0);
const byPin = (a: AgentNode, b: AgentNode) => pinPlace(a) - pinPlace(b) || 0;

function topFocusAgent(agents: ReadonlyArray<AgentRecord>, now: number): AgentRow | undefined {
  const pinnedNeeds: Array<AgentNode> = [];
  const otherNeeds: Array<AgentNode> = [];
  const pinnedReady: Array<AgentNode> = [];
  const otherReady: Array<AgentNode> = [];
  for (const node of currentTrees(agents)) {
    if (node.agent.access !== undefined) {
      continue;
    }
    const family = familyOf(node);
    if (isPutOff(node.agent, family, now)) {
      continue;
    }
    const isPinned = family.some(({ pinned }) => pinned === true);
    if (isPinned && isPinnedForLater(node.agent, family)) {
      continue;
    }
    if (needsOwner(node, now)) {
      (isPinned ? pinnedNeeds : otherNeeds).push(node);
    } else if (signOf(node) === "unread" || isBack(node.agent, family, now)) {
      (isPinned ? pinnedReady : otherReady).push(node);
    }
  }
  const firstNeed =
    pinnedNeeds.toSorted((a, b) => byPin(a, b) || byAsked(a, b))[0] ??
    otherNeeds.toSorted(byAsked)[0];
  if (firstNeed !== undefined) {
    return familyOf(firstNeed).find((agent) => agent.needsYou !== undefined);
  }
  const firstReady =
    pinnedReady.toSorted((a, b) => byPin(a, b) || byNews(a, b))[0] ??
    otherReady.toSorted(byNews)[0];
  if (firstReady !== undefined) {
    const family = familyOf(firstReady);
    return family.find((agent) => agent.unread === true) ?? firstReady.agent;
  }
  return undefined;
}

async function bootFor(
  chatId: string | undefined,
  principal: AuthPrincipal,
  env: Env,
  focusBoot?: "focus" | "threads",
): Promise<string | undefined> {
  const { owner, role } = principal;
  const load = async (): Promise<string> => {
    const bootPromise = controlForOwner(owner, env.OWNER).pageBoot(owner, true);
    const infoPromise = getDirectory().pageInfo(owner);
    const ownSnapshotPromise =
      chatId === undefined
        ? Promise.resolve(undefined)
        : bootPromise.then((boot) =>
            boot.agents.some((agent) => agent.id === chatId)
              ? exports.Agent.getByName(chatId)
                  .timelineSnapshot()
                  .catch(() => undefined)
              : undefined,
          );
    const briefPromise =
      chatId !== undefined || focusBoot === undefined
        ? Promise.resolve(undefined)
        : bootPromise.then((boot) => {
            const top = topFocusAgent(boot.agents, Date.now());
            if (top === undefined) {
              return undefined;
            }
            const limit = focusBoot === "focus" ? FOCUS_BRIEF_MS : THREADS_BRIEF_MS;
            return Promise.race([
              exports.Agent.getByName(top.id)
                .sinceAsked()
                .then((since) => ({ id: top.id, updatedAt: top.updatedAt, since }))
                .catch(() => undefined),
              scheduler.wait(limit).then(() => undefined),
            ]);
          });
    const [boot, info] = await Promise.all([bootPromise, infoPromise]);
    const [shared, ownSnapshot, sinceAsked] = await Promise.all([
      sharedWith(owner, info.sharers, env.OWNER),
      ownSnapshotPromise,
      briefPromise,
    ]);
    const agents = [...boot.agents, ...shared.agents.map(compactTask)];
    const snapshot =
      ownSnapshot ??
      (chatId !== undefined && shared.agents.some((agent) => agent.id === chatId)
        ? await exports.Agent.getByName(chatId)
            .timelineSnapshot()
            .catch(() => undefined)
        : undefined);
    return JSON.stringify({
      agents,
      ...(boot.cursor !== undefined && { cursor: [boot.cursor, ...shared.cursors].join(",") }),
      approvals: formatApprovals(boot.approvals),
      drafts: boot.drafts,
      models: boot.models,
      workspace: {
        me: { owner, role, recordsUse: info.recordsUse },
        sharing: info.sharing,
        members: visibleMembers(info.members, role, env.OWNER),
      },
      ...(chatId !== undefined && snapshot !== undefined && { chat: { id: chatId, snapshot } }),
      ...(sinceAsked !== undefined && { sinceAsked }),
    });
  };
  return Promise.race([load(), scheduler.wait(LIST_MS).then(() => undefined)]).catch(
    () => undefined,
  );
}

const publicOrigin = (url: URL, env: Env): string =>
  env.WORKER_ORIGIN === "" ? url.origin : env.WORKER_ORIGIN;

async function signedIn(request: Request, env: Env): Promise<AuthPrincipal | undefined> {
  const settings = accessSettings({
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    audience: env.ACCESS_AUD,
    emails: env.ACCESS_EMAILS,
  });
  const email = settings === undefined ? undefined : await accessEmail(request, settings);
  const principal =
    settings === undefined || email === undefined
      ? undefined
      : pagePrincipal(
          email,
          await readAgain(async () => getDirectory().userByEmail(email)),
          settings,
          env.OWNER,
        );
  return principal === undefined ? undefined : { ...principal, authMode: "access" };
}

async function answerApi(
  request: Request,
  url: URL,
  principal: AuthPrincipal,
  env: Env,
  askedIn: SpawnAgentInput["startedIn"],
): Promise<Response> {
  if (url.pathname.includes("//")) {
    return json({ error: "not found" }, 404);
  }
  const parts = url.pathname.split("/").filter(Boolean);
  const owner = principal.owner;
  const isAdmin = principal.role === "admin";
  const control = controlForOwner(owner, env.OWNER);
  const directory = getDirectory();
  try {
    if (parts[0] === "mcp" && parts.length === 1) {
      if (askedIn !== undefined) {
        return json({ error: "not available here" }, 403);
      }
      const { handleMcpHttp } = await import("./mcp/worker");
      return await handleMcpHttp(request, url, principal, env, (innerRequest, innerUrl) =>
        answerApi(innerRequest, innerUrl, principal, env, undefined),
      );
    }
    if (parts[0] === "tiles" && request.method === "GET") {
      const tile = parseTileRequest(parts);
      if (tile === undefined) {
        return json({ error: "invalid tile coordinates" }, 400);
      }
      return await tileAnswer(
        tile,
        {
          lightUrl: env.MAP_TILE_LIGHT_URL,
          darkUrl: env.MAP_TILE_DARK_URL,
        },
        { waitUntil },
        request.headers.get("referer") ?? undefined,
      );
    }
    if (url.pathname === "/voice/call" && request.method === "POST") {
      const offer = await readJsonObject(request);
      return await liveCall(offer["sdp"], () => control.renewedSecret(owner, "openai-codex"));
    }
    if (url.pathname === "/voice/voices" && request.method === "GET") {
      return await exports.Speech.getByName("default").fetch(
        new Request("https://speech.internal/voices", { method: "GET" }),
      );
    }
    if (url.pathname === "/voice/sample" && request.method === "POST") {
      return await exports.Speech.getByName("default").fetch(
        new Request("https://speech.internal/sample", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: await request.text(),
        }),
      );
    }
    if (url.pathname === "/voice/transcribe" && request.method === "POST") {
      const ai = env.AI;
      if (ai === undefined) {
        return json({ error: "Dictation needs Workers AI, unavailable on this copy." }, 503);
      }
      const names = control.dictationNames().catch((error: unknown) => {
        // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
        console.log(
          JSON.stringify({ event: "dictation_without_names", error: formatError(error) }),
        );
      });
      return await dictate(request, async (audio) => {
        const prompt = await names;
        const result = await ai.run("@cf/openai/whisper-large-v3-turbo", {
          audio,
          vad_filter: true,
          ...(prompt !== undefined && { initial_prompt: prompt }),
        });
        return result.text;
      });
    }
    if (parts[0] === "revision" && request.method === "GET" && parts.length === 1) {
      // A new object can still start on the code from before a deploy, up to a minute after the others have the new code,
      // and is reset when the new code reaches it. Objects made for this answer show whether new ones start on it yet.
      // They are named as agents are: ones from newUniqueId reported the new code while agents still got the old.
      // agent-default (not a user rule): 2026-12-29 — four of them.
      const fresh = Array.from({ length: 4 }, () =>
        revisionOf(exports.Speech.getByName(`revision-${crypto.randomUUID()}`)),
      );
      const [owners, people, sessions, speech, ...made] = await Promise.all([
        revisionOf(control),
        revisionOf(directory),
        revisionOf(exports.Sessions.getByName(owner)),
        revisionOf(exports.Speech.getByName("default")),
        ...fresh,
      ]);
      const late = made.find((revision) => revision !== REVISION);
      return json({
        worker: REVISION,
        control: owners,
        directory: people,
        sessions,
        speech,
        new: late ?? REVISION,
      });
    }
    if (parts[0] === "whoami" && request.method === "GET" && parts.length === 1) {
      const user = await directory.user(owner);
      const mapTileAttribution = tileAttribution({
        lightUrl: env.MAP_TILE_LIGHT_URL,
        darkUrl: env.MAP_TILE_DARK_URL,
        attribution: env.MAP_TILE_ATTRIBUTION,
      });
      return json({
        owner,
        role: principal.role,
        displayName: user?.displayName ?? owner,
        email: user?.email ?? null,
        slackUserId: user?.slackUserId ?? null,
        ...(principal.authMode !== undefined && { authMode: principal.authMode }),
        ...(mapTileAttribution !== "" && { mapTileAttribution }),
      });
    }
    const pairingApi = await answerPairingApi(
      request,
      url,
      parts,
      principal,
      env,
      directory,
      () => readJsonObject(request, "optional"),
      async (targetOwner, sessionId) => {
        try {
          await controlForOwner(targetOwner, env.OWNER).removePushDevicesForSession(sessionId);
        } catch (error: unknown) {
          if (!missingMethod(error, "removePushDevicesForSession")) {
            throw error;
          }
        }
      },
    );
    if (pairingApi !== undefined) {
      return pairingApi;
    }
    if (
      request.method === "GET" &&
      parts[0] === "projects" &&
      parts.length === 3 &&
      parts[1] !== undefined &&
      parts[2] === "agents"
    ) {
      const affected = await control.affectedAgents(parts[1]);
      return affected === undefined ? json({ error: "no such project" }, 404) : json(affected);
    }
    if (parts[0] === "projects" && parts.length <= 2) {
      const id = parts[1];
      if (request.method === "GET" && id === undefined) {
        return json({ projects: await control.projects() });
      }
      if (request.method === "DELETE" && id !== undefined) {
        return (await control.removeProject(id))
          ? json({ removed: id })
          : json({ error: "no such project" }, 404);
      }
      const isNew = request.method === "POST" && id === undefined;
      const isChange = request.method === "PUT" && id !== undefined;
      const body = isNew || isChange ? await readJsonObject(request) : undefined;
      if (body === undefined) {
        return json({ error: "POST /projects or PUT /projects/:id with a JSON object" }, 400);
      }
      const change: ProjectChange = {};
      if (body["name"] !== undefined) {
        if (typeof body["name"] !== "string") {
          return json({ error: "a project name must be text" }, 400);
        }
        change.name = body["name"];
      }
      if (body["sharing"] !== undefined) {
        const sharing = parseSharing(body["sharing"]);
        if (sharing === undefined && body["sharing"] !== null) {
          return json(
            { error: "sharing is private, view or prompt, or null to follow the workspace" },
            400,
          );
        }
        change.sharing = sharing ?? null;
      }
      if (body["sandboxSize"] !== undefined) {
        const size = body["sandboxSize"];
        if (size !== null && !isSizeChoice(size)) {
          return json(
            { error: `sandboxSize is ${SIZE_CHOICES.join(", ")}, or null for auto` },
            400,
          );
        }
        change.sandboxSize = size;
      }
      if (typeof body["repo"] === "string" && body["repo"].trim() !== "") {
        const opened = await control.openProject(body["repo"]);
        if ("error" in opened) {
          return json({ error: opened.error }, 400);
        }
        change.repo = opened.project.repo;
      } else if (body["repo"] !== undefined) {
        if (body["repo"] !== null && typeof body["repo"] !== "string") {
          return json({ error: "a repository is owner/name, or null for none" }, 400);
        }
        change.repo = null;
      }
      const share = async () => {
        if (
          change.sharing !== undefined &&
          change.sharing !== null &&
          change.sharing !== "private"
        ) {
          await directory.addSharer(owner);
        }
      };
      if (id === undefined) {
        const { name, repo, sharing, sandboxSize } = change;
        const added = await control.addProject({
          name: name ?? "",
          ...(typeof repo === "string" && { repo }),
          ...(typeof sharing === "string" && { sharing }),
          ...(sandboxSize && { sandboxSize }),
        });
        if ("error" in added) {
          return json(added, 400);
        }
        await share();
        return json(added, 201);
      }
      const changed = await control.changeProject(id, change);
      if (changed === undefined) {
        return json({ error: "no such project" }, 404);
      }
      if ("error" in changed) {
        return json(changed, 400);
      }
      await share();
      return json({ ...changed.project, changedAgents: changed.agents });
    }
    if (parts[0] === "workspace" && parts.length === 1) {
      if (request.method === "PUT") {
        if (!isAdmin) {
          return json({ error: "admin role required" }, 403);
        }
        const sharing = parseSharing((await readJsonObject(request))["sharing"]);
        if (sharing === undefined) {
          return json({ error: "sharing is required: private, view or prompt" }, 400);
        }
        await directory.setDefaultSharing(sharing);
      }
      if (request.method === "GET" || request.method === "PUT") {
        const { members, sharing, recordsUse } = await directory.pageInfo(owner);
        return json({
          me: { owner, role: principal.role, recordsUse },
          sharing,
          members: visibleMembers(members, principal.role, env.OWNER),
        });
      }
    }
    if (parts[0] === "app-events" && parts.length === 1) {
      if (request.method === "PUT") {
        const isOn = (await readJsonObject(request))["on"];
        if (typeof isOn !== "boolean") {
          return json({ error: "on is required: true or false" }, 400);
        }
        await directory.setRecordsUse(owner, isOn);
        return json({ on: isOn });
      }
      if (request.method === "POST") {
        if (!(await directory.recordsUse(owner))) {
          return json({ error: "recording is off" }, 410);
        }
        const batch = parseAppBatch(await request.text());
        if (batch === undefined) {
          return json({ error: "expected visit, device, build and events" }, 400);
        }
        try {
          await exports.Sessions.getByName(owner).keepAppBatch(batch);
        } catch (error) {
          if (missingMethod(error, "keepAppBatch")) {
            return json({ error: "not ready yet: send it again later" }, 503);
          }
          throw error;
        }
        return new Response(null, { status: 204 });
      }
    }
    if (parts[0] === "users") {
      if (!isAdmin) {
        return json({ error: "admin role required" }, 403);
      }
      if (request.method === "GET" && parts.length === 1) {
        return json(await directory.listUsers());
      }
      if (request.method === "POST" && parts.length === 1) {
        const {
          owner: user,
          role,
          keepDisabled,
          displayName,
          email,
          slackUserId,
        } = await readJsonObject(request);
        if (typeof user !== "string") {
          return json({ error: "owner is required" }, 400);
        }
        if (role !== undefined && role !== "member" && role !== "admin") {
          return json({ error: "role must be member or admin" }, 400);
        }
        if (keepDisabled !== undefined && typeof keepDisabled !== "boolean") {
          return json({ error: "keepDisabled must be true or false" }, 400);
        }
        if (
          (displayName !== undefined && typeof displayName !== "string") ||
          (email !== undefined && typeof email !== "string") ||
          (slackUserId !== undefined && typeof slackUserId !== "string")
        ) {
          return json({ error: "displayName, email and slackUserId must be text" }, 400);
        }
        try {
          const saved = await directory.upsertUser({
            owner: user,
            role,
            displayName,
            email,
            slackUserId,
            ...(keepDisabled && { keepDisabled }),
          });
          return json(saved, 201);
        } catch (error) {
          return json({ error: formatError(error) }, 400);
        }
      }
      const targetOwner = parts[1];
      if (request.method === "DELETE" && parts.length === 2 && targetOwner !== undefined) {
        if (targetOwner === env.OWNER) {
          return json({ error: "Cannot disable the primary deployment owner" }, 400);
        }
        const disabled = await directory.disableUser(targetOwner);
        return disabled === undefined ? json({ error: "no such user" }, 404) : json(disabled);
      }
    }
    if (parts[0] === "tokens") {
      if (request.method === "GET" && parts.length === 1) {
        const requestedOwner = url.searchParams.get("owner") ?? undefined;
        if (requestedOwner !== undefined && requestedOwner !== owner && !isAdmin) {
          return json({ error: "admin role required to list another user's tokens" }, 403);
        }
        return json(await directory.listTokens(isAdmin ? requestedOwner : owner));
      }
      if (request.method === "POST" && parts.length === 1) {
        const { owner: forOwner = owner, label = "cli" } = await readJsonObject(
          request,
          "optional",
        );
        if (typeof forOwner !== "string" || forOwner.trim() === "" || typeof label !== "string") {
          return json({ error: "Supply an owner id and a text label, or omit them." }, 400);
        }
        const targetOwner = forOwner.trim().toLowerCase();
        if (targetOwner !== owner && !isAdmin) {
          return json({ error: "admin role required to create tokens for another user" }, 403);
        }
        const created = await directory.createToken(targetOwner, label);
        return created === undefined
          ? json({ error: "no such active user" }, 404)
          : json(created, 201);
      }
      const tokenId = parts[1];
      if (request.method === "DELETE" && parts.length === 2 && tokenId !== undefined) {
        const revoked = await directory.revokeToken(tokenId, owner, isAdmin);
        return revoked === undefined ? json({ error: "no such token" }, 404) : json(revoked);
      }
    }
    if (parts[0] === "instructions" && parts.length === 1) {
      if (request.method === "GET") {
        return json(await control.instructions(owner));
      }
      if (request.method === "PUT") {
        const text = (await readJsonObject(request))["text"];
        if (typeof text !== "string") {
          return json({ error: "text is required" }, 400);
        }
        if (text.length > MAX_INSTRUCTIONS) {
          return json({ error: `at most ${MAX_INSTRUCTIONS} characters` }, 413);
        }
        await control.putInstructions(owner, "personal", text);
        return json({ ok: true });
      }
    }
    if (parts[0] === "how-you-decide" && parts.length === 1) {
      if (request.method === "GET") {
        return json(await control.howOwnerDecides(owner));
      }
      if (request.method === "PUT") {
        const { text, weekly } = await readJsonObject(request);
        if (
          (text === undefined && weekly === undefined) ||
          (text !== undefined && typeof text !== "string") ||
          (weekly !== undefined && typeof weekly !== "boolean")
        ) {
          return json({ error: "text or weekly is required: the text, or whether it is on" }, 400);
        }
        if (text !== undefined && text.length > MAX_INSTRUCTIONS) {
          return json({ error: `at most ${MAX_INSTRUCTIONS} characters` }, 413);
        }
        return json(
          await control.setHowOwnerDecides(owner, {
            ...(text !== undefined && { text }),
            ...(weekly !== undefined && { weekly }),
          }),
        );
      }
    }
    if (parts[0] === "credentials") {
      if (request.method === "GET" && parts.length === 1) {
        return json(await control.credentialInfo(owner));
      }
      const provider = parts[1];
      if (request.method === "PUT" && parts.length === 2 && provider !== undefined) {
        const credential = parseCredential(await readJsonObject(request));
        if (credential === undefined) {
          return json({ error: "invalid credential" }, 400);
        }
        const saved = await control.putCredential(owner, provider, credential);
        return json({ ok: true, credential: saved });
      }
      if (request.method === "DELETE" && parts.length === 2 && provider !== undefined) {
        await control.deleteCredential(owner, provider);
        return json({ ok: true });
      }
    }
    if (parts[0] === "providers") {
      const id = parts[1];
      if (request.method === "POST" && parts.length === 1) {
        const body = await readJsonObject(request);
        const provider = readCustomProvider(body);
        if ("error" in provider) {
          return json(provider, 400);
        }
        const { key } = body;
        if (typeof key !== "string" || key.trim() === "") {
          return json({ error: "key is required" }, 400);
        }
        const added = await control.addProvider(owner, provider, key.trim());
        return "error" in added ? json(added, 400) : json(added, 201);
      }
      if (request.method === "DELETE" && parts.length === 2 && id !== undefined) {
        await control.removeProvider(owner, id);
        return json({ ok: true });
      }
    }
    if (parts[0] === "logins") {
      const loginId = parts[1];
      if (parts.length === 1 && request.method === "GET") {
        return json(await control.signIns(owner));
      }
      if (parts.length === 1 && request.method === "POST") {
        const body = await readJsonObject(request);
        if (typeof body["provider"] !== "string") {
          return json({ error: "provider is required" }, 400);
        }
        const method = typeof body["method"] === "string" ? body["method"] : undefined;
        const wayBack = {
          url: `${publicOrigin(url, env)}${CALLBACK_PATH}`,
          isOver: body["isOver"] === true,
        };
        return json(await control.startLogin(owner, body["provider"], method, wayBack), 201);
      }
      if (parts.length === 2 && loginId !== undefined) {
        if (request.method === "DELETE") {
          return json({ cancelled: await control.cancelLogin(owner, loginId) });
        }
        const { answer } = request.method === "POST" ? await readJsonObject(request) : {};
        if (request.method === "POST" && typeof answer !== "string") {
          return json({ error: "answer is required" }, 400);
        }
        const step =
          typeof answer === "string"
            ? await control.answerLogin(owner, loginId, answer)
            : request.method === "GET"
              ? await control.loginStep(owner, loginId)
              : undefined;
        return step === undefined
          ? json({ error: "This sign-in is over. Start it again." }, 404)
          : json(step);
      }
    }
    const copyName = parts[1];
    if (
      parts[0] === "test-copies" &&
      parts[2] === "model-login" &&
      parts.length === 3 &&
      copyName !== undefined &&
      request.method === "POST"
    ) {
      const copy = parseTestCopy(copyName, await readJsonObject(request));
      if (copy === undefined) {
        return json({ error: "a cloud-agents-test-… Worker and its token are required" }, 400);
      }
      const lent = await control.lendTestLogin(owner, copy);
      return json(lent, lent.ok ? 200 : 502);
    }
    if (parts[0] === "details" && parts.length === 1) {
      if (request.method === "GET") {
        return json(await control.details());
      }
      if (request.method === "PUT") {
        const change = await readJsonObject(request);
        const kept = await control.changeDetails(change);
        return "error" in kept ? json(kept, 400) : json(kept.details);
      }
    }
    if (parts[0] === "secrets") {
      return await answerSecrets(request, url, control);
    }
    if (parts[0] === "connectors") {
      if (request.method === "GET" && parts.length === 1) {
        return json(await control.connectorStatus());
      }
      if (request.method === "GET" && parts[1] === "directory" && parts.length === 2) {
        return json(serviceDirectory());
      }
      if (request.method === "GET" && parts[1] === "tools" && parts.length === 2) {
        const tools = await control.connectorCatalog();
        return json(
          tools.map(
            ({ connector, name, gate }) =>
              `${connector}.${name}${gate === "approve" ? "  (approval)" : ""}`,
          ),
        );
      }
      const connectorId = parts[1];
      if (request.method === "DELETE" && parts.length === 2 && connectorId !== undefined) {
        return json(await control.disconnectConnector(connectorId));
      }
      if (request.method === "PUT" && parts.length === 2 && connectorId !== undefined) {
        let added;
        try {
          const body = await readJsonObject(request);
          const known = await control.connector(connectorId);
          added =
            known !== undefined && Object.keys(body).join() === "access"
              ? withAccess(known, body["access"])
              : parseAddedConnector(connectorId, body);
        } catch (error) {
          return json({ error: formatError(error) }, 400);
        }
        await control.addConnector(added);
        return json(added);
      }
      if (request.method === "POST" && parts.length === 2 && connectorId !== undefined) {
        const body = await readJsonObject(request, "optional");
        const key = body["key"];
        if (key !== undefined && typeof key !== "string") {
          return json({ error: "An API key must be text." }, 400);
        }
        const app = body["app"] === "other" ? "other" : readOwnApp(body["app"]);
        if (body["app"] !== undefined && app === undefined) {
          return json({ error: "app is its id and secret, or other" }, 400);
        }
        const settings = env.DOMAIN === "" ? url.origin : `https://${env.DOMAIN}`;
        const result = await control.connectConnector(publicOrigin(url, env), connectorId, {
          key,
          app,
          ...(body["returns"] === true && {
            returnsTo: `${settings}/settings/connections?connected=${connectorId}`,
          }),
        });
        if ("status" in result) {
          return json({ error: result.error }, result.status);
        }
        if (result.authUrl !== undefined) {
          try {
            const state = new URL(result.authUrl).searchParams.get("state");
            if (state !== null && state !== "") {
              await directory.registerOAuthState(state, owner);
            }
          } catch {
            // A malformed authUrl: Control checks the state on callback anyway.
          }
        }
        return json(result);
      }
      if (connectorId !== undefined && parts.length === 3 && parts[2] === "sender") {
        const connector = await control.connector(connectorId);
        if (connector === undefined || !isGmail(connector)) {
          return json({ error: `${connectorId} is no connection to Gmail` }, 404);
        }
        if (request.method === "DELETE") {
          return json(await control.disconnectSender(connectorId));
        }
        if (request.method === "POST") {
          const body = await readJsonObject(request, "optional");
          const app = readOwnApp(body["app"]);
          if (body["app"] !== undefined && app === undefined) {
            return json({ error: "app is its id and secret" }, 400);
          }
          const settings = env.DOMAIN === "" ? url.origin : `https://${env.DOMAIN}`;
          const result = await control.connectSender(publicOrigin(url, env), connectorId, {
            ...(app !== undefined && { app }),
            ...(body["returns"] === true && {
              returnsTo: `${settings}/settings/connections?sends=${connectorId}`,
            }),
          });
          if ("authUrl" in result) {
            const state = new URL(result.authUrl).searchParams.get("state") ?? "";
            await directory.registerOAuthState(state, owner);
          }
          return json(result);
        }
      }
      if (
        connectorId !== undefined &&
        parts.length === 3 &&
        parts[2] === "sign-in" &&
        request.method === "POST"
      ) {
        const { agent, for: purpose, returns } = await readJsonObject(request);
        if (typeof agent !== "string" || !isPurpose(purpose)) {
          return json({ error: "agent is who asked, and for is agents or send" }, 400);
        }
        const settings = env.DOMAIN === "" ? url.origin : `https://${env.DOMAIN}`;
        const started = await control.askToSignIn(
          { agentId: agent, where: "card" },
          connectorId,
          purpose,
          { isAgain: true, ...(returns === true && { returnsTo: `${settings}/a/${agent}` }) },
        );
        return json(started, "error" in started ? 400 : 200);
      }
      if (connectorId !== undefined && parts.length === 3 && parts[2] === "accounts") {
        const accountTools = (await control.connector(connectorId))?.accountTools;
        if (accountTools === undefined) {
          return json({ error: `${connectorId} takes one account` }, 404);
        }
        const pool = new ConnectorProxyPool(
          (target) => exports.Egress({ props: { owner, target } }),
          (id) => control.connector(id),
        );
        if (request.method === "GET") {
          return json(accountsIn(await pool.call(connectorId, accountTools.list, {})));
        }
        if (request.method === "POST") {
          return json({
            authUrl: accountLinkIn(await pool.call(connectorId, accountTools.add, {})),
          });
        }
      }
    }
    const draftKey = parts[0] === "drafts" && parts.length === 2 ? parts[1] : undefined;
    if (draftKey !== undefined && isDraftKey(draftKey)) {
      if (request.method === "GET") {
        const revision = url.searchParams.get("revision");
        if (revision !== null) {
          if (!isRevision(revision)) {
            return json({ error: "not a draft revision" }, 400);
          }
          const draft = await control.draftVersion(
            draftKey,
            revision,
            url.searchParams.has("next"),
          );
          const message: unknown = JSON.parse(draft.message);
          return json({ ...draft, message });
        }
        const kept = await control.draft(draftKey);
        return new Response(`{"message":${kept?.message ?? "[]"},"at":${kept?.at ?? 0}}`, {
          headers: { "content-type": "application/json", "cache-control": "no-store" },
        });
      }
      const body = request.method === "POST" ? await readJsonObject(request) : undefined;
      if (body !== undefined && "revision" in body) {
        const edit = draftEdit(body);
        return edit === undefined
          ? json({ error: "not a draft" }, 400)
          : json(await control.editDraft(draftKey, edit));
      }
      const draft = body === undefined ? undefined : parseDraft(body);
      if (draft === undefined) {
        return json({ error: "not a draft" }, 400);
      }
      await control.keepDraft(draftKey, {
        message: JSON.stringify(draft.message),
        at: draft.at,
      });
      return json({ ok: true });
    }
    if (parts[0] === "push") {
      if (request.method === "GET" && parts.length === 1) {
        const endpoint = url.searchParams.get("endpoint");
        const [key, on] = await Promise.all([
          control.pushKey(),
          endpoint !== null && control.hasPushDevice(endpoint),
        ]);
        return json({ key, on });
      }
      const body = request.method === "POST" ? await readJsonObject(request) : undefined;
      if (body !== undefined && parts.length === 1) {
        const device = parsePushDevice(body);
        if (device === undefined) {
          return json({ error: "not a browser's push subscription" }, 400);
        }
        const told = await control.addPushDevice(
          device,
          principal.sessionExpiresAt ?? signedInUntil(request),
          body["isQuiet"] !== true,
          principal.authMode === "session" ? principal.sessionId : undefined,
        );
        return told.kind === "delivered"
          ? json({ ok: true })
          : json({ error: `The first notification could not be sent: ${told.why}` }, 502);
      }
      if (body !== undefined && parts.length === 2 && parts[1] === "remove") {
        if (typeof body["endpoint"] !== "string") {
          return json({ error: "endpoint is required" }, 400);
        }
        await control.removePushDevice(body["endpoint"]);
        return json({ ok: true });
      }
    }
    if (parts[0] === "list" && request.method === "GET" && parts.length === 1) {
      const compact = url.searchParams.get("tasks") === "preview";
      const [from, ...others] = url.searchParams.get("since")?.split(",") ?? [];
      const [own, sharers] = await Promise.all([
        control.pageList(owner, true, from, compact),
        directory.sharers(owner),
      ]);
      const shared = await sharedWith(owner, sharers, env.OWNER, own.delta ? others : undefined);
      return json({
        ...(!own.delta && { owner }),
        ...(own.cursor !== undefined && { cursor: [own.cursor, ...shared.cursors].join(",") }),
        ...(own.delta && { delta: true, ...(shared.replace && { replaceShared: true }) }),
        ...(shared.removed.length > 0 && { removed: shared.removed }),
        agents: [...own.agents, ...(compact ? shared.agents.map(compactTask) : shared.agents)],
        ...(!own.sameApprovals && { approvals: formatApprovals(own.approvals) }),
        ...(!own.sameDrafts && { drafts: own.drafts }),
      });
    }
    if (
      parts[0] === "list" &&
      request.method === "GET" &&
      parts.length === 2 &&
      parts[1] === "events"
    ) {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return json({ error: "websocket upgrade required" }, 426);
      }
      const sessionId = principal.authMode === "session" ? principal.sessionId : undefined;
      const expiresAt = principal.sessionExpiresAt ?? signedInUntil(request);
      return await control.fetch(
        new Request("https://control.internal/list-events", {
          headers: {
            upgrade: "websocket",
            "x-owner": owner,
            ...(sessionId !== undefined && { "x-web-session-id": sessionId }),
            ...(expiresAt !== undefined && { "x-session-expires-at": String(expiresAt) }),
          },
        }),
      );
    }
    if (parts[0] === "approvals") {
      if (request.method === "GET" && parts.length === 1) {
        const rows = await control.approvals(url.searchParams.get("all") !== "1");
        return json(formatApprovals(rows));
      }
      const keyPrefix = parts[1];
      if (request.method === "POST" && parts.length === 2 && keyPrefix !== undefined) {
        const body = await readJsonObject(request);
        if (typeof body["allow"] !== "boolean") {
          return json({ error: "allow is required" }, 400);
        }
        const reason =
          typeof body["reason"] === "string" && body["reason"] !== "" ? body["reason"] : undefined;
        const isPage = webRequest(new URL(request.url)) !== undefined;
        const of = readAskingCall(body, isPage);
        if (of instanceof Error) {
          return json({ error: of.message }, 400);
        }
        let edit: MailEdit | undefined;
        try {
          edit = body["allow"] ? readMailEdit(body["edit"]) : undefined;
        } catch (error) {
          return json({ error: formatError(error) }, 400);
        }
        const approval = await control.decide(
          keyPrefix,
          body["allow"],
          reason,
          of,
          undefined,
          edit,
        );
        if ("conflict" in approval) {
          return json({ error: approval.conflict }, 409);
        }
        const delivered = await deliverDecision(control, approval);
        return typeof delivered === "string"
          ? json({ ...approval, delivered })
          : json({ error: delivered.conflict }, 409);
      }
    }
    if (parts[0] === "models" && request.method === "GET" && parts.length === 1) {
      const offered = await modelsOf(control, owner);
      return json({
        default: defaultModelOf(offered) ?? { model: "", thinking: DEFAULT_THINKING },
        models: offered,
      });
    }
    if (parts[0] === "limits" && request.method === "GET" && parts.length === 1) {
      return json(await control.planLimits(owner, url.searchParams.get("force") === "1"));
    }
    if (parts[0] === "usage-report" && request.method === "GET" && parts.length === 1) {
      const days = url.searchParams.get("days") ?? "";
      // agent-default (not a user rule): 2026-12-26 — the most days one answer lists.
      return /^[1-9]\d{0,2}$/.test(days)
        ? json(await control.usageReport(owner, Number(days)))
        : json({ error: "days must be a number from 1 to 999" }, 400);
    }
    if (parts[0] === "bills" && request.method === "GET" && parts.length === 1) {
      const month = url.searchParams.get("month") ?? undefined;
      return month === undefined || isMonth(month)
        ? json(await control.bills(owner, month, url.searchParams.has("kept")))
        : json({ error: "month must be YYYY-MM" }, 400);
    }
    if (parts[0] === "pin-order" && request.method === "PUT" && parts.length === 1) {
      const { order } = await readJsonObject(request);
      const ids: Array<unknown> = Array.isArray(order) ? order : [];
      const strings = ids.filter((id): id is string => typeof id === "string");
      if (!Array.isArray(order) || strings.length !== ids.length) {
        return json({ error: "order is required: the ids of the pinned agents, top first" }, 400);
      }
      await control.orderPins(owner, strings);
      return json({ ok: true });
    }
    if (parts[0] === "cost-settings" && request.method === "PUT" && parts.length === 1) {
      const settings = parseCostSettings(await readJsonObject(request));
      if (settings === undefined) {
        return json({ error: "alerts, sleep, cache or warm is missing or not as expected" }, 400);
      }
      await control.setCostSettings(settings);
      return json({ ok: true });
    }
    if (parts[0] === "cost-projects" && request.method === "PUT" && parts.length === 1) {
      const { source, project } = await readJsonObject(request);
      if (!isCostSource(source) || (project !== null && typeof project !== "string")) {
        return json({ error: "source must be one of a bill, project an id or null" }, 400);
      }
      const home = await control.setCostProject(source, project ?? undefined);
      return home !== undefined
        ? json({ ok: true, home })
        : json({ error: "no such project" }, 404);
    }
    if (parts[0] === "plan-prices" && request.method === "PUT" && parts.length === 2) {
      const monthly = parsePrice((await readJsonObject(request))["monthly"]);
      if (monthly === undefined || parts[1] === undefined) {
        return json({ error: "monthly must be dollars, or null" }, 400);
      }
      await control.setPlanPrice(owner, parts[1], monthly);
      return json({ ok: true });
    }
    if (parts[0] === "search" && request.method === "GET" && parts.length === 1) {
      const query = url.searchParams.get("q") ?? "";
      const tasks = url.searchParams.get("tasks");
      if (tasks !== "only" && tasks !== "include") {
        return json((await searchThreads(control, owner, query, false)).found);
      }
      let sharedPromise: Promise<Array<AgentRecord>> | undefined;
      const shared = () =>
        (sharedPromise ??= (async () =>
          (await sharedWith(owner, await directory.sharers(owner), env.OWNER)).agents)());
      const inTasks = async (words: string) => {
        const [ids, others] = await Promise.all([matchingOwn(control, owner, words), shared()]);
        return [...ids, ...matching(others, words).map(({ id }) => id)];
      };
      if (tasks === "only") {
        return json({ found: [], ids: await inTasks(query) });
      }
      const [ids, said] = await Promise.all([
        inTasks(query),
        searchThreads(control, owner, query, true),
      ]);
      if (ids.length > 0 || said.corrected === undefined) {
        return json({ found: said.corrected === undefined ? said.found : [], ids });
      }
      return json({ ...said, ids: await inTasks(said.corrected) });
    }
    if (
      parts[0] === "search" &&
      parts[1] === "said" &&
      request.method === "GET" &&
      parts.length === 2
    ) {
      const after = countOf(url.searchParams.get("after") ?? undefined);
      const compact = url.searchParams.get("compact") === "1";
      const index = exports.Directory.getByName(searchNameForOwner(owner));
      const respond = (page: {
        said: ReadonlyArray<ReadonlyArray<string | number | null>>;
        more: boolean;
      }) => {
        if (!compact) {
          return json(page);
        }
        const agents: Array<string> = [];
        const agentIdx = new Map<string, number>();
        const rows = page.said.map((row) => {
          const agentId = typeof row[1] === "string" ? row[1] : "";
          let idx = agentIdx.get(agentId);
          if (idx === undefined) {
            idx = agents.length;
            agentIdx.set(agentId, idx);
            agents.push(agentId);
          }
          return [row[0], idx, row[2], row[3], row[4], row[5]] as const;
        });
        return json({ agents, rows, more: page.more });
      };
      try {
        const known = await index.saidKnownSince(after);
        if (known !== undefined) {
          return respond(known);
        }
        return respond(await index.saidSince(after, await control.threadIds(owner)));
      } catch (error) {
        if (missingMethod(error, "saidKnownSince")) {
          try {
            return respond(await index.saidSince(after));
          } catch (fallbackError) {
            if (!missingMethod(fallbackError, "saidSince")) {
              throw fallbackError;
            }
            return respond({ said: [], more: false });
          }
        }
        if (!missingMethod(error, "saidSince") && !missingMethod(error, "threadIds")) {
          throw error;
        }
        return respond({ said: [], more: false });
      }
    }
    if (
      parts[0] === "sessions" &&
      parts[1] === "sql" &&
      parts.length === 2 &&
      request.method === "POST"
    ) {
      const body = await readJsonObject(request);
      const query = typeof body["query"] === "string" ? body["query"] : "";
      if (query.trim() === "" || query.length > MAX_QUERY_CHARS) {
        return json({ error: `query must be SQL of at most ${MAX_QUERY_CHARS} characters` }, 400);
      }
      try {
        return json(
          await queryDuringRollout(owner, query, control, () => exports.Sessions.getByName(owner)),
        );
      } catch (error) {
        return json({ error: formatError(error) }, 400);
      }
    }
    if (parts[0] === "repositories" && request.method === "GET" && parts.length === 1) {
      return json(
        await control.repositories(
          url.searchParams.get("force") === "1" || url.searchParams.get("refresh") === "1",
        ),
      );
    }
    if (parts[0] === "setups") {
      const [, account, name] = parts;
      if (request.method === "GET" && parts.length === 1) {
        return json(await control.listProjectImages());
      }
      if (request.method === "DELETE" && parts.length === 3) {
        return json({ forgotten: await control.forgetProjectSetups(`${account}/${name}`) });
      }
    }
    if (parts[0] === "files") {
      const ofAgent = url.searchParams.get("agent");
      const fileId = parts.length === 2 ? parts[1] : undefined;
      const isGetFile = request.method === "GET" && fileId !== undefined;
      const [reached, ownFile] =
        ofAgent !== null && isGetFile
          ? await Promise.all([
              reachAgent(owner, ofAgent, env.OWNER),
              control.getFile(owner, fileId),
            ])
          : [ofAgent === null ? undefined : await reachAgent(owner, ofAgent, env.OWNER), undefined];
      if (ofAgent !== null && reached === undefined) {
        return json({ error: "no such agent" }, 404);
      }
      if (request.method === "POST" || parts.length > 2) {
        if (reached !== undefined && !mayCall(reached.access, "POST", "messages")) {
          return json({ error: "its owner shared this agent to read only" }, 403);
        }
        const by = { owner, to: reached?.record };
        const host = {
          files: env.FILES,
          register: (keeper: string, record: FileRecord) =>
            exports.Control.getByName(controlNameForOwner(keeper, env.OWNER)).registerFile(record),
        };
        const answer =
          parts.length === 1
            ? await uploadWhole(request, url, by, host)
            : await uploadInParts(request, url, parts.slice(1), by, host);
        if (answer !== undefined) {
          return answer;
        }
      }
      if (request.method === "GET" && parts.length === 1) {
        const agentId = url.searchParams.get("agentId") ?? undefined;
        return json(await control.listFiles(owner, agentId));
      }
      if (isGetFile) {
        const meta =
          reached === undefined
            ? await control.getFile(owner, fileId)
            : reached.access === "owner"
              ? ownFile
              : await reached.control.agentFile(reached.record.owner, reached.record.id, fileId);
        if (meta === undefined) {
          return json({ error: "no such file" }, 404);
        }
        if (url.searchParams.get("as") === "page" && isLivePage(meta.contentType)) {
          if (request.headers.get("sec-fetch-dest") === "document") {
            return new Response("Live pages can only open inside the conversation.", {
              status: 403,
            });
          }
          const page = await env.FILES.get(meta.r2Key);
          return page === null
            ? json({ error: "file missing from storage" }, 404)
            : livePageAnswer(await page.text());
        }
        if (url.searchParams.get("as") === "still") {
          const cacheKey = request.headers.has("range")
            ? undefined
            : fileCacheKey(owner, fileId, "still");
          return await cachedMedia(
            cacheKey,
            async () => {
              const still = await stillOf(env, meta);
              return still === undefined
                ? { response: json({ error: "no still of this file" }, 404) }
                : { response: pictureAnswer(still, "image/jpeg"), size: still.byteLength };
            },
            { waitUntil },
          );
        }
        const thumbVariant = parseThumbVariant(url.searchParams.get("as"));
        if (thumbVariant !== undefined && !request.headers.has("range")) {
          return await cachedMedia(
            fileCacheKey(owner, fileId, thumbVariant),
            async () => {
              const thumb = await fileThumb(env, meta, thumbVariant);
              if (thumb !== undefined) {
                return { response: pictureAnswer(thumb, "image/webp"), size: thumb.byteLength };
              }
              const object = await env.FILES.get(meta.r2Key);
              if (object === null) {
                return { response: json({ error: "file missing from storage" }, 404) };
              }
              const response = fileAnswer(object.body, meta);
              response.headers.set("x-image-original", "1");
              return { response, size: meta.size };
            },
            { waitUntil },
          );
        }
        const rangeHeader = request.headers.get("range");
        const part = partOf(rangeHeader, meta.size);
        if (part === "none") {
          return noSuchPart(meta.size);
        }
        const cacheKey =
          rangeHeader === null && part === undefined && meta.size <= MAX_EDGE_CACHE_BYTES
            ? fileCacheKey(owner, fileId, "full")
            : undefined;
        return await cachedMedia(
          cacheKey,
          async () => {
            const object = await env.FILES.get(
              meta.r2Key,
              part === undefined ? {} : { range: part },
            );
            if (object === null) {
              return { response: json({ error: "file missing from storage" }, 404) };
            }
            return { response: fileAnswer(object.body, meta, part), size: meta.size };
          },
          { waitUntil },
        );
      }
      if (request.method === "DELETE" && parts.length === 2 && fileId !== undefined) {
        const removed = await control.deleteFile(owner, fileId);
        if (removed === undefined) {
          return json({ error: "no such file" }, 404);
        }
        await env.FILES.delete([
          removed.r2Key,
          stillKey(removed.r2Key),
          ...thumbKeys(removed.r2Key),
        ]);
        return json({ deleted: removed.id });
      }
    }
    if (parts[0] === "egress" && request.method === "GET" && parts.length === 1) {
      const agentId = url.searchParams.get("agentId") ?? undefined;
      return await egressLog(control, owner, url, agentId);
    }
    if (parts[0] === "job-watches") {
      if (parts.length === 1 && request.method === "GET") {
        return json(await control.jobWatches());
      }
      const name = parts[1];
      if (parts.length !== 2 || !name || !JOB_NAME.test(name)) {
        return json({ error: "invalid job name" }, 400);
      }
      if (request.method === "PUT" || request.method === "DELETE") {
        return json(await control.watchJob(name, request.method === "PUT"));
      }
      return json({ error: "method not allowed" }, 405);
    }
    if (parts[0] === "jobs") {
      return await answerJobs(request, url, owner, control, env.OWNER);
    }
    if (url.pathname === "/sandbox-provider/trial" && request.method === "PUT") {
      const until = (await readJsonObject(request))["until"];
      if (
        until !== null &&
        (typeof until !== "number" ||
          !Number.isSafeInteger(until) ||
          !Number.isFinite(new Date(until).getTime()))
      ) {
        return json(
          { error: "Supply an end date in Unix milliseconds, or null to turn off the trial." },
          400,
        );
      }
      const settings = await control.setSandboxTrial(until);
      return json(settings, "error" in settings ? 400 : 200);
    }
    if (url.pathname === "/sandbox-provider/trial/report" && request.method === "GET") {
      const from = Number(url.searchParams.get("from"));
      const to = Number(url.searchParams.get("to"));
      if (
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to) ||
        from <= 0 ||
        to <= from ||
        to > Date.now()
      ) {
        return json({ error: "Use from and to in Unix milliseconds through the present." }, 400);
      }
      return json(await control.sandboxTrialReport(from, to));
    }
    if (url.pathname === "/sandbox-provider") {
      if (request.method === "GET") {
        return json(await control.sandboxProvider());
      }
      if (request.method === "PUT") {
        const provider = (await readJsonObject(request))["provider"];
        if (!isSandboxProvider(provider)) {
          return json({ error: "provider must be cloudflare, e2b or sailbox" }, 400);
        }
        const settings = await control.setSandboxProvider(provider);
        return json(settings, "error" in settings ? 400 : 200);
      }
    }
    const describeLink = ({ token, ...link }: SharedLink) => ({
      ...link,
      url: sharedUrl(token, publicOrigin(url, env), env.PORTAL_DOMAIN),
    });
    if (parts[0] === "links" && parts.length === 1 && request.method === "GET") {
      return json((await sharedLinks(env.FILES, owner)).map(describeLink));
    }
    if (parts[0] === "profiles") {
      if (request.method === "GET" && parts.length === 1) {
        return json(await control.profiles());
      }
      if (request.method === "POST" && parts.length === 1) {
        const name = profileName((await readJsonObject(request))["name"]);
        if (!name) {
          return json({ error: "Use 3 to 32 letters, digits or hyphens" }, 400);
        }
        return (await control.createProfile(name))
          ? json({ name }, 201)
          : json({ error: "Profile already exists" }, 409);
      }
      if (request.method === "DELETE" && parts.length === 2) {
        const name = profileName(parts[1]);
        return name && (await control.deleteProfile(name))
          ? json({ deleted: name })
          : json({ error: "No such profile" }, 404);
      }
    }
    if (parts[0] === "runners") {
      if (request.method === "GET" && parts.length === 1) {
        return json(await control.listRunners(owner));
      }
      if (request.method === "POST" && parts.length === 1) {
        const body = await readJsonObject(request);
        if (typeof body["id"] !== "string" || body["id"].trim() === "") {
          return json({ error: "id is required" }, 400);
        }
        let id: string;
        try {
          id = normalizeRunnerId(body["id"]);
        } catch (error) {
          return json({ error: formatError(error) }, 400);
        }
        const name = typeof body["name"] === "string" ? body["name"] : undefined;
        const defaultCwd = typeof body["defaultCwd"] === "string" ? body["defaultCwd"] : undefined;
        return json(await control.registerRunner(owner, id, name, defaultCwd), 201);
      }
      const runnerId = parts[1];
      if (request.method === "DELETE" && parts.length === 2 && runnerId !== undefined) {
        let id: string;
        try {
          id = normalizeRunnerId(decodeURIComponent(runnerId));
        } catch {
          return json({ error: "invalid runner id" }, 400);
        }
        const revoked = await control.revokeRunner(owner, id);
        return revoked === undefined ? json({ error: `No runner ${id}` }, 404) : json(revoked);
      }
    }
    const sessionId = parts[1];
    if (
      parts[0] === "sessions" &&
      (parts[2] === "connect" || parts[2] === "machine") &&
      parts.length === 3 &&
      sessionId !== undefined &&
      request.method === "GET"
    ) {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return json({ error: "websocket upgrade required" }, 426);
      }
      if (!SESSION_ID.test(sessionId)) {
        return json({ error: "a session id is required" }, 400);
      }
      const adopted = url.searchParams.get("agent");
      if (adopted !== null && !SESSION_ID.test(adopted)) {
        return json({ error: "an agent id is required" }, 400);
      }
      const idle = url.searchParams.get("idle");
      if (idle !== null && !/^\d{1,15}$/.test(idle)) {
        return json({ error: "idle is a number of milliseconds" }, 400);
      }
      if (parts[2] === "machine" && !isDaemonToken(url.searchParams.get("token") ?? "")) {
        return json({ error: "a daemon token is required" }, 400);
      }
      const agent = exports.Agent.getByName(adopted ?? sessionId);
      const opened =
        adopted === null
          ? await agent.open({ id: sessionId, owner })
          : await agent.adopt({ id: adopted, owner });
      if (opened === undefined) {
        return json({ error: "no such session" }, 404);
      }
      await keepNew(env.OWNER, { ...opened, status: "idle" });
      const socket =
        parts[2] === "machine"
          ? `machine${url.search}`
          : `pi?session=${sessionId}${idle === null ? "" : `&idle=${idle}`}`;
      return await agent.fetch(
        new Request(`https://agent.internal/${socket}`, {
          headers: { upgrade: "websocket" },
        }),
      );
    }
    if (
      parts[0] === "said" &&
      request.method === "POST" &&
      (parts.length === 1 || parts.length === 3)
    ) {
      const threads = threadsOf(owner, env.OWNER, askedIn);
      const [, key, at] = parts;
      const body = await readJsonObject(request);
      if (key !== undefined && at !== undefined && parts.length === 3) {
        const index = countOf(at);
        if (index === undefined) {
          return json({ error: "a part number is required" }, 400);
        }
        const goal = parseGoal(body["to"]);
        const from = body["from"];
        if (goal === undefined) {
          return json({ error: "to is required: a thread's id, or new, or none" }, 400);
        }
        const moved = await toTheEnd(
          sendElsewhere(key, index, goal, typeof from === "string" ? from : undefined, threads),
        );
        return moved === undefined
          ? json({ error: "That was too long ago to change here." }, 404)
          : json(moved);
      }
      const text = body["text"];
      const said = body["key"];
      if (typeof text !== "string" || typeof said !== "string") {
        return json({ error: "key and text are required" }, 400);
      }
      const explicitModel =
        typeof body["model"] === "string" && body["model"].trim() !== ""
          ? body["model"].trim()
          : undefined;
      const [files, defaultModel] = await Promise.all([
        filesOf(body, control, owner),
        explicitModel === undefined
          ? resolveDefaultModel(control, owner)
          : Promise.resolve(undefined),
      ]);
      if (files === undefined) {
        return json({ error: "no such file" }, 400);
      }
      if (text.trim() === "" && files.length === 0) {
        return json({ error: "text is required" }, 400);
      }
      const resolvedModel = explicitModel ?? defaultModel?.model;
      if (resolvedModel === undefined) {
        return json({ error: NO_MODELS_CONFIGURED }, 400);
      }
      const model = resolvedModel;
      const modes = await parseModes(model, body["thinking"], body["speed"]);
      if ("error" in modes) {
        return json(modes, 400);
      }
      const sent = await toTheEnd(say({ key: said, text, files, model, modes }, threads));
      if (body["sendsDraft"] === true) {
        const revision = body["draftRevision"];
        if (revision === undefined || isRevision(revision)) {
          await control.dropDraft("new", revision);
        }
      }
      return json(sent);
    }
    if (parts[0] === "agents") {
      if (request.method === "GET" && parts.length === 1) {
        const includeArchived = url.searchParams.get("all") === "1";
        if (url.searchParams.get("shared") !== "1") {
          const changes = includeArchived && url.searchParams.get("changes") === "1";
          const own = await control.pageList(
            owner,
            includeArchived,
            changes ? (url.searchParams.get("since") ?? undefined) : undefined,
          );
          return json(
            changes
              ? {
                  cursor: own.cursor,
                  delta: own.delta,
                  agents: own.agents,
                  ...(!own.sameApprovals && { approvals: formatApprovals(own.approvals) }),
                }
              : own.agents,
          );
        }
        const [{ agents: own }, sharers] = await Promise.all([
          control.pageList(owner, includeArchived),
          directory.sharers(owner),
        ]);
        return json([...own, ...(await sharedWith(owner, sharers, env.OWNER)).agents]);
      }
      if (request.method === "POST" && parts.length === 1) {
        const body = await readJsonObject(request);
        const task =
          typeof body["task"] === "string" && body["task"].trim() ? body["task"] : undefined;
        const explicitModel =
          typeof body["model"] === "string" && body["model"].trim() !== ""
            ? body["model"].trim()
            : undefined;
        const spawnInput: Parameters<typeof control.spawnAgent>[0] = {
          owner,
          requester:
            typeof body["requester"] === "string" && body["requester"] !== ""
              ? body["requester"]
              : owner,
          name:
            typeof body["name"] === "string" && body["name"].trim() !== ""
              ? body["name"]
              : task === undefined
                ? PI_SESSION_NAME
                : automaticName(task),
          task: task ?? PI_SESSION_NAME,
          model: explicitModel ?? "",
          ...(askedIn !== undefined && { startedIn: askedIn }),
        };
        if (body["sandboxProvider"] !== undefined) {
          if (!isSandboxProvider(body["sandboxProvider"])) {
            return json({ error: "sandboxProvider must be cloudflare, e2b or sailbox" }, 400);
          }
          spawnInput.sandboxProvider = body["sandboxProvider"];
        }
        const sandboxSize = body["sandboxSize"];
        if (sandboxSize !== undefined && !isSandboxSize(sandboxSize)) {
          return json({ error: NO_SUCH_SIZE }, 400);
        }
        if (body["parentId"] !== undefined) {
          if (typeof body["parentId"] !== "string" || body["parentId"].trim() === "") {
            return json({ error: "a parent agent id is required" }, 400);
          }
          spawnInput.parentId = body["parentId"];
        }
        if (body["sharing"] !== undefined) {
          const sharing = parseSharing(body["sharing"]);
          if (sharing === undefined) {
            return json({ error: "sharing must be private, view or prompt" }, 400);
          }
          spawnInput.sharing = sharing;
        }
        if (typeof body["requestId"] === "string" && body["requestId"] !== "") {
          spawnInput.requestId = body["requestId"];
        }
        let parsedRunnerId: string | undefined;
        if (typeof body["target"] === "string" && body["target"].trim() !== "") {
          try {
            const parsedTarget = parseAgentTarget(body["target"]);
            if (parsedTarget.kind === "runner") {
              parsedRunnerId = parsedTarget.runnerId;
            }
            spawnInput.target = formatAgentTarget(parsedTarget);
          } catch (error: unknown) {
            return json({ error: formatError(error) }, 400);
          }
        }
        if (typeof body["cwd"] === "string" && body["cwd"].trim() !== "") {
          spawnInput.cwd = body["cwd"].trim();
        }
        if (body["allowedDomains"] !== undefined) {
          if (
            !Array.isArray(body["allowedDomains"]) ||
            !body["allowedDomains"].every((d) => typeof d === "string")
          ) {
            return json({ error: "allowedDomains must be an array of domain strings" }, 400);
          }
          try {
            spawnInput.allowedDomains = normalizeAllowedDomains(body["allowedDomains"]);
          } catch (error: unknown) {
            return json({ error: formatError(error) }, 400);
          }
        }
        const runner = spawnInput.target?.startsWith("runner:");
        if (body["network"] !== undefined) {
          const route = networkRoute(body["network"]);
          if (!route || runner) {
            return json({ error: "network must be on, off or a runner id for a sandbox" }, 400);
          }
          spawnInput.network = route;
        }
        const requestedProfile =
          body["profile"] !== undefined && !runner ? profileName(body["profile"]) : undefined;
        if (body["profile"] !== undefined && !requestedProfile) {
          return json({ error: "Choose an existing profile for a sandbox" }, 400);
        }
        const explicitRepo = typeof body["repo"] === "string" ? body["repo"].trim() : "";
        if (explicitRepo !== "") {
          const refusal = repoRefusal(spawnInput.target);
          if (refusal !== undefined) {
            return json({ error: refusal }, 400);
          }
        }
        const [
          runnerRecord,
          selectedProfile,
          into,
          explicitOpened,
          files,
          defaultModel,
          workspaceSharing,
        ] = await Promise.all([
          parsedRunnerId !== undefined
            ? control.getRunner(owner, parsedRunnerId)
            : Promise.resolve(undefined),
          requestedProfile ? control.profile(requestedProfile) : Promise.resolve(undefined),
          typeof body["project"] === "string"
            ? control.project(body["project"])
            : Promise.resolve(undefined),
          explicitRepo !== "" ? control.openProject(explicitRepo) : Promise.resolve(undefined),
          filesOf(body, control, owner),
          spawnInput.model === ""
            ? resolveDefaultModel(control, owner)
            : Promise.resolve(undefined),
          directory.defaultSharing(),
        ]);
        if (
          parsedRunnerId !== undefined &&
          (runnerRecord === undefined || runnerRecord.revokedAt !== undefined)
        ) {
          return json({ error: `no active runner ${parsedRunnerId}` }, 404);
        }
        if (body["profile"] !== undefined) {
          if (!selectedProfile) {
            return json({ error: "Choose an existing profile for a sandbox" }, 400);
          }
          spawnInput.profile = selectedProfile;
        }
        let project: Project | undefined;
        if (body["project"] !== undefined && into === undefined) {
          return json({ error: "no such project" }, 400);
        }
        if (into !== undefined) {
          spawnInput.project = into.id;
        }
        const repo = explicitRepo !== "" ? explicitRepo : (into?.repo ?? "");
        if (repo !== "") {
          const refusal = repoRefusal(spawnInput.target);
          if (refusal !== undefined) {
            return json({ error: refusal }, 400);
          }
          const opened = explicitOpened ?? (await control.openProject(repo));
          if ("error" in opened) {
            return opened.isForNow === true
              ? Response.json(
                  { error: opened.error, isForNow: true },
                  { status: 503, headers: { "retry-after": String(AGAIN_IN_S) } },
                )
              : json({ error: opened.error }, 400);
          }
          project = opened.project;
          spawnInput.repo = project.repo;
        }
        if (files === undefined) {
          return json({ error: "no such file" }, 400);
        }
        if (spawnInput.model === "") {
          if (defaultModel === undefined) {
            return json({ error: NO_MODELS_CONFIGURED }, 400);
          }
          spawnInput.model = defaultModel.model;
        }
        if (task === undefined) {
          if (project === undefined || files.length > 0) {
            return json({ error: "task is required" }, 400);
          }
          const { record, created, usesSandboxSettings } = await control.spawnAgent({
            ...spawnInput,
            status: "idle",
            workspaceSharing,
          });
          await Promise.all([
            record.sharing !== undefined ? directory.addSharer(owner) : Promise.resolve(),
            startIdleAgent(record, project, usesSandboxSettings, sandboxSize),
          ]);
          return json(record, created ? 201 : 200);
        }
        const first: FirstMessage = {};
        if (sandboxSize !== undefined) {
          first.sandboxSize = sandboxSize;
        }
        if (project !== undefined) {
          first.project = project;
        }
        if (files.length > 0) {
          first.files = files;
        }
        const modes = await parseModes(spawnInput.model, body["thinking"], body["speed"]);
        if ("error" in modes) {
          return json(modes, 400);
        }
        Object.assign(first, modes);
        const { record, created, usesSandboxSettings } = await control.spawnAgent({
          ...spawnInput,
          workspaceSharing,
        });
        first.usesSandboxSettings = usesSandboxSettings;
        if (files.length > 0) {
          await control.bindFiles(
            owner,
            files.map((file) => file.id),
            record.id,
          );
        }
        const [{ operationId }] = await Promise.all([
          startAgent(record, undefined, first),
          record.sharing !== undefined ? directory.addSharer(owner) : Promise.resolve(),
        ]);
        if (body["sendsDraft"] === true) {
          const revision = body["draftRevision"];
          if (revision === undefined || isRevision(revision)) {
            await control.dropDraft("new", revision);
          }
        }
        return json({ ...record, operationId }, created ? 201 : 200);
      }
      const id = parts[1];
      const reached =
        id === undefined
          ? undefined
          : await reachAgent(owner, id, env.OWNER, parts[4] === "images");
      if (id === undefined || reached === undefined) {
        return json({ error: "no such agent" }, 404);
      }
      const agentRecord = reached.record;
      const action = parts[2];
      if (
        parts.length > 3 &&
        !(
          request.method === "GET" &&
          (action === "entries" ||
            (parts.length === 4 &&
              (action === "wait" || action === "desktop" || action === "voice")))
        )
      ) {
        return json({ error: "not found" }, 404);
      }
      if (!mayCall(reached.access, request.method, action)) {
        return json(
          {
            error: mayCall("prompt", request.method, action)
              ? "its owner shared this agent to read only"
              : "only its owner can do this",
          },
          403,
        );
      }
      const agent = exports.Agent.getByName(id);
      if (request.method === "POST" && action === "given") {
        let given;
        try {
          given = parseGiven(await readJsonObject(request));
        } catch (error) {
          return json({ error: formatError(error) }, 400);
        }
        try {
          await control.giveOnce(id, given);
        } catch (error) {
          const why = formatError(error);
          return json(
            {
              error: `Nothing was sent: ${why}. After an update, try again in a few minutes.`,
            },
            503,
          );
        }
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "sharing") {
        const sharing = parseSharing((await readJsonObject(request))["sharing"]);
        if (sharing === undefined) {
          return json({ error: "sharing is required: private, view or prompt" }, 400);
        }
        const [, agents] = await Promise.all([
          sharing !== "private" ? directory.addSharer(owner) : Promise.resolve(),
          control.shareAgentTree(owner, id, sharing),
        ]);
        return json({ sharing, agents });
      }
      if (action === "link") {
        if (request.method === "GET") {
          const link = await sharedLink(env.FILES, owner, id);
          return json({ link: link === undefined ? null : describeLink(link) });
        }
        if (request.method === "POST") {
          let entries: Array<TimelineEntry>;
          try {
            entries = await agent.entriesToShare();
          } catch (error) {
            if (!missingMethod(error, "entriesToShare")) {
              throw error;
            }
            return json(
              { error: "This agent is still being updated. Try again once it has finished." },
              503,
            );
          }
          const [{ members }, record] = await Promise.all([
            directory.pageInfo(owner),
            control.agent(owner, id),
          ]);
          const link = await shareChat(
            { files: env.FILES, fileOf: (fileId) => control.getFile(owner, fileId) },
            { owner, agent: id, title: record?.name ?? "Chat" },
            entries,
            new Map(members.map((member) => [member.owner, member.displayName])),
          );
          return link === undefined
            ? json({ error: "There’s nothing to share in this thread yet." }, 409)
            : json({ link: describeLink(link) });
        }
        if (request.method === "DELETE") {
          await unshareChat(env.FILES, owner, id);
          return json({ link: null });
        }
      }
      if (request.method === "POST" && action === "project") {
        const to = (await readJsonObject(request))["project"];
        if (typeof to !== "string" && to !== null) {
          return json({ error: "project is a project's id, or null for none" }, 400);
        }
        const moved = await control.moveAgent(
          owner,
          id,
          to ?? undefined,
          await directory.defaultSharing(),
        );
        if (moved === undefined) {
          return json({ error: "no such project" }, 404);
        }
        if (moved.sharing !== "private") {
          await directory.addSharer(owner);
        }
        return json({ project: to, ...moved });
      }
      if (action === "profile" && parts.length === 3) {
        if (agentRecord.target?.startsWith("runner:")) {
          return json({ error: "not a sandbox" }, 409);
        }
        if (request.method === "GET") {
          const { profile } = await control.sandboxSettings(id);
          return json({ profile: profile?.name ?? null });
        }
        if (request.method === "PUT") {
          if (
            agentRecord.sandboxProvider &&
            agentRecord.sandboxProvider !== "cloudflare" &&
            !agentRecord.sandboxTrial
          ) {
            return json(
              {
                error: `${agentRecord.sandboxProvider === "sailbox" ? "Sailbox" : "E2B"} has no Chrome profiles`,
              },
              409,
            );
          }
          const raw = (await readJsonObject(request))["profile"];
          const name = profileName(raw);
          const selected = name ? await control.profile(name) : null;
          if (raw !== null && !selected) {
            return json({ error: "Choose an existing profile or null" }, 400);
          }
          if (!(await agent.chooseProfile(selected ?? null))) {
            return json(
              { error: `Stop the sandbox before switching: cloud-agents stop-sandbox ${id}` },
              409,
            );
          }
          return json({ profile: selected?.name ?? null });
        }
      }
      if (action === "network" && parts.length === 3) {
        if (agentRecord.target?.startsWith("runner:")) {
          return json({ error: "not a sandbox" }, 409);
        }
        if (request.method === "GET") {
          return json(await control.network(id));
        }
        if (request.method === "PUT") {
          if (
            agentRecord.sandboxProvider &&
            agentRecord.sandboxProvider !== "cloudflare" &&
            !agentRecord.sandboxTrial
          ) {
            return json(
              {
                error: `${agentRecord.sandboxProvider === "sailbox" ? "Sailbox" : "E2B"} cannot route network requests through a paired runner`,
              },
              409,
            );
          }
          const route = networkRoute((await readJsonObject(request))["route"]);
          return route
            ? json(await agent.setNetwork(route))
            : json({ error: "expected on, off or a runner id" }, 400);
        }
      }
      if (request.method === "GET" && action === undefined) {
        return json({
          ...(await agent.status()),
          sandboxProvider: agentRecord.sandboxProvider,
          ...(agentRecord.sandboxTrial && { sandboxTrial: agentRecord.sandboxTrial }),
          status: agentRecord.status,
          ...attentionFor(agentRecord, reached.access),
          archivedAt: agentRecord.archivedAt,
        });
      }
      if (request.method === "GET" && action === "transcript") {
        return json(await agent.transcript());
      }
      if (request.method === "GET" && action === "stream") {
        const cursor = readTimelineCursor(url.searchParams);
        const sessionId = principal.authMode === "session" ? principal.sessionId : undefined;
        return new Response(
          await agent.timelineStream(
            url.searchParams.get("deltas") === "1",
            cursor,
            sessionId,
            readStepDetail(url.searchParams),
          ),
          {
            headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
          },
        );
      }
      if (request.method === "GET" && action === "snapshot") {
        const { searchParams } = url;
        return json(
          await agent.timelineSnapshot(
            readTimelineCursor(searchParams),
            readStepDetail(searchParams),
          ),
        );
      }
      if (request.method === "GET" && action === "since-asked") {
        return json(await agent.sinceAsked());
      }
      if (request.method === "GET" && (action === "terminal" || action === "machine")) {
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          return json({ error: "websocket upgrade required" }, 426);
        }
        const sessionId = principal.authMode === "session" ? principal.sessionId : undefined;
        return await agent.fetch(
          new Request(`https://agent.internal/${action}${url.search}`, {
            headers: {
              upgrade: "websocket",
              ...(sessionId !== undefined && { "x-web-session-id": sessionId }),
            },
          }),
        );
      }
      if (action === "voice") {
        if (request.method === "POST" && parts[3] === undefined) {
          const body = await readJsonObject(request);
          if (typeof body["active"] !== "boolean") {
            return json({ error: "active boolean is required" }, 400);
          }
          const language = parseVoiceLanguage(body["language"]);
          await agent.setVoiceMode(body["active"], language);
          return json({ ok: true });
        }
        if (request.method === "GET" && parts[3] === "room") {
          if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
            return json({ error: "websocket upgrade required" }, 426);
          }
          const user = await directory.user(owner);
          const displayName = user?.displayName ?? owner;
          const sessionId = principal.authMode === "session" ? principal.sessionId : undefined;
          return await exports.Speech.getByName("default").fetch(
            new Request(`https://speech.internal/room${url.search}`, {
              headers: {
                upgrade: "websocket",
                "x-room": roomName(agentRecord.owner, id),
                "x-participant-id": owner,
                "x-participant-name-encoded": encodeURIComponent(displayName.toWellFormed()),
                ...(sessionId !== undefined && { "x-web-session-id": sessionId }),
              },
            }),
          );
        }
        return json({ error: "not found" }, 404);
      }
      if (action === "desktop") {
        const channel = parseDesktopChannel(parts[3]);
        if (request.method === "POST" && parts[3] === undefined) {
          const { error } = await agent.startDesktop();
          return error === undefined ? json({ ok: true }) : json({ error }, 409);
        }
        if (request.method !== "GET" || channel === undefined) {
          return json({ error: "not found" }, 404);
        }
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          return json({ error: "websocket upgrade required" }, 426);
        }
        const sessionId = principal.authMode === "session" ? principal.sessionId : undefined;
        return await agent.fetch(
          new Request(`https://agent.internal/desktop/${channel}${url.search}`, {
            headers: {
              upgrade: "websocket",
              ...(sessionId !== undefined && { "x-web-session-id": sessionId }),
            },
          }),
        );
      }
      if (request.method === "GET" && action === "files") {
        return json(await agent.files());
      }
      if (request.method === "GET" && action === "usage") {
        return json(await agent.usage());
      }
      if (request.method === "GET" && action === "changes") {
        const [changes, sent] = await Promise.all([
          agent.changes(),
          reached.control
            .sentFiles(agentRecord.owner, id)
            .catch((error: unknown): Array<SentFile> => {
              if (missingMethod(error, "sentFiles")) {
                return [];
              }
              throw error;
            }),
        ]);
        return json({ ...changes, sent } satisfies AgentFiles);
      }
      if (request.method === "GET" && action === "entries") {
        if (parts[3] === undefined && url.searchParams.has("ids")) {
          const ids = readEntryIds(url.searchParams);
          return ids === undefined
            ? json({ error: "ids takes up to 100 entry ids with commas between them" }, 400)
            : json(await agent.timelineEntries(ids));
        }
        const number = countOf(parts[3] ?? url.searchParams.get("through") ?? undefined);
        if (number === undefined) {
          return json({ error: "an entry id is required" }, 400);
        }
        if (parts[3] === undefined) {
          return json(await agent.timelinePage(number, readStepDetail(url.searchParams)));
        }
        if (parts[4] === "images") {
          const image = countOf(parts[5]);
          if (image === undefined || parts.length !== 6) {
            return json({ error: "an image index is required" }, 400);
          }
          const thumbVariant = parseThumbVariant(url.searchParams.get("as"));
          const cacheKey =
            agentRecord.noImageCache || request.headers.has("range")
              ? undefined
              : entryImageCacheKey(owner, id, number, image, thumbVariant ?? "full");
          return await cachedMedia(
            cacheKey,
            async () => {
              const original = await agent.entryImage(number, image);
              const response =
                thumbVariant === undefined
                  ? original
                  : await entryThumb(env, original, thumbVariant);
              return { response };
            },
            { waitUntil },
          );
        }
        if (parts[4] === "approvals" && parts.length === 5) {
          const task = await agent.resultTaskId(number);
          return json(task === undefined ? [] : await reached.control.approvalOutcomes(id, task));
        }
        if (parts.length !== 4) {
          return json({ error: "not found" }, 404);
        }
        const entry = await agent.timelineEntry(number);
        return entry === undefined ? json({ error: "no such entry" }, 404) : json(entry);
      }
      if (request.method === "POST" && action === "messages") {
        const body = await readJsonObject(request);
        const answers = readAnswers(body["answers"]);
        if (body["answers"] !== undefined && answers === undefined) {
          return json({ error: "Each answer needs a question and some text." }, 400);
        }
        const suggestedFor = body["suggestedFor"];
        if (
          suggestedFor !== undefined &&
          (typeof suggestedFor !== "number" ||
            !Number.isSafeInteger(suggestedFor) ||
            suggestedFor < 1 ||
            answers !== undefined)
        ) {
          return json({ error: "A suggested reply needs the entry it answers." }, 400);
        }
        if (
          (answers !== undefined || suggestedFor !== undefined) &&
          !mayCall(reached.access, "POST", "answer")
        ) {
          return json({ error: "Only the owner can answer these questions." }, 403);
        }
        if (
          (answers !== undefined || suggestedFor !== undefined) &&
          agentRecord.archivedAt !== undefined
        ) {
          return json({ error: QUESTION_CLOSED }, 409);
        }
        const text = answers === undefined ? body["text"] : "";
        if (typeof text !== "string") {
          return json({ error: "text or answers is required" }, 400);
        }
        const isOwner = reached.access === "owner";
        const source = isOwner && isMessageSource(body["source"]) ? body["source"] : "user";
        const requester =
          isOwner && typeof body["requester"] === "string" && body["requester"] !== ""
            ? body["requester"]
            : owner;
        const author =
          isOwner && typeof body["author"] === "string" && body["author"] !== ""
            ? body["author"]
            : requester;
        const envelope: MessageEnvelope = {
          owner: agentRecord.owner,
          requester,
          author,
          source,
          text,
          ...(answers !== undefined && { answers }),
          ...(suggestedFor !== undefined && { suggestedFor }),
          steer: body["steer"] === true,
          keepOnAbort: body["keepOnAbort"] === true,
        };
        if (typeof body["id"] === "string" && body["id"] !== "") {
          envelope.id = body["id"];
        }
        const files = await filesOf(body, reached.control, agentRecord.owner);
        const areOfAgent =
          isOwner ||
          (
            await Promise.all(
              (files ?? []).map((file) =>
                reached.control.agentFile(agentRecord.owner, id, file.id),
              ),
            )
          ).every((file) => file !== undefined);
        if (files === undefined || !areOfAgent) {
          return json({ error: "no such file" }, 400);
        }
        if (files.length > 0) {
          envelope.files = files;
        }
        let receipt;
        try {
          receipt = await agent.deliver(envelope);
        } catch (error) {
          if (formatError(error) === QUESTION_CLOSED) {
            return json({ error: QUESTION_CLOSED }, 409);
          }
          throw error;
        }
        const postDeliver: Array<Promise<unknown>> = [];
        if (receipt.accepted && files.length > 0) {
          postDeliver.push(
            reached.control.bindFiles(
              agentRecord.owner,
              files.map((file) => file.id),
              id,
            ),
          );
        }
        if (body["sendsDraft"] === true) {
          const revision = body["draftRevision"];
          if (revision === undefined || isRevision(revision)) {
            postDeliver.push(control.dropDraft(id, revision));
          }
        }
        if (postDeliver.length > 0) {
          await Promise.all(postDeliver);
        }
        return json(receipt);
      }
      const opId = parts[3];
      if (request.method === "GET" && action === "wait" && opId !== undefined) {
        const requested = countOf(url.searchParams.get("timeout") ?? "25000");
        if (requested === undefined) {
          return json({ error: "timeout must be a whole number of milliseconds" }, 400);
        }
        let operation: string;
        try {
          operation = decodeURIComponent(opId);
        } catch {
          return json({ error: "invalid operation id" }, 400);
        }
        // agent-default (not a user rule): 2026-12-08 — longest a single wait request holds open.
        const timeout = Math.min(requested, 25_000);
        try {
          return json(await waitForAgent(agent, id, operation, timeout));
        } catch (error) {
          if (isTimeout(error)) {
            return json({ status: "running" }, 202);
          }
          throw error;
        }
      }
      if (request.method === "POST" && action === "settings") {
        const body = await readJsonObject(request);
        const offered = body["model"] !== undefined ? await modelsOf(control, owner) : [];
        const change = await readSettings(body, agentRecord.model, offered);
        if ("error" in change) {
          return json(change, 400);
        }
        await agent.configure(change);
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "name") {
        const { name } = await readJsonObject(request);
        if (typeof name !== "string" || name.trim() === "") {
          return json({ error: "name is required" }, 400);
        }
        await agent.rename(onOneLine(name));
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "seen") {
        const { through } = await readJsonObject(request);
        if (typeof through !== "number" || !Number.isSafeInteger(through) || through < 0) {
          return json(
            { error: "through is required: the newest entry seen, or 0 for unread" },
            400,
          );
        }
        await control.markSeen(owner, id, through);
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "pin") {
        const { pinned } = await readJsonObject(request);
        if (typeof pinned !== "boolean") {
          return json({ error: "pinned is required: true or false" }, 400);
        }
        await control.pinAgent(owner, id, pinned);
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "later") {
        const { until, pin = false, heldFor = 0 } = await readJsonObject(request);
        if (typeof heldFor !== "number" || !(heldFor >= 0)) {
          return json({ error: "heldFor is how many milliseconds ago it was asked" }, 400);
        }
        if (typeof pin !== "boolean" || (pin && until !== "news")) {
          return json({ error: 'pin is true or false, and true only until "news"' }, 400);
        }
        const at = Date.now() - heldFor;
        if (until === null || until === "news") {
          await control.putOffAgent(
            owner,
            id,
            until === null ? undefined : pin ? { at, pin } : { at },
          );
        } else if (typeof until === "number" && Number.isSafeInteger(until) && until > at) {
          await control.putOffAgent(owner, id, { at, until });
        } else {
          return json({ error: 'until is required: a time to come, "news", or null for now' }, 400);
        }
        return json({ ok: true });
      }
      if (action === "watches" && parts.length === 3) {
        if (request.method === "GET") {
          const [github, workers, runners] = await Promise.all([
            control.gitHubWatches(id),
            control.workerWatches(id),
            control.runnerWatches(id).catch((error: unknown) => {
              if (missingMethod(error, "runnerWatches")) {
                return [];
              }
              throw error;
            }),
          ]);
          return json([...github, ...workers, ...runners]);
        }
        if (request.method === "POST") {
          const { stop } = await readJsonObject(request);
          return typeof stop === "string"
            ? json({ stopped: await control.unwatch(id, stop) })
            : json({ error: "stop is required: the url of a watch" }, 400);
        }
      }
      if (action === "schedules" && parts.length === 3) {
        if (request.method === "GET") {
          return json(await agent.listSchedules());
        }
        if (request.method === "POST") {
          const { stop, run, pause, resume } = await readJsonObject(request);
          if (typeof stop === "string") {
            return json({ stopped: (await agent.unschedule(stop)).length });
          }
          if (typeof run === "string") {
            const status = await agent.runSchedule(run);
            return status === "started" || status === "restarted"
              ? json({ ok: true, status })
              : json(
                  {
                    error:
                      status === "ended"
                        ? "That schedule has ended."
                        : "That schedule is already running.",
                    reason: status,
                  },
                  409,
                );
          }
          const isDone =
            typeof pause === "string"
              ? await agent.pauseSchedule(pause, true)
              : typeof resume === "string"
                ? await agent.pauseSchedule(resume, false)
                : undefined;
          if (isDone === undefined) {
            const error = "stop, run, pause or resume is required: the id of a schedule";
            return json({ error }, 400);
          }
          return isDone
            ? json({ ok: true })
            : json({ error: "That schedule has ended.", reason: "ended" }, 409);
        }
      }
      if (
        env.PORTAL_DOMAIN !== "" &&
        request.method === "POST" &&
        action === "portals" &&
        parts.length === 3
      ) {
        const { open, close } = await readJsonObject(request);
        if (typeof open === "number" && isPort(open)) {
          const record = await control.agent(owner, id);
          const sessionId = principal.authMode === "session" ? principal.sessionId : undefined;
          const opened = await portalEntrance(record, open, undefined, env, owner, sessionId);
          return opened === undefined
            ? json({ error: "This portal is closed." }, 404)
            : json(opened);
        }
        return typeof close === "number" && isPort(close)
          ? json({ closed: await agent.closePortals(close) })
          : json({ error: "open or close is required: the port of a portal" }, 400);
      }
      if (request.method === "POST" && action === "skip") {
        if (agentRecord.archivedAt !== undefined) {
          return json({ error: QUESTION_CLOSED }, 409);
        }
        const { ids } = await readJsonObject(request);
        if (!Array.isArray(ids) || !ids.every((one) => typeof one === "string")) {
          return json({ error: "ids is required: the questions to close" }, 400);
        }
        await agent.skipAsks(ids);
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "compact") {
        return (await agent.compact())
          ? json({ ok: true })
          : json({ error: "This conversation is still too short to compact." }, 409);
      }
      if (request.method === "POST" && action === "abort") {
        const { onlyPending } = await readJsonObject(request, "optional");
        if (
          onlyPending !== undefined &&
          (!Array.isArray(onlyPending) || !onlyPending.every((id) => typeof id === "string"))
        ) {
          return json({ error: "Expected message IDs." }, 400);
        }
        return json({ aborted: true, withdrawn: await agent.abort(owner, onlyPending) });
      }
      if (request.method === "POST" && action === "retry") {
        return (await agent.retry())
          ? json({ ok: true })
          : json({ error: "There is nothing to try again." }, 409);
      }
      if (request.method === "POST" && action === "stop") {
        const { tree = false } = await readJsonObject(request, "optional");
        if (typeof tree !== "boolean") {
          return json({ error: "tree must be true or false" }, 400);
        }
        const plan = tree ? await control.archivePlan(owner, id) : undefined;
        const ids = plan?.members.map((member) => member.id) ?? [id];
        const namesById = new Map(plan?.members.map((member) => [member.id, member.name]));
        const results = await Promise.all(
          ids.map(async (targetId) => {
            const warning = await exports.Agent.getByName(targetId).stop(owner, owner, ids);
            return warning ? `${namesById.get(targetId) ?? targetId}: ${warning}` : undefined;
          }),
        );
        const warnings = results.filter((warning): warning is string => warning !== undefined);
        return json({
          stopped: ids,
          ends: plan?.ends,
          warnings: warnings.length ? warnings : undefined,
        });
      }
      if (request.method === "POST" && action === "archive") {
        const { stops, ends } = await readJsonObject(request, "optional");
        if (stops !== undefined && typeof stops !== "boolean") {
          return json({ error: "stops must be true or false" }, 400);
        }
        if (
          ends !== undefined &&
          (!Array.isArray(ends) || !ends.every((one) => typeof one === "string"))
        ) {
          return json({ error: "Expected a list of what would end." }, 400);
        }
        const changed = () =>
          json(
            { error: "A new schedule, watch or portal appeared. Check it before archiving." },
            409,
          );
        const stillBusy = (names: ReadonlyArray<string>) =>
          json(
            {
              error: `Couldn’t archive. Still working or waiting for approval: ${names.join(", ")}.`,
            },
            409,
          );
        const warnings: Array<string> = [];
        if (stops === true || ends !== undefined) {
          const plan = await control.archivePlan(owner, id);
          if (ends !== undefined && addedSince(ends, plan.ends)) {
            return changed();
          }
          const working = await Promise.all(
            plan.members.map(async (member) =>
              member.busy || (await exports.Agent.getByName(member.id).isWorking())
                ? member
                : undefined,
            ),
          );
          const active = working.filter(
            (member): member is (typeof plan.members)[number] => member !== undefined,
          );
          const [firstActive] = active;
          if (firstActive !== undefined) {
            if (stops !== true) {
              return stillBusy([firstActive.name]);
            }
            const ids = plan.members.map((member) => member.id);
            const stoppedWarnings = await Promise.all(
              active.map(async (member) => {
                const warning = await exports.Agent.getByName(member.id).stop(owner, owner, ids);
                return warning ? `${member.name}: ${warning}` : undefined;
              }),
            );
            for (const warning of stoppedWarnings) {
              if (warning !== undefined) {
                warnings.push(warning);
              }
            }
          }
        }
        const result = await control.archive(owner, id, ends);
        if (result.changed) {
          return changed();
        }
        return result.busy.length > 0
          ? stillBusy(result.busy)
          : json({ archived: result.archived, warnings });
      }
      if (request.method === "POST" && action === "restore") {
        const ids = await control.agentTree(owner, id);
        await control.restoreAgents(owner, ids);
        return json({ restored: ids });
      }
      if (request.method === "POST" && action === "checkpoint-sandbox") {
        return json(await agent.checkpointSandbox());
      }
      if (request.method === "POST" && action === "use-previous-backup") {
        try {
          return json({ workspace: await agent.usePreviousBackup() });
        } catch (error) {
          return json({ error: formatError(error) }, 409);
        }
      }
      if (request.method === "POST" && action === "stop-sandbox") {
        const warning = await agent.stopSandbox();
        return json({ ok: true, warning });
      }
      if (request.method === "GET" && action === "egress") {
        return await egressLog(control, owner, url, id);
      }
    }
    return json({ error: "not found" }, 404);
  } catch (error) {
    if (error === EXPECTED_OBJECT) {
      return json({ error: EXPECTED_OBJECT.message }, 400);
    }
    if (
      [E2B_NO_KEY, E2B_UNSUPPORTED, SAILBOX_NO_KEY, SAILBOX_UNSUPPORTED].includes(
        formatError(error),
      )
    ) {
      return json({ error: formatError(error) }, 400);
    }
    if (formatError(error) === NO_PARENT_AGENT) {
      return json({ error: NO_PARENT_AGENT }, 404);
    }
    if (formatError(error) === PROFILES_DISABLED) {
      return json({ error: PROFILES_DISABLED }, 412);
    }
    // Cloudflare records an answer of 500 without what was thrown, and counts every one as the same failure. Logged
    // as an error, each cause is a failure of its own there, with its stack.
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability raises a failure for each logged error.
    console.error(error);
    return json({ error: formatError(error) }, 500);
  }
}

// agent-default (not a user rule): 2026-12-26 — the longest query the sessions database takes.
const MAX_QUERY_CHARS = 20_000;

async function filesOf(
  body: JsonObject,
  control: {
    fileRefs(owner: string, ids: ReadonlyArray<string>): Promise<Array<FileRef> | undefined>;
  },
  owner: string,
): Promise<Array<FileRef> | undefined> {
  const { files = [] } = body;
  if (!Array.isArray(files) || !files.every((id) => typeof id === "string")) {
    return undefined;
  }
  return files.length === 0 ? [] : control.fileRefs(owner, files);
}

const EXPECTED_OBJECT = new Error("Expected a JSON object.");

async function readJsonObject(request: Request, body?: "optional"): Promise<JsonObject> {
  const text = await request.text();
  if (text === "" && body === "optional") {
    return {};
  }
  const value = tryParseJsonObject(text);
  if (value === undefined) {
    throw EXPECTED_OBJECT;
  }
  return value;
}

async function authenticate(request: Request, env: Env): Promise<AuthPrincipal | undefined> {
  const token = extractBearerToken(request.headers.get("authorization"));
  if (token === undefined) {
    return undefined;
  }
  if (
    env.API_TOKEN !== undefined &&
    env.API_TOKEN !== "" &&
    timingSafeEqualStrings(token, env.API_TOKEN)
  ) {
    return { owner: env.OWNER, role: "admin", authMode: "token" };
  }
  const resolved = await readAgain(async () => getDirectory().resolveToken(token));
  return resolved === undefined ? undefined : { ...resolved, authMode: "token" };
}

function isTimeout(error: unknown): boolean {
  return /timeout|aborted/i.test(formatError(error));
}

// agent-default (not a user rule): 2027-01-01 — when a page may ask again after GitHub turned a start away for now.
const AGAIN_IN_S = 30;

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { "cache-control": "no-store" } });
}

async function handleRunnerConnect(
  request: Request,
  env: Env,
  runnerId: string,
): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return json({ error: "websocket upgrade required" }, 426);
  }
  const token = extractBearerToken(request.headers.get("authorization"));
  if (token === undefined) {
    return json({ error: "unauthorised" }, 401);
  }
  const runnerAuth = await getDirectory().resolveRunnerToken(token);
  if (runnerAuth === undefined || runnerAuth.runnerId !== runnerId) {
    return json({ error: "unauthorised" }, 401);
  }
  const control = controlForOwner(runnerAuth.owner, env.OWNER);
  const record = await control.getRunner(runnerAuth.owner, runnerAuth.runnerId);
  if (record === undefined || record.revokedAt !== undefined) {
    return json({ error: "runner revoked" }, 403);
  }
  const runner = exports.Runner.getByName(runnerDoName(runnerAuth.owner, runnerAuth.runnerId));
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  headers.set("x-runner-owner", runnerAuth.owner);
  headers.set("x-runner-id", runnerAuth.runnerId);
  headers.set("x-runner-token-hash", await hashToken(token));
  return runner.fetch(new Request("https://runner.internal/connect", { headers }));
}

async function handleSlackEvents(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const rootControl = exports.Control.getByName("control");
  const [signingSecret, rawBody] = await Promise.all([
    rootControl.slackSigningSecret(env.OWNER),
    request.text(),
  ]);
  if (signingSecret === undefined) {
    return json({ error: "Slack signing secret not configured" }, 503);
  }
  const valid = await verifySlackSignature({
    signingSecret,
    timestamp: request.headers.get("x-slack-request-timestamp"),
    signature: request.headers.get("x-slack-signature"),
    rawBody,
  });
  if (!valid) {
    return json({ error: "invalid slack signature" }, 401);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return json({ error: "invalid json" }, 400);
  }
  const event = parseSlackEventPayload(parsed);
  if (event.kind === "challenge") {
    return json({ challenge: event.challenge });
  }
  if (event.kind !== "message") {
    return json({ ok: true });
  }
  const command = parseSlackCommand(event.text);
  const principal = await getDirectory().resolveSlackUser(event.user, {
    channel: event.channel,
    threadTs: event.threadTs,
    claim: !event.hasFiles && command.kind === "message",
  });
  if (principal !== undefined) {
    ctx.waitUntil(dispatchSlackMessage(principal.owner, env, event, command));
  }
  return json({ ok: true });
}

async function dispatchSlackMessage(
  owner: string,
  env: Env,
  event: Extract<ReturnType<typeof parseSlackEventPayload>, { kind: "message" }>,
  command: SlackCommand,
): Promise<void> {
  const defaultOwner = env.OWNER;
  const control = controlForOwner(owner, defaultOwner);
  const reply = (text: string, blocksJson?: string, call?: SlackCall) =>
    control
      .postSlackReply(owner, event.channel, event.threadTs, text, blocksJson, call)
      .catch(() => {});

  if (event.hasFiles) {
    await reply(
      "I can’t read files here. Send the message and files on the page instead. Nothing was sent to an agent.",
    );
    return;
  }
  if ((command.kind === "fleet" || command.kind === "approvals") && !event.isDm) {
    await reply("Send that command in a direct message to see your list privately.");
    return;
  }
  if (command.kind === "unknown") {
    await reply(
      "Unknown command. Try `!ls`, `!status`, `!approvals`, `!stop`, `!steer text` or `!queue text`.",
    );
    return;
  }
  if (command.kind === "fleet") {
    await reply(await readFleet(control, owner));
    return;
  }

  if (command.kind === "approvals") {
    const pending = await control.approvals(true);
    if (pending.length === 0) {
      await reply("No pending approvals.");
      return;
    }
    const items = pending.slice(0, 10);
    const prepared = await Promise.all(
      items.map(async (item) => {
        const [agent, writers] = await Promise.all([
          control.agent(owner, item.agentId),
          control.slackApprovalWriters(item),
        ]);
        const blocks = buildApprovalBlocks({
          writers,
          agentName: agent?.name ?? item.agentId,
          agentId: item.agentId,
          taskId: item.taskId,
          view: viewOf(item),
          key: item.key,
          url: agentPage({
            domain: env.DOMAIN,
            isPrimary: owner === defaultOwner,
            agentId: item.agentId,
          }),
        });
        return { item, blocks };
      }),
    );
    for (const { item, blocks } of prepared) {
      await reply(slackEscape(viewOf(item).title), JSON.stringify(blocks), {
        agentId: item.agentId,
        taskId: item.taskId,
        key: item.key,
      });
    }
    return;
  }

  const thread = await control.slackThread(event.channel, event.threadTs);
  if (thread && "job" in thread) {
    await reply(
      "This is a job alert. No agent received your reply. To start a task, send a new direct message outside this thread.",
    );
    return;
  }
  const boundAgentId = thread?.agentId;
  if (command.kind === "status") {
    if (boundAgentId === undefined) {
      await reply("No agent is bound to this thread yet.");
      return;
    }
    const bound = await control.agent(owner, boundAgentId);
    await reply(
      bound === undefined
        ? "This thread's agent is gone."
        : `*${slackEscape(bound.name)}*${bound.archivedAt === undefined ? "" : " (archived)"}\n${slackEscape(moveLine(moveOf(bound)))}`,
    );
    return;
  }

  if (command.kind === "stop") {
    if (boundAgentId === undefined) {
      await reply("No agent is bound to this thread yet.");
      return;
    }
    const ids = command.tree ? await control.agentTree(owner, boundAgentId) : [boundAgentId];
    await Promise.all(
      ids.map((targetId) => exports.Agent.getByName(targetId).stop("Slack", owner, ids)),
    );
    await reply(
      `Stopped ${ids.length} agent(s): ${ids.map((i) => `\`${i.slice(0, 8)}\``).join(", ")}`,
    );
    return;
  }

  const replyTo = { slack: { channel: event.channel, threadTs: event.threadTs } };
  const message = {
    id: `slack:${event.channel}:${event.messageTs}`,
    author: `slack:${event.user}`,
    text: command.text,
    steer: command.steer,
  };
  if (boundAgentId !== undefined) {
    await exports.Agent.getByName(boundAgentId).deliver({
      ...message,
      owner,
      requester: owner,
      source: "user",
      replyTo,
    });
    return;
  }

  const resolved = await resolveDefaultModel(control, owner);
  if (resolved === undefined) {
    await reply(NO_MODELS_CONFIGURED);
    return;
  }
  const { record, created } = await keepNew(defaultOwner, {
    owner,
    requester: owner,
    requestId: `slack:${event.channel}:${event.threadTs}`,
    name: automaticName(command.text),
    task: command.text,
    model: resolved.model,
  });
  await startAgent(record, replyTo, { message });
  await control.bindSlackThread(event.channel, event.threadTs, owner, record.id);
  if (created) {
    await reply(
      `Started agent \`${record.id.slice(0, 8)}\` (${record.model}). I'll reply here when done.`,
    );
  }
}

async function answerFromSlack(
  { userId, agentId, answer, responseUrl }: SlackAnswer,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const owner = (await getDirectory().resolveSlackUser(userId))?.owner;
  const agent =
    owner === undefined ? undefined : await controlForOwner(owner, env.OWNER).agent(owner, agentId);
  if (owner === undefined || agent === undefined) {
    return json({ ok: true });
  }
  let text = `You answered: ${answer.text}`;
  let isTaken = true;
  try {
    if (agent.archivedAt !== undefined) {
      throw new Error(QUESTION_CLOSED);
    }
    await exports.Agent.getByName(agentId).deliver({
      id: `slack:${answer.id}:${answer.text}`,
      owner,
      requester: owner,
      author: `slack:${userId}`,
      source: "user",
      text: "",
      answers: [answer],
      steer: true,
    });
  } catch (error) {
    text = `“${answer.text}” did not reach it: ${formatError(error)}`;
    isTaken = false;
  }
  if (responseUrl !== undefined) {
    ctx.waitUntil(
      slackRespondToInteraction({ responseUrl, text: slackEscape(text), isBeside: true }).catch(
        () => {},
      ),
    );
  }
  return json({ ok: isTaken }, isTaken ? 200 : 409);
}

async function handleSlackInteractions(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const rootControl = exports.Control.getByName("control");
  const [signingSecret, rawBody] = await Promise.all([
    rootControl.slackSigningSecret(env.OWNER),
    request.text(),
  ]);
  if (signingSecret === undefined) {
    return json({ error: "Slack signing secret not configured" }, 503);
  }
  const valid = await verifySlackSignature({
    signingSecret,
    timestamp: request.headers.get("x-slack-request-timestamp"),
    signature: request.headers.get("x-slack-signature"),
    rawBody,
  });
  if (!valid) {
    return json({ error: "invalid slack signature" }, 401);
  }
  const answer = parseSlackAnswer(rawBody);
  if (answer !== undefined) {
    return answerFromSlack(answer, env, ctx);
  }
  const action = parseSlackInteractionPayload(rawBody);
  if (action === undefined) {
    return json({ ok: true });
  }
  const principal = await getDirectory().resolveSlackUser(action.userId);
  if (principal === undefined) {
    return json({ ok: true });
  }
  const owner = principal.owner;
  const control = controlForOwner(owner, env.OWNER);
  const allow = action.action === "allow";
  try {
    const approval = await control.decide(
      action.key,
      allow,
      allow ? undefined : "Refused from Slack",
      action.of,
      action.userId,
    );
    if ("conflict" in approval) {
      throw new Error(approval.conflict);
    }
    const delivered = await deliverDecision(control, approval);
    if (typeof delivered !== "string") {
      throw new Error(delivered.conflict);
    }
    if (action.responseUrl !== undefined) {
      const [agentRecord, writers] = await Promise.all([
        control.agent(owner, approval.agentId),
        control.slackApprovalWriters(approval),
      ]);
      const resolvedBlocks = buildApprovalResolvedBlocks({
        writers,
        agentName: agentRecord?.name ?? approval.agentId,
        view: viewOf(approval),
        allow,
        actor: action.userId,
      });
      ctx.waitUntil(
        slackRespondToInteraction({
          responseUrl: action.responseUrl,
          text: `${allow ? "Approved" : "Declined"}: ${viewOf(approval).title}`,
          blocks: resolvedBlocks,
        }).catch(() => {}),
      );
    }
    return json({ ok: true, tool: approval.tool, allow, delivered });
  } catch (error: unknown) {
    const message = formatError(error);
    if (action.responseUrl !== undefined) {
      ctx.waitUntil(
        slackRespondToInteraction({
          responseUrl: action.responseUrl,
          text: slackEscape(`Could not apply decision: ${message}`),
          isBeside: true,
        }).catch(() => {}),
      );
    }
    return json({ ok: false, error: message }, 409);
  }
}
