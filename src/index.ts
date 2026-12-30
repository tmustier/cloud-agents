import { startAgent, startIdleAgent } from "./start-agent";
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
import { repoRefusal } from "./project";
import type { ProjectChange } from "./agent-projects";
import type { Project } from "./project";
import type { JsonObject } from "@earendil-works/pi-durable";
import { parseAppBatch } from "./app-events";
import { accessEmail, accessSettings, pagePrincipal, signedInUntil } from "./access";
import { DEFAULT_MODEL, DEFAULT_THINKING, modelsOf, parseModes, readSettings } from "./models";
import {
  controlNameForOwner,
  extractBearerToken,
  searchNameForOwner,
  timingSafeEqualStrings,
} from "./auth";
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
import { fileAnswer, noSuchPart, partOf, pictureAnswer } from "./downloads";
import { stillKey, stillOf } from "./stills";
import { routeToOwner } from "./webhook-routing";
import { proxiedModel, proxyModel } from "./model-proxy";
import { answerGitHub } from "./github-events";
import { answerJobs } from "./jobs-api";
import { automaticName } from "./outcome";
import { JOB_NAME } from "./job-spec";
import { readCustomProvider } from "./own-providers";
import { formatError, isJsonObject, parseCredential, parseJsonObject } from "./parse";
import { readFleet } from "./fleet";
import { isMessageSource } from "./protocol";
import type { AgentFiles, SentFile } from "./changes";
import { isPurpose } from "./keep-secret";
import { answerSecrets } from "./secrets-api";
import { parseGiven } from "./fill-ask";
import type { AgentRecord, FileRef, FirstMessage, MessageEnvelope } from "./protocol";
import {
  answerPortal,
  isPort,
  isPortalHost,
  notePage,
  portalEntrance,
  portalSettings,
} from "./portals";
import { parseTestCopy } from "./test-copy";
import { formatAgentTarget, parseAgentTarget, runnerDoName, networkRoute } from "./runner-protocol";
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
import { overdueAnswer, settingsPage } from "./sign-in-page";
import { accessTo, forMember, mayCall, parseSharing } from "./sharing";
import type { AgentAccess } from "./sharing";
import { parseCostSettings } from "./cost-settings";
import { isCostSource } from "./cost-sources";
import { draftEdit, isDraftKey, isRevision, parseDraft } from "./drafts";
import type { DecidedApproval, SpawnAgentInput, SpawnAgentResult } from "./control";
import { parsePushDevice } from "./web-push";
import { compactTask } from "../clients/pi-roam/task-preview.ts";
import { matching } from "../clients/pi-roam/agent-groups.ts";
import { moveLine, moveOf } from "../clients/pi-roam/whose-move.ts";
import { isLivePage, livePageAnswer } from "./live-page";
import { parseTileRequest, tileAnswer } from "./tiles";
import { MOST_UPLOADED, tooLargeToSend } from "./upload-limit";
import { withBoot, webRefusal, webRequest, assetAnswer } from "./web";
import type { WebRequest } from "./web";
import type { ApprovalRecord } from "./approvals";
import { REVISION } from "./revision";
import { readTimelineCursor } from "./timeline-view";

export { Agent } from "./agent";
export { Control } from "./control";
export { Directory } from "./directory";
export { Egress } from "./egress";
export { Job } from "./job";
export { JobEgress } from "./job-egress";
export { Runner } from "./runner";
export { Sessions } from "./sessions-db";
export { Speech } from "./speech";

const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function controlForOwner(owner: string, defaultOwner: string) {
  return exports.Control.getByName(controlNameForOwner(owner, defaultOwner));
}

/** Which build an object runs. One still on the code from before a deploy has no such method yet. */
function revisionOf(object: { revision(): Promise<string> }): Promise<string> {
  return object.revision().catch((error: unknown) => `unknown: ${formatError(error)}`);
}

function getDirectory() {
  return exports.Directory.getByName("directory");
}

/** Keeps a new agent that no other agent started, shared as its project says or else as the workspace does. */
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

/** Has `work` finish also when who asked for it is gone, as when a phone is locked. */
function toTheEnd<T>(work: Promise<T>): Promise<T> {
  waitUntil(work.catch(() => {}));
  return work;
}

/** What `say.ts` needs to reach `owner`'s threads. */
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
      askSorter(context, picked, async (provider) => control.credential(owner, provider)),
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
  /** Its owner's. */
  control: ReturnType<typeof controlForOwner>;
};

async function forRoute(
  control: ReachedAgent["control"],
  owner: string,
  id: string,
): Promise<RouteAgent | undefined> {
  try {
    return await control.agentForRoute(owner, id);
  } catch (error) {
    if (!missingMethod(error, "agentForRoute")) {
      throw error;
    }
    return control.agent(owner, id);
  }
}

/** Agent `id` for `person`: their own, or one another member shared with the workspace. */
async function reachAgent(
  person: string,
  id: string,
  defaultOwner: string,
): Promise<ReachedAgent | undefined> {
  const own = controlForOwner(person, defaultOwner);
  const record = await forRoute(own, person, id);
  if (record !== undefined) {
    return { record, access: "owner", control: own };
  }
  const shared = await Promise.all(
    (await getDirectory().sharers(person)).map(async (sharer) => {
      const control = controlForOwner(sharer, defaultOwner);
      const theirs = await forRoute(control, sharer, id);
      const access = theirs === undefined ? undefined : accessTo(theirs, person);
      return theirs === undefined || access === undefined
        ? undefined
        : { record: theirs, access, control };
    }),
  );
  return shared.find((reached) => reached !== undefined);
}

/**
 * HTTP API for the CLI, Slack front end, OAuth callbacks, and multi-user administration.
 * Authenticates the bootstrap admin `API_TOKEN` or any active per-user bearer token from Directory.
 */
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (isPortalHost(url.hostname, env.PORTAL_DOMAIN)) {
      return answerPortal(request, await portalSettings(env), ({ agent }, asked) =>
        exports.Agent.getByName(agent).fetch(asked),
      );
    }
    // OAuth providers redirect here; Directory routes the state parameter to the initiating owner's Control DO.
    if (url.pathname === "/connectors/callback") {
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
        runnerId = decodeURIComponent(runnerConnectMatch[1]);
      } catch {
        return json({ error: "invalid runner id" }, 400);
      }
      return handleRunnerConnect(request, env, runnerId);
    }
    const web = webRequest(url, env.PORTAL_DOMAIN !== "");
    if (web !== undefined) {
      return serveWeb(request, env, web);
    }
    const principal = await authenticate(request, env);
    if (principal === undefined) {
      return json({ error: "unauthorised" }, 401);
    }
    return answerApi(request, url, principal, env, undefined);
  },
} satisfies ExportedHandler<Env>;

/** The browser's page and its calls, for the person Cloudflare Access signed in or a holder of an API token. */
async function serveWeb(request: Request, env: Env, web: WebRequest): Promise<Response> {
  const principal = (await authenticate(request, env)) ?? (await signedIn(request, env));
  if (principal === undefined) {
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
    const opened = await portalEntrance(agent, web.place.port, web.path, env);
    return opened === undefined
      ? notePage(
          404,
          env.PORTAL_DOMAIN
            ? "There’s no portal open here for this account."
            : "Portals aren’t set up here.",
          { label: "All agents", href: "/" },
        )
      : new Response(null, {
          status: 303,
          headers: { location: opened.url, "cache-control": "no-store" },
        });
  }
  const isOpened =
    web.kind === "page" &&
    request.method === "GET" &&
    request.headers.get("sec-fetch-mode") === "navigate";
  const boot = isOpened ? bootFor(web.chatId, principal, env) : undefined;
  const answer = assetAnswer(
    await env.ASSETS.fetch(request),
    web.kind,
    new URL(request.url).pathname,
    env.PORTAL_DOMAIN,
  );
  return boot === undefined ? answer : withBoot(answer, boot);
}

// agent-default (not a user rule): 2026-12-27 — a page never waits longer than this for the initial state it brings.
const LIST_MS = 1000;

async function deliverDecision(
  control: ReturnType<typeof controlForOwner>,
  { agentId, taskId, key, decision: { allow, reason } }: DecidedApproval,
) {
  const result = await exports.Agent.getByName(agentId).decide(taskId, key, allow, reason);
  if (result === "closed" || result === "not_found") {
    if (await control.closeUndelivered(agentId, taskId, key)) {
      return "duplicate";
    }
    return { conflict: "This call ended before the decision reached it." };
  }
  if (result !== "delivered" && result !== "duplicate") {
    throw new Error("The agent could not take this decision.");
  }
  return result;
}

function formatApprovals(rows: ReadonlyArray<ApprovalRecord>) {
  return rows.map(({ argumentsJson, draftJson, ...rest }) => ({
    ...rest,
    arguments: parseJsonObject(argumentsJson),
    ...(draftJson !== undefined && { draft: parseJsonObject(draftJson) }),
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

/** Searches what was said, putting the owner's own threads before those of the agents they started. */
async function searchThreads(
  control: ReturnType<typeof controlForOwner>,
  owner: string,
  query: string,
  mayCorrect: boolean,
): Promise<Search> {
  const index = exports.Directory.getByName(searchNameForOwner(owner));
  try {
    return await index.searchThreads(query, await control.threadIds(owner), mayCorrect);
  } catch (error) {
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
    agents: batches.flatMap((batch) =>
      batch.agents.flatMap((record) => {
        const access = accessTo(record, owner);
        return access === undefined || access === "owner" ? [] : [forMember(record, access)];
      }),
    ),
    cursors: batches.map((batch) => batch.cursor),
    removed: batches.flatMap((batch) => batch.removed),
    replace,
  };
}

/** Initial agents, approvals, models, workspace and (when opening `/a/:id`) chat snapshot for first paint. */
async function bootFor(
  chatId: string | undefined,
  principal: AuthPrincipal,
  env: Env,
): Promise<string | undefined> {
  const { owner, role } = principal;
  const load = async (): Promise<string> => {
    const [boot, info] = await Promise.all([
      controlForOwner(owner, env.OWNER).pageBoot(owner, true),
      getDirectory().pageInfo(owner),
    ]);
    const shared = await sharedWith(owner, info.sharers, env.OWNER);
    const agents = [...boot.agents, ...shared.agents.map(compactTask)];
    const snapshot =
      chatId !== undefined && agents.some((agent) => agent.id === chatId)
        ? await exports.Agent.getByName(chatId)
            .timelineSnapshot()
            .catch(() => undefined)
        : undefined;
    return JSON.stringify({
      agents,
      ...(boot.cursor !== undefined && { cursor: [boot.cursor, ...shared.cursors].join(",") }),
      approvals: formatApprovals(boot.approvals),
      models: boot.models,
      workspace: {
        me: { owner, role, recordsUse: info.recordsUse },
        sharing: info.sharing,
        members: visibleMembers(info.members, role, env.OWNER),
      },
      ...(chatId !== undefined && snapshot !== undefined && { chat: { id: chatId, snapshot } }),
    });
  };
  return Promise.race([load(), scheduler.wait(LIST_MS).then(() => undefined)]).catch(
    () => undefined,
  );
}

/** Where a browser gets in without the page's login: a sign-in may end in another one, as from an iPhone's home screen. */
const publicOrigin = (url: URL, env: Env): string =>
  env.WORKER_ORIGIN === "" ? url.origin : env.WORKER_ORIGIN;

async function signedIn(request: Request, env: Env): Promise<AuthPrincipal | undefined> {
  const settings = accessSettings({
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    audience: env.ACCESS_AUD,
    emails: env.ACCESS_EMAILS,
  });
  const email = settings === undefined ? undefined : await accessEmail(request, settings);
  return settings === undefined || email === undefined
    ? undefined
    : pagePrincipal(email, await getDirectory().userByEmail(email), settings, env.OWNER);
}

async function answerApi(
  request: Request,
  url: URL,
  principal: AuthPrincipal,
  env: Env,
  askedIn: SpawnAgentInput["startedIn"],
): Promise<Response> {
  const parts = url.pathname.split("/").filter(Boolean);
  const owner = principal.owner;
  const isAdmin = principal.role === "admin";
  const control = controlForOwner(owner, env.OWNER);
  const directory = getDirectory();
  try {
    if (parts[0] === "tiles" && request.method === "GET") {
      const tile = parseTileRequest(parts);
      if (tile === undefined) {
        return json({ error: "invalid tile coordinates" }, 400);
      }
      return await tileAnswer(tile, {
        lightUrl: env.MAP_TILE_LIGHT_URL,
        darkUrl: env.MAP_TILE_DARK_URL,
      });
    }
    if (url.pathname === "/voice/call" && request.method === "POST") {
      const offer = await readOptionalJsonObject(request);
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
      return await dictate(request, async (audio) => {
        const result = await ai.run("@cf/openai/whisper-large-v3-turbo", {
          audio,
          vad_filter: true,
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
      return json({
        owner,
        role: principal.role,
        displayName: user?.displayName ?? owner,
        email: user?.email ?? null,
        slackUserId: user?.slackUserId ?? null,
        ...(env.MAP_TILE_ATTRIBUTION !== "" && { mapTileAttribution: env.MAP_TILE_ATTRIBUTION }),
      });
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
      if (typeof body["name"] === "string") {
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
      if (typeof body["repo"] === "string" && body["repo"].trim() !== "") {
        const opened = await control.openProject(body["repo"]);
        if ("error" in opened) {
          return json({ error: opened.error }, 400);
        }
        change.repo = opened.project.repo;
      } else if (body["repo"] !== undefined) {
        change.repo = null;
      }
      if (change.sharing !== undefined && change.sharing !== null && change.sharing !== "private") {
        await directory.addSharer(owner);
      }
      if (id === undefined) {
        const { name, repo, sharing } = change;
        const added = await control.addProject({
          name: name ?? "",
          ...(typeof repo === "string" && { repo }),
          ...(typeof sharing === "string" && { sharing }),
        });
        return "error" in added ? json(added, 400) : json(added, 201);
      }
      const changed = await control.changeProject(id, change);
      if (changed === undefined) {
        return json({ error: "no such project" }, 404);
      }
      return "error" in changed
        ? json(changed, 400)
        : json({ ...changed.project, changedAgents: changed.agents });
    }
    if (parts[0] === "workspace" && parts.length === 1) {
      if (request.method === "PUT") {
        if (!isAdmin) {
          return json({ error: "admin role required" }, 403);
        }
        const sharing = parseSharing((await readJsonObject(request))?.["sharing"]);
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
        const isOn = (await readJsonObject(request))?.["on"];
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
        const body = await readJsonObject(request);
        if (body === undefined || typeof body["owner"] !== "string") {
          return json({ error: "owner is required" }, 400);
        }
        const role =
          body["role"] === "admin" ? "admin" : body["role"] === "member" ? "member" : undefined;
        const input: Parameters<typeof directory.upsertUser>[0] = { owner: body["owner"] };
        if (body["keepDisabled"] === true) {
          input.keepDisabled = true;
        }
        if (typeof body["displayName"] === "string") {
          input.displayName = body["displayName"];
        }
        if (typeof body["email"] === "string") {
          input.email = body["email"];
        }
        if (typeof body["slackUserId"] === "string") {
          input.slackUserId = body["slackUserId"];
        }
        if (role !== undefined) {
          input.role = role;
        }
        try {
          return json(await directory.upsertUser(input), 201);
        } catch (error) {
          return json({ error: formatError(error) }, 400);
        }
      }
      const targetOwner = parts[1];
      if (request.method === "DELETE" && parts.length === 2 && targetOwner !== undefined) {
        if (targetOwner === env.OWNER) {
          return json({ error: "Cannot disable the primary deployment owner" }, 400);
        }
        return json(await directory.disableUser(targetOwner));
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
        const body = await readOptionalJsonObject(request);
        const targetOwner =
          typeof body["owner"] === "string" && body["owner"].trim() !== ""
            ? body["owner"].trim().toLowerCase()
            : owner;
        if (targetOwner !== owner && !isAdmin) {
          return json({ error: "admin role required to create tokens for another user" }, 403);
        }
        const label = typeof body["label"] === "string" ? body["label"] : "cli";
        return json(await directory.createToken(targetOwner, label), 201);
      }
      const tokenId = parts[1];
      if (request.method === "DELETE" && parts.length === 2 && tokenId !== undefined) {
        return json(await directory.revokeToken(tokenId, owner, isAdmin));
      }
    }
    if (parts[0] === "instructions" && parts.length === 1) {
      if (request.method === "GET") {
        return json(await control.instructions(owner));
      }
      if (request.method === "PUT") {
        const text = (await readJsonObject(request))?.["text"];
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
    if (parts[0] === "credentials") {
      if (request.method === "GET" && parts.length === 1) {
        return json(await control.credentialInfo(owner));
      }
      const provider = parts[1];
      if (request.method === "PUT" && parts.length === 2 && provider !== undefined) {
        const credential = parseCredential(await request.json());
        if (credential === undefined) {
          return json({ error: "invalid credential" }, 400);
        }
        try {
          await control.putCredential(owner, provider, credential);
        } catch (error) {
          return json({ error: formatError(error) }, 400);
        }
        return json({ ok: true });
      }
      if (request.method === "DELETE" && parts.length === 2 && provider !== undefined) {
        await control.deleteCredential(owner, provider);
        return json({ ok: true });
      }
    }
    if (parts[0] === "providers") {
      const id = parts[1];
      if (request.method === "POST" && parts.length === 1) {
        const body = await readOptionalJsonObject(request);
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
        const body = await readOptionalJsonObject(request);
        if (typeof body["provider"] !== "string") {
          return json({ error: "provider is required" }, 400);
        }
        const method = typeof body["method"] === "string" ? body["method"] : undefined;
        return json(await control.startLogin(owner, body["provider"], method), 201);
      }
      if (parts.length === 2 && loginId !== undefined) {
        if (request.method === "DELETE") {
          return json({ cancelled: await control.cancelLogin(owner, loginId) });
        }
        const { answer } = request.method === "POST" ? await readOptionalJsonObject(request) : {};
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
      const copy = parseTestCopy(copyName, await request.json());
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
        if (change === undefined) {
          return json({ error: "expected a JSON object" }, 400);
        }
        const kept = await control.changeDetails(change);
        return "error" in kept ? json(kept, 400) : json(kept.details);
      }
    }
    if (parts[0] === "secrets") {
      return await answerSecrets(request, url, control);
    }
    if (parts[0] === "connectors") {
      if (request.method === "GET" && parts.length === 1) {
        const rows = await control.connectorStatus();
        for (const row of rows) {
          if (row.authUrl !== undefined) {
            try {
              const state = new URL(row.authUrl).searchParams.get("state");
              if (state !== null && state !== "") {
                await directory.registerOAuthState(state, owner);
              }
            } catch {
              // Ignore malformed authUrl.
            }
          }
        }
        return json(rows);
      }
      if (request.method === "GET" && parts[1] === "directory") {
        return json(serviceDirectory());
      }
      if (request.method === "GET" && parts[1] === "tools") {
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
          const body = await request.json();
          const known = await control.connector(connectorId);
          added =
            known !== undefined && isJsonObject(body) && Object.keys(body).join() === "access"
              ? withAccess(known, body["access"])
              : parseAddedConnector(connectorId, body);
        } catch (error) {
          return json({ error: formatError(error) }, 400);
        }
        await control.addConnector(added);
        return json(added);
      }
      if (request.method === "POST" && parts.length === 2 && connectorId !== undefined) {
        const body = await readOptionalJsonObject(request);
        const key = typeof body["key"] === "string" ? body["key"] : undefined;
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
        if (result.authUrl !== undefined) {
          try {
            const state = new URL(result.authUrl).searchParams.get("state");
            if (state !== null && state !== "") {
              await directory.registerOAuthState(state, owner);
            }
          } catch {
            // Ignore malformed authUrl; Control validates state on callback regardless.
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
          const body = await readOptionalJsonObject(request);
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
        const { agent, for: purpose, returns } = await readOptionalJsonObject(request);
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
          signedInUntil(request),
          body["isQuiet"] !== true,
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
      });
    }
    if (parts[0] === "approvals") {
      if (request.method === "GET" && parts.length === 1) {
        const rows = await control.approvals(url.searchParams.get("all") !== "1");
        return json(formatApprovals(rows));
      }
      const keyPrefix = parts[1];
      if (request.method === "POST" && parts.length === 2 && keyPrefix !== undefined) {
        const body = await readJsonObject(request);
        if (body === undefined || typeof body["allow"] !== "boolean") {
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
      return json({
        default: { model: DEFAULT_MODEL, thinking: DEFAULT_THINKING },
        models: await modelsOf(control, owner),
      });
    }
    if (parts[0] === "limits" && request.method === "GET" && parts.length === 1) {
      return json(await control.planLimits(owner));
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
    if (parts[0] === "cost-settings" && request.method === "PUT" && parts.length === 1) {
      const settings = parseCostSettings(await readOptionalJsonObject(request));
      if (settings === undefined) {
        return json({ error: "alerts or sleep is missing or not as expected" }, 400);
      }
      await control.setCostSettings(settings);
      return json({ ok: true });
    }
    if (parts[0] === "cost-projects" && request.method === "PUT" && parts.length === 1) {
      const { source, project } = await readOptionalJsonObject(request);
      if (!isCostSource(source) || (project !== null && typeof project !== "string")) {
        return json({ error: "source must be one of a bill, project an id or null" }, 400);
      }
      return (await control.setCostProject(source, project ?? undefined))
        ? json({ ok: true })
        : json({ error: "no such project" }, 404);
    }
    if (parts[0] === "plan-prices" && request.method === "PUT" && parts.length === 2) {
      const monthly = parsePrice((await readOptionalJsonObject(request))["monthly"]);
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
      const shared = async () =>
        (await sharedWith(owner, await directory.sharers(owner), env.OWNER)).agents;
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
      parts[0] === "sessions" &&
      parts[1] === "sql" &&
      parts.length === 2 &&
      request.method === "POST"
    ) {
      const body: unknown = await request.json().catch(() => undefined);
      const query = isJsonObject(body) && typeof body["query"] === "string" ? body["query"] : "";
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
      return json(await control.repositories());
    }
    if (parts[0] === "setups") {
      const [, account, name] = parts;
      if (request.method === "GET" && parts.length === 1) {
        return json(await control.projectSnapshots());
      }
      if (request.method === "DELETE" && parts.length === 3) {
        return json({ forgotten: await control.forgetProjectSnapshots(`${account}/${name}`) });
      }
    }
    if (parts[0] === "files") {
      const ofAgent = url.searchParams.get("agent");
      const reached = ofAgent === null ? undefined : await reachAgent(owner, ofAgent, env.OWNER);
      if (ofAgent !== null && reached === undefined) {
        return json({ error: "no such agent" }, 404);
      }
      if (request.method === "POST" && parts.length === 1) {
        if (reached !== undefined && !mayCall(reached.access, "POST", "messages")) {
          return json({ error: "its owner shared this agent to read only" }, 403);
        }
        return await uploadFile(request, url, { owner, to: reached?.record }, env);
      }
      if (request.method === "GET" && parts.length === 1) {
        const agentId = url.searchParams.get("agentId") ?? undefined;
        return json(await control.listFiles(owner, agentId));
      }
      const fileId = parts[1];
      if (request.method === "GET" && parts.length === 2 && fileId !== undefined) {
        const meta =
          reached === undefined || reached.access === "owner"
            ? await control.getFile(owner, fileId)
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
          const still = await stillOf(env, meta);
          return still === undefined
            ? json({ error: "no still of this file" }, 404)
            : pictureAnswer(still, "image/jpeg");
        }
        const part = partOf(request.headers.get("range"), meta.size);
        if (part === "none") {
          return noSuchPart(meta.size);
        }
        const object = await env.FILES.get(meta.r2Key, part === undefined ? {} : { range: part });
        if (object === null) {
          return json({ error: "file missing from storage" }, 404);
        }
        return fileAnswer(object.body, meta, part);
      }
      if (request.method === "DELETE" && parts.length === 2 && fileId !== undefined) {
        const removed = await control.deleteFile(owner, fileId);
        if (removed === undefined) {
          return json({ error: "no such file" }, 404);
        }
        await env.FILES.delete([removed.r2Key, stillKey(removed.r2Key)]);
        return json({ deleted: removed.id });
      }
    }
    if (parts[0] === "egress" && request.method === "GET" && parts.length === 1) {
      const agentId = url.searchParams.get("agentId") ?? undefined;
      const limit = Number(url.searchParams.get("limit") ?? 100);
      return json(await control.listEgress(owner, agentId, Number.isFinite(limit) ? limit : 100));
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
      return await answerJobs(request, url, owner, control);
    }
    if (url.pathname === "/sandbox-provider/trial" && request.method === "PUT") {
      const until = (await readJsonObject(request))?.["until"];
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
        const provider = (await readJsonObject(request))?.["provider"];
        if (!isSandboxProvider(provider)) {
          return json({ error: "provider must be cloudflare, e2b or sailbox" }, 400);
        }
        const settings = await control.setSandboxProvider(provider);
        return json(settings, "error" in settings ? 400 : 200);
      }
    }
    if (parts[0] === "profiles") {
      if (request.method === "GET" && parts.length === 1) {
        return json(await control.profiles());
      }
      if (request.method === "POST" && parts.length === 1) {
        const name = profileName((await readJsonObject(request))?.["name"]);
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
        if (body === undefined || typeof body["id"] !== "string" || body["id"].trim() === "") {
          return json({ error: "id is required" }, 400);
        }
        const name = typeof body["name"] === "string" ? body["name"] : undefined;
        const defaultCwd = typeof body["defaultCwd"] === "string" ? body["defaultCwd"] : undefined;
        return json(await control.registerRunner(owner, body["id"], name, defaultCwd), 201);
      }
      const runnerId = parts[1];
      if (request.method === "DELETE" && parts.length === 2 && runnerId !== undefined) {
        return json(await control.revokeRunner(owner, runnerId));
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
      // A session may show an agent that was started elsewhere; otherwise it has one of its own.
      const adopted = url.searchParams.get("agent");
      if (adopted !== null && !SESSION_ID.test(adopted)) {
        return json({ error: "an agent id is required" }, 400);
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
      const idle = url.searchParams.get("idle");
      if (idle !== null && !/^\d{1,15}$/.test(idle)) {
        return json({ error: "idle is a number of milliseconds" }, 400);
      }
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
    if (parts[0] === "said" && request.method === "POST") {
      const threads = threadsOf(owner, env.OWNER, askedIn);
      const [, key, at] = parts;
      const body = await readJsonObject(request);
      if (key !== undefined && at !== undefined && parts.length === 3) {
        const goal = parseGoal(body?.["to"]);
        const from = body?.["from"];
        if (goal === undefined) {
          return json({ error: "to is required: a thread's id, or new, or none" }, 400);
        }
        const moved = await toTheEnd(
          sendElsewhere(
            key,
            Number(at),
            goal,
            typeof from === "string" ? from : undefined,
            threads,
          ),
        );
        return moved === undefined
          ? json({ error: "That was too long ago to change here." }, 404)
          : json(moved);
      }
      const text = body?.["text"];
      const said = body?.["key"];
      if (body === undefined || typeof text !== "string" || typeof said !== "string") {
        return json({ error: "key and text are required" }, 400);
      }
      const files = await filesOf(body, control, owner);
      if (files === undefined) {
        return json({ error: "no such file" }, 400);
      }
      if (text.trim() === "" && files.length === 0) {
        return json({ error: "text is required" }, 400);
      }
      const model = typeof body["model"] === "string" ? body["model"] : DEFAULT_MODEL;
      const modes = parseModes(model, body["thinking"], body["speed"]);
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
        if (body === undefined) {
          return json({ error: "task is required" }, 400);
        }
        const task =
          typeof body["task"] === "string" && body["task"].trim() ? body["task"] : undefined;
        const spawnInput: Parameters<typeof control.spawnAgent>[0] = {
          owner,
          requester:
            typeof body["requester"] === "string" && body["requester"] !== ""
              ? body["requester"]
              : owner,
          name:
            typeof body["name"] === "string" && body["name"] !== ""
              ? body["name"]
              : task === undefined
                ? PI_SESSION_NAME
                : automaticName(task),
          task: task ?? PI_SESSION_NAME,
          model: typeof body["model"] === "string" ? body["model"] : DEFAULT_MODEL,
          ...(askedIn !== undefined && { startedIn: askedIn }),
        };
        if (body["sandboxProvider"] !== undefined) {
          if (!isSandboxProvider(body["sandboxProvider"])) {
            return json({ error: "sandboxProvider must be cloudflare, e2b or sailbox" }, 400);
          }
          spawnInput.sandboxProvider = body["sandboxProvider"];
        }
        if (typeof body["parentId"] === "string" && body["parentId"] !== "") {
          spawnInput.parentId = body["parentId"];
        }
        if (typeof body["requestId"] === "string" && body["requestId"] !== "") {
          spawnInput.requestId = body["requestId"];
        }
        if (typeof body["target"] === "string" && body["target"].trim() !== "") {
          try {
            const parsedTarget = parseAgentTarget(body["target"]);
            if (parsedTarget.kind === "runner") {
              const runner = await control.getRunner(owner, parsedTarget.runnerId);
              if (runner === undefined || runner.revokedAt !== undefined) {
                return json({ error: `no active runner ${parsedTarget.runnerId}` }, 404);
              }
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
        if (body["profile"] !== undefined) {
          const name = profileName(body["profile"]);
          const selected = name && !runner ? await control.profile(name) : undefined;
          if (!selected) {
            return json({ error: "Choose an existing profile for a sandbox" }, 400);
          }
          spawnInput.profile = selected;
        }
        let project: Project | undefined;
        const into =
          typeof body["project"] === "string" ? await control.project(body["project"]) : undefined;
        if (body["project"] !== undefined && into === undefined) {
          return json({ error: "no such project" }, 400);
        }
        if (into !== undefined) {
          spawnInput.project = into.id;
        }
        const repo = typeof body["repo"] === "string" ? body["repo"].trim() : (into?.repo ?? "");
        if (repo !== "") {
          const refusal = repoRefusal(spawnInput.target);
          if (refusal !== undefined) {
            return json({ error: refusal }, 400);
          }
          const opened = await control.openProject(repo);
          if ("error" in opened) {
            return json({ error: opened.error }, 400);
          }
          project = opened.project;
          spawnInput.repo = project.repo;
        }
        const sharing = parseSharing(body["sharing"]);
        if (sharing !== undefined) {
          spawnInput.sharing = sharing;
        }
        if (task === undefined) {
          if (project === undefined) {
            return json({ error: "task is required" }, 400);
          }
          // A Pi session gives it its first message, which also names it.
          const { record, created, usesSandboxSettings } = await keepNew(env.OWNER, {
            ...spawnInput,
            status: "idle",
          });
          await startIdleAgent(record, project, usesSandboxSettings);
          return json(record, created ? 201 : 200);
        }
        const files = await filesOf(body, control, owner);
        if (files === undefined) {
          return json({ error: "no such file" }, 400);
        }
        const first: FirstMessage = {};
        if (project !== undefined) {
          first.project = project;
        }
        if (files.length > 0) {
          first.files = files;
        }
        const modes = parseModes(spawnInput.model, body["thinking"], body["speed"]);
        if ("error" in modes) {
          return json(modes, 400);
        }
        Object.assign(first, modes);
        const { record, created, usesSandboxSettings } = await keepNew(env.OWNER, spawnInput);
        await control.bindFiles(
          owner,
          files.map((file) => file.id),
          record.id,
        );
        first.usesSandboxSettings = usesSandboxSettings;
        const { operationId } = await startAgent(record, undefined, first);
        if (body["sendsDraft"] === true) {
          const revision = body["draftRevision"];
          if (revision === undefined || isRevision(revision)) {
            await control.dropDraft("new", revision);
          }
        }
        return json({ ...record, operationId }, created ? 201 : 200);
      }
      const id = parts[1];
      const reached = id === undefined ? undefined : await reachAgent(owner, id, env.OWNER);
      if (id === undefined || reached === undefined) {
        return json({ error: "no such agent" }, 404);
      }
      const agentRecord = reached.record;
      const action = parts[2];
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
          given = parseGiven(await readOptionalJsonObject(request));
        } catch (error) {
          return json({ error: formatError(error) }, 400);
        }
        try {
          await control.giveOnce(id, given);
        } catch (error) {
          const why = formatError(error);
          return json(
            {
              error: `Nothing was handed over: ${why}. After an update, try again in a few minutes.`,
            },
            503,
          );
        }
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "sharing") {
        const sharing = parseSharing((await readOptionalJsonObject(request))["sharing"]);
        if (sharing === undefined) {
          return json({ error: "sharing is required: private, view or prompt" }, 400);
        }
        if (sharing !== "private") {
          await directory.addSharer(owner);
        }
        return json({ sharing, agents: await control.shareAgentTree(owner, id, sharing) });
      }
      if (request.method === "POST" && action === "project") {
        const to = (await readOptionalJsonObject(request))["project"];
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
          const raw = (await readJsonObject(request))?.["profile"];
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
          const route = networkRoute((await readJsonObject(request))?.["route"]);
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
          pendingApprovals: agentRecord.pendingApprovals,
          needsYou: agentRecord.needsYou,
          archivedAt: agentRecord.archivedAt,
        });
      }
      if (request.method === "GET" && action === "transcript") {
        return json(await agent.transcript());
      }
      if (request.method === "GET" && action === "stream") {
        const cursor = readTimelineCursor(url.searchParams);
        return new Response(
          await agent.timelineStream(url.searchParams.get("deltas") === "1", cursor),
          {
            headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
          },
        );
      }
      if (request.method === "GET" && action === "snapshot") {
        return json(await agent.timelineSnapshot(readTimelineCursor(url.searchParams)));
      }
      if (request.method === "GET" && action === "since-asked") {
        return json(await agent.sinceAsked());
      }
      if (request.method === "GET" && (action === "terminal" || action === "machine")) {
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          return json({ error: "websocket upgrade required" }, 426);
        }
        return await agent.fetch(
          new Request(`https://agent.internal/${action}${url.search}`, {
            headers: { upgrade: "websocket" },
          }),
        );
      }
      if (action === "voice") {
        if (request.method === "POST" && parts[3] === undefined) {
          if (
            reached.access !== "owner" &&
            (await reached.control
              .isPersonalPlanModel(agentRecord.owner, agentRecord.model)
              .catch((error: unknown) => {
                if (missingMethod(error, "isPersonalPlanModel")) {
                  return false;
                }
                throw error;
              }))
          ) {
            return json(
              {
                error:
                  "Shared voice is disabled for agents using a personal subscription; switch to an API-key model first.",
              },
              403,
            );
          }
          const body = await readJsonObject(request);
          if (body === undefined || typeof body["active"] !== "boolean") {
            return json({ error: "active boolean is required" }, 400);
          }
          const language = parseVoiceLanguage(body["language"]);
          await agent.setVoiceMode(body["active"], language);
          return json({ ok: true });
        }
        if (request.method === "GET" && parts[3] === "room") {
          if (
            reached.access !== "owner" &&
            (await reached.control
              .isPersonalPlanModel(agentRecord.owner, agentRecord.model)
              .catch((error: unknown) => {
                if (missingMethod(error, "isPersonalPlanModel")) {
                  return false;
                }
                throw error;
              }))
          ) {
            return json(
              {
                error:
                  "Shared voice is disabled for agents using a personal subscription; switch to an API-key model first.",
              },
              403,
            );
          }
          if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
            return json({ error: "websocket upgrade required" }, 426);
          }
          const user = await directory.user(owner);
          const displayName = user?.displayName ?? owner;
          return await exports.Speech.getByName("default").fetch(
            new Request(`https://speech.internal/room${url.search}`, {
              headers: {
                upgrade: "websocket",
                "x-room": roomName(agentRecord.owner, id),
                "x-participant-id": owner,
                "x-participant-name": displayName,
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
        return await agent.fetch(
          new Request(`https://agent.internal/desktop/${channel}${url.search}`, {
            headers: { upgrade: "websocket" },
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
          // For the hour in which a busy Control can still run the release before it had this.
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
        const raw = parts[3] ?? url.searchParams.get("through") ?? "";
        if (!/^\d+$/.test(raw)) {
          return json({ error: "an entry id is required" }, 400);
        }
        if (parts[3] === undefined) {
          return json(await agent.timelinePage(Number(raw)));
        }
        if (parts[4] === "images" && /^\d+$/.test(parts[5] ?? "")) {
          return await agent.entryImage(Number(raw), Number(parts[5]));
        }
        if (parts[4] === "approvals" && parts.length === 5) {
          const task = await agent.resultTaskId(Number(raw));
          return json(task === undefined ? [] : await reached.control.approvalOutcomes(id, task));
        }
        const entry = await agent.timelineEntry(Number(raw));
        return entry === undefined ? json({ error: "no such entry" }, 404) : json(entry);
      }
      if (request.method === "POST" && action === "messages") {
        if (
          reached.access !== "owner" &&
          (await reached.control
            .isPersonalPlanModel(agentRecord.owner, agentRecord.model)
            .catch((error: unknown) => {
              if (missingMethod(error, "isPersonalPlanModel")) {
                return false;
              }
              throw error;
            }))
        ) {
          return json(
            {
              error:
                "Shared prompting is disabled for agents using a personal subscription; switch to an API-key model first.",
            },
            403,
          );
        }
        const body = await readJsonObject(request);
        const answers = readAnswers(body?.["answers"]);
        if (body?.["answers"] !== undefined && answers === undefined) {
          return json({ error: "Each answer needs a question and some text." }, 400);
        }
        const suggestedFor = body?.["suggestedFor"];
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
        const text = answers === undefined ? body?.["text"] : "";
        if (body === undefined || typeof text !== "string") {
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
          await reached.control.bindFiles(
            agentRecord.owner,
            files.map((file) => file.id),
            id,
          );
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
        if (body["sendsDraft"] === true) {
          const revision = body["draftRevision"];
          if (revision === undefined || isRevision(revision)) {
            await control.dropDraft(id, revision);
          }
        }
        return json(receipt);
      }
      const opId = parts[3];
      if (request.method === "GET" && action === "wait" && opId !== undefined) {
        // agent-default (not a user rule): 2026-12-08 — longest a single wait request holds open.
        const timeout = Math.min(Number(url.searchParams.get("timeout") ?? 25_000), 25_000);
        try {
          return json(await agent.wait(decodeURIComponent(opId), timeout));
        } catch (error) {
          if (isTimeout(error)) {
            return json({ status: "running" }, 202);
          }
          throw error;
        }
      }
      if (request.method === "POST" && action === "settings") {
        const change = readSettings(
          await readOptionalJsonObject(request),
          agentRecord.model,
          await modelsOf(control, owner),
        );
        if ("error" in change) {
          return json(change, 400);
        }
        await agent.configure(change);
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "name") {
        const { name } = await readOptionalJsonObject(request);
        if (typeof name !== "string" || name.trim() === "") {
          return json({ error: "name is required" }, 400);
        }
        await agent.rename(name.trim());
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "seen") {
        const { through } = await readOptionalJsonObject(request);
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
        const { pinned } = await readOptionalJsonObject(request);
        if (typeof pinned !== "boolean") {
          return json({ error: "pinned is required: true or false" }, 400);
        }
        await control.pinAgent(owner, id, pinned);
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "later") {
        const { until, heldFor = 0 } = await readOptionalJsonObject(request);
        if (typeof heldFor !== "number" || !(heldFor >= 0)) {
          return json({ error: "heldFor is how many milliseconds ago it was asked" }, 400);
        }
        const at = Date.now() - heldFor;
        if (until === null || until === "news") {
          await control.putOffAgent(owner, id, until === null ? undefined : { at });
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
          const { stop } = await readOptionalJsonObject(request);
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
          const { stop, run, pause, resume } = await readOptionalJsonObject(request);
          if (typeof stop === "string") {
            return json({ stopped: (await agent.unschedule(stop)).length });
          }
          const isDone =
            typeof run === "string"
              ? await agent.runSchedule(run)
              : typeof pause === "string"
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
            : json({ error: "That schedule has ended, or is running already." }, 409);
        }
      }
      if (
        env.PORTAL_DOMAIN !== "" &&
        request.method === "POST" &&
        action === "portals" &&
        parts.length === 3
      ) {
        const { open, close } = await readOptionalJsonObject(request);
        if (typeof open === "number" && isPort(open)) {
          const record = await control.agent(owner, id);
          const opened = await portalEntrance(record, open, undefined, env);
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
        const { ids } = await readOptionalJsonObject(request);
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
        const { onlyPending } = await readOptionalJsonObject(request);
        if (
          onlyPending !== undefined &&
          (!Array.isArray(onlyPending) || !onlyPending.every((id) => typeof id === "string"))
        ) {
          return json({ error: "Expected message IDs." }, 400);
        }
        return json({ aborted: true, withdrawn: await agent.abort(owner, onlyPending) });
      }
      if (request.method === "POST" && action === "retry") {
        if (
          reached.access !== "owner" &&
          (await reached.control
            .isPersonalPlanModel(agentRecord.owner, agentRecord.model)
            .catch((error: unknown) => {
              if (missingMethod(error, "isPersonalPlanModel")) {
                return false;
              }
              throw error;
            }))
        ) {
          return json(
            {
              error:
                "Shared prompting is disabled for agents using a personal subscription; switch to an API-key model first.",
            },
            403,
          );
        }
        return (await agent.retry())
          ? json({ ok: true })
          : json({ error: "There is nothing to try again." }, 409);
      }
      if (request.method === "POST" && action === "stop") {
        const body = await readOptionalJsonObject(request);
        const plan = body["tree"] === true ? await control.archivePlan(owner, id) : undefined;
        const ids = plan?.members.map((member) => member.id) ?? [id];
        const warnings: Array<string> = [];
        for (const targetId of ids) {
          const warning = await exports.Agent.getByName(targetId).stop(owner);
          if (warning) {
            const name = plan?.members.find((member) => member.id === targetId)?.name ?? targetId;
            warnings.push(`${name}: ${warning}`);
          }
        }
        return json({
          stopped: ids,
          ends: plan?.ends,
          warnings: warnings.length ? warnings : undefined,
        });
      }
      if (request.method === "POST" && action === "archive") {
        const { stops, ends } = await readOptionalJsonObject(request);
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
          for (const member of plan.members) {
            if (!member.busy && !(await exports.Agent.getByName(member.id).isWorking())) {
              continue;
            }
            if (stops !== true) {
              return stillBusy([member.name]);
            }
            const warning = await exports.Agent.getByName(member.id).stop(owner);
            if (warning) {
              warnings.push(`${member.name}: ${warning}`);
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
        const limit = Number(url.searchParams.get("limit") ?? 100);
        return json(await control.listEgress(owner, id, Number.isFinite(limit) ? limit : 100));
      }
    }
    return json({ error: "not found" }, 404);
  } catch (error) {
    if (
      [E2B_NO_KEY, E2B_UNSUPPORTED, SAILBOX_NO_KEY, SAILBOX_UNSUPPORTED].includes(
        formatError(error),
      )
    ) {
      return json({ error: formatError(error) }, 400);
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

/** `POST /files?name=`, with the file as its body: kept for a message to bring, by `agent`'s owner when one is named. */
async function uploadFile(
  request: Request,
  url: URL,
  by: { owner: string; to: Pick<AgentRecord, "id" | "owner"> | undefined },
  env: Env,
): Promise<Response> {
  const owner = by.to?.owner ?? by.owner;
  const name = (url.searchParams.get("name") ?? "").replaceAll(/[\p{Cc}/\\]/gu, "_").slice(0, 200);
  if (name === "") {
    return json({ error: "name is required" }, 400);
  }
  const length = request.headers.get("content-length");
  const size = Number(length);
  if (length === null || !Number.isSafeInteger(size)) {
    return json({ error: "content-length is required" }, 411);
  }
  if (size > MOST_UPLOADED) {
    return json({ error: tooLargeToSend(name) }, 413);
  }
  const id = crypto.randomUUID();
  const file = {
    id,
    name,
    contentType: request.headers.get("content-type") ?? "application/octet-stream",
    size,
  };
  const r2Key = `files/${owner}/${id}`;
  const body = request.body?.pipeThrough(new FixedLengthStream(size)) ?? new Uint8Array();
  await env.FILES.put(r2Key, body, {
    httpMetadata: { contentType: file.contentType },
    customMetadata: { owner, name },
  });
  await exports.Control.getByName(controlNameForOwner(owner, env.OWNER)).registerFile({
    ...file,
    owner,
    requester: by.owner,
    agentId: "",
    ...(by.to !== undefined && { targetAgentId: by.to.id }),
    r2Key,
    createdAt: Date.now(),
  });
  return json(file, 201);
}

/** The files `body` names in `files`; undefined when one is not there. */
async function filesOf(
  body: JsonObject,
  control: {
    fileRefs(owner: string, ids: ReadonlyArray<string>): Promise<Array<FileRef> | undefined>;
  },
  owner: string,
): Promise<Array<FileRef> | undefined> {
  const ids = Array.isArray(body["files"]) ? body["files"] : [];
  return ids.length === 0
    ? []
    : control.fileRefs(
        owner,
        ids.filter((id) => typeof id === "string"),
      );
}

async function readJsonObject(request: Request): Promise<JsonObject | undefined> {
  const value: unknown = await request.json();
  return isJsonObject(value) ? value : undefined;
}

async function readOptionalJsonObject(request: Request): Promise<JsonObject> {
  const value: unknown = await request.json().catch(() => ({}));
  return isJsonObject(value) ? value : {};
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
    return { owner: env.OWNER, role: "admin" };
  }
  return getDirectory().resolveToken(token);
}

function isTimeout(error: unknown): boolean {
  return /timeout|aborted/i.test(formatError(error));
}

/** An answer no browser or cache may keep: what agents and their owners said is in most of them. */
function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { "cache-control": "no-store" } });
}

async function handleRunnerConnect(
  request: Request,
  env: Env,
  rawRunnerId: string,
): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return json({ error: "websocket upgrade required" }, 426);
  }
  const token = extractBearerToken(request.headers.get("authorization"));
  if (token === undefined) {
    return json({ error: "unauthorised" }, 401);
  }
  const runnerAuth = await getDirectory().resolveRunnerToken(token);
  if (runnerAuth === undefined || runnerAuth.runnerId !== rawRunnerId.toLowerCase()) {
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
  return runner.fetch(new Request("https://runner.internal/connect", { headers }));
}

async function handleSlackEvents(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const rootControl = exports.Control.getByName("control");
  const signingSecret = await rootControl.slackSigningSecret(env.OWNER);
  if (signingSecret === undefined) {
    return json({ error: "Slack signing secret not configured" }, 503);
  }
  const rawBody = await request.text();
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
    for (const item of pending.slice(0, 10)) {
      const agent = await control.agent(owner, item.agentId);
      const blocks = buildApprovalBlocks({
        writers: await control.slackApprovalWriters(item),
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
    for (const targetId of ids) {
      await exports.Agent.getByName(targetId).stop("Slack", owner);
    }
    await reply(
      `Stopped ${ids.length} agent(s): ${ids.map((i) => `\`${i.slice(0, 8)}\``).join(", ")}`,
    );
    return;
  }

  const replyTo = { slack: { channel: event.channel, threadTs: event.threadTs } };
  const message = {
    id: `slack:${event.messageTs}`,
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

  const { record, created } = await keepNew(defaultOwner, {
    owner,
    requester: owner,
    requestId: `slack:${event.channel}:${event.threadTs}`,
    name: automaticName(command.text),
    task: command.text,
    model: DEFAULT_MODEL,
  });
  await startAgent(record, replyTo, { message });
  await control.bindSlackThread(event.channel, event.threadTs, owner, record.id);
  if (created) {
    await reply(
      `Started agent \`${record.id.slice(0, 8)}\` (${record.model}). I'll reply here when done.`,
    );
  }
}

/** Brings an agent the option its owner pressed under its question in Slack. */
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
  const signingSecret = await rootControl.slackSigningSecret(env.OWNER);
  if (signingSecret === undefined) {
    return json({ error: "Slack signing secret not configured" }, 503);
  }
  const rawBody = await request.text();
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
    const agentRecord = await control.agent(owner, approval.agentId);
    if (action.responseUrl !== undefined) {
      const resolvedBlocks = buildApprovalResolvedBlocks({
        writers: await control.slackApprovalWriters(approval),
        agentName: agentRecord?.name ?? approval.agentId,
        view: viewOf(approval),
        allow,
        actor: action.userId,
      });
      ctx.waitUntil(
        slackRespondToInteraction({
          responseUrl: action.responseUrl,
          text: `${allow ? "Approved" : "Refused"}: ${viewOf(approval).title}`,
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
