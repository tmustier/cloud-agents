import type { SandboxProvider, SandboxProviderSettings } from "../src/sandbox-provider.ts";
import type { ListUpdate } from "../clients/pi-roam/shared/list-update.ts";
import type { RunnerRecord } from "../src/runner-protocol.ts";
import type { SenderSetup } from "../src/gmail-sender.ts";
import { PART_SIZE } from "../src/upload-parts.ts";
import type { BegunUpload, UploadedPart } from "../src/upload-parts.ts";
import type { SentPart } from "../src/say.ts";
import type { ApprovalPrompt, ApprovalOutcome } from "../src/approvals.ts";
import type { MailEdit } from "../src/mail-edit.ts";
import type { UnreadMessage } from "../src/timeline-view.ts";
import type { UserRecord } from "../src/auth.ts";
import type { WorkspaceMember as Member } from "../src/members.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import type { TerminalSize } from "../src/terminal.ts";
import type { DesktopChannel } from "../clients/pi-roam/shared/desktop-session.ts";
import type { AgentFiles } from "../src/changes.ts";
import type {
  ConnectResult,
  ConnectorAccount,
  Connector,
  OwnApp,
} from "../src/connector-policy.ts";
import type { Connection } from "./connector-rows.ts";
import type { ClosedService } from "../src/connector-directory.ts";
import type { LoginStep } from "../src/logins.ts";
import type { CustomProvider } from "../src/own-providers.ts";
import type { SignInRow } from "../src/models.ts";
import type {
  AgentRecord,
  CredentialSummary,
  ModelOption,
  Speed,
  RepositoryOption,
} from "../src/protocol.ts";
import type { Details, ShownDetails } from "../src/details.ts";
import type { SecretSummary, SecretUse } from "../src/secrets.ts";
import type { Given } from "../src/fill-ask.ts";
import type { Sharing } from "../src/sharing.ts";
import type { AffectedAgent, AgentProject, ProjectChange } from "../src/agent-projects.ts";
import type { Limits } from "../src/plan-limits.ts";
import type { Found, Search } from "../src/said.ts";
import type { SinceAsked } from "../src/since-asked.ts";
import type { CostSettings } from "../src/cost-settings.ts";
import type { CostSource, SourceHome } from "../src/cost-sources.ts";
import type { Bills } from "../src/bills.ts";
import type { AgentUsage, UsageReport } from "../src/usage.ts";
import type {
  Timeline,
  TimelineEntry,
  TimelineEvent,
  TimelineFile,
  TimelinePage,
} from "../src/timeline.ts";

import type { Message } from "./draft.ts";
import { ForNow } from "./connection.ts";
import { note } from "./note.ts";
import {
  beforeRequest,
  checkAccess,
  checkOwner,
  confirmOwner,
  fetchForOwner,
  forOwner,
  ownerHeaders,
  ownerSignal,
  TIMEOUT_MS,
} from "./owner.ts";

// agent-default (not a user rule): 2026-12-23 — a sandbox may have to wake first.
const DESKTOP_TIMEOUT_MS = 90_000;
/** The services that can be connected with a press, and those that turn us away. */
export type Directory = {
  services: Array<{ id: string; name: string; about: string }>;
  closed: Array<ClosedService>;
};

// agent-default (not a user rule): 2026-12-26 — a sign-in or a connector may wait for its provider to answer.
const PROVIDER_TIMEOUT_MS = 60_000;

/** What the page sends without being asked to: what is being written, and how far its reader has read. */
const BY_ITSELF = /^\/(?:drafts|push|app-events)\b|\/seen$/;

let changes = 0;

/** Whether the server still has to answer something that was sent to it. */
export const isChanging = (): boolean => changes > 0;

async function reach(path: string, init: RequestInit): Promise<Response> {
  const from = performance.now();
  const about = () => ({
    path: path.replace(/\?.*|(?<=^\/secrets\/).*/, ""),
    method: init.method ?? "GET",
    ms: Math.round(performance.now() - from),
  });
  try {
    const answer = await fetchForOwner(`/api${path}`, init);
    if (!answer.ok) {
      note("refused", { ...about(), status: answer.status, type: answer.type });
    }
    return answer;
  } catch (error) {
    if (!ownerSignal.aborted && init.signal?.aborted !== true) {
      note("unreachable", { ...about(), online: navigator.onLine, error: String(error) });
    }
    throw error;
  }
}

async function ask(path: string, init: RequestInit): Promise<Response> {
  const asked = reach(path, init);
  if (init.method === undefined || init.method === "GET") {
    return asked;
  }
  changes += 1;
  try {
    const answer = await asked;
    if (answer.ok && !BY_ITSELF.test(path)) {
      note("did", { method: init.method, path });
    }
    return answer;
  } finally {
    changes -= 1;
  }
}

async function call(path: string, init: RequestInit = {}, emptyStatus?: number): Promise<Response> {
  const response = await ask(path, init);
  if (response.status === emptyStatus) {
    return new Response("");
  }
  return accepted(response);
}

const isForNow = (body: unknown): boolean =>
  body !== null && typeof body === "object" && "isForNow" in body && body.isForNow === true;

/** What Cloudflare answers with while it can't reach the Worker: https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/ */
const isUnreached = (status: number) =>
  (status >= 502 && status <= 504) || (status >= 520 && status <= 530);

/** `response`, unless it is a refusal. */
async function accepted(response: Response): Promise<Response> {
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    const why =
      body !== null && typeof body === "object" && "error" in body ? body.error : undefined;
    if (why === "no such project") {
      throw new Error("That project no longer exists. Choose another project.");
    }
    if (why === "Your owner hasn't stored a GitHub login yet.") {
      throw new Error("Add a GitHub login in Settings first.");
    }
    if (typeof why === "string" && isForNow(body)) {
      throw new ForNow(why);
    }
    const said = `The server answered ${response.status}`;
    if (typeof why !== "string" && isUnreached(response.status)) {
      throw new TypeError(said);
    }
    throw new Error(typeof why === "string" ? why : said);
  }
  return response;
}

/** Sends `body` with an `XMLHttpRequest`, as `fetch` doesn't say how much of one has left. `onSent` hears it in bytes. */
async function sendBody(
  method: "POST" | "PUT",
  path: string,
  body: Blob,
  signal: AbortSignal,
  onSent: (bytes: number) => void,
): Promise<Response> {
  signal.throwIfAborted();
  const request = new XMLHttpRequest();
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const answer = await new Promise<Response | undefined>((resolve, reject) => {
    signal.addEventListener(
      "abort",
      () => {
        request.abort();
        reject(signal.reason);
      },
      options,
    );
    request.upload.addEventListener(
      "progress",
      ({ lengthComputable, loaded, total }) => {
        if (lengthComputable && total > 0) {
          onSent((loaded / total) * body.size);
        }
      },
      options,
    );
    request.addEventListener(
      "load",
      () => resolve(new Response(request.responseText, { status: request.status })),
      options,
    );
    request.addEventListener("error", () => resolve(undefined), options);
    request.open(method, `/api${path}`);
    for (const [header, value] of ownerHeaders({
      "content-type": body.type || "application/octet-stream",
    })) {
      request.setRequestHeader(header, value);
    }
    request.send(body);
  }).finally(() => listeners.abort());
  if (answer !== undefined) {
    return answer;
  }
  // It fails the same way when Cloudflare Access redirects to a sign-in, which `call` can tell.
  await call("/whoami", { signal });
  throw new TypeError("The upload was cut off");
}

// agent-default (not a user rule): 2026-12-30 — how many parts of a large file are on their way at once.
const LANES = 3;
// agent-default (not a user rule): 2026-12-30 — how long until a part whose connection went is sent again, and how often.
const AGAIN_MS = 2000;
const TRIES = 30;

/** Large files that had not arrived in full: trying one again sends only the parts that are missing. */
const begunUploads = new WeakMap<File, BegunUpload & { sent: Map<number, UploadedPart> }>();

/** Sends one part, again when the connection goes, as it does when a phone is locked. */
async function sendPart(
  path: string,
  part: Blob,
  signal: AbortSignal,
  onSent: (bytes: number) => void,
): Promise<UploadedPart> {
  for (let tries = 1; ; tries += 1) {
    try {
      const response = await sendBody("PUT", path, part, signal, onSent);
      await checkAccess(response, signal);
      if (response.status < 500 || tries === TRIES) {
        return await answerOf<UploadedPart>(await accepted(response));
      }
    } catch (error) {
      if (signal.aborted || !(error instanceof TypeError) || tries === TRIES) {
        throw error;
      }
    }
    onSent(0);
    await new Promise((resolve) => {
      setTimeout(resolve, AGAIN_MS);
    });
    signal.throwIfAborted();
  }
}

/** Sends a file in parts, for one that is too large for a single request. */
async function sendInParts(
  file: File,
  signal: AbortSignal,
  onSent: (bytes: number) => void,
  agent: string,
): Promise<TimelineFile> {
  const post = async <T>(path: string, body: Blob): Promise<T> => {
    const response = await reach(path, { method: "POST", body, signal });
    await checkAccess(response, signal);
    return answerOf<T>(await accepted(response));
  };
  const known = begunUploads.get(file);
  const about = `name=${encodeURIComponent(file.name)}&size=${file.size}${agent}`;
  const upload = known ?? {
    ...(await post<BegunUpload>(
      `/files/parts?${about}`,
      new Blob([], { type: file.type || "application/octet-stream" }),
    )),
    sent: new Map<number, UploadedPart>(),
  };
  begunUploads.set(file, upload);
  const { id, partSize, sent } = upload;
  const rest = `upload=${encodeURIComponent(upload.upload)}${agent}`;
  const count = Math.ceil(file.size / partSize);
  const left = Array.from({ length: count }, (_, index) => index + 1).filter(
    (part) => !sent.has(part),
  );
  const sizeOf = (part: number) => Math.min(partSize, file.size - (part - 1) * partSize);
  const going = new Map<number, number>();
  const tell = () =>
    onSent(
      [...sent.keys()].reduce((sum, part) => sum + sizeOf(part), 0) +
        [...going.values()].reduce((sum, bytes) => sum + bytes, 0),
    );
  // One that fails for good ends the others.
  const failed = new AbortController();
  const either = AbortSignal.any([signal, failed.signal]);
  const lane = async () => {
    for (let part = left.shift(); part !== undefined; part = left.shift()) {
      const number = part;
      const from = (number - 1) * partSize;
      const answer = await sendPart(
        `/files/${id}/parts/${number}?${rest}`,
        file.slice(from, from + sizeOf(number)),
        either,
        (bytes) => {
          going.set(number, bytes);
          tell();
        },
      );
      going.delete(number);
      sent.set(number, answer);
      tell();
    }
  };
  try {
    await Promise.all(Array.from({ length: LANES }, lane));
    const parts = [...sent.values()].toSorted((one, other) => one.part - other.part);
    const whole = await post<TimelineFile>(
      `/files/${id}/whole?${rest}`,
      new Blob([JSON.stringify({ parts })], { type: "application/json" }),
    );
    begunUploads.delete(file);
    return whole;
  } catch (error) {
    failed.abort(error);
    // A connection that went leaves what arrived for the next try; anything else begins anew.
    if (signal.aborted || !(error instanceof TypeError)) {
      begunUploads.delete(file);
      reach(`/files/${id}/parts?${rest}`, { method: "DELETE" }).catch(() => {});
    }
    throw error;
  }
}

/** One Worker serves this page and these answers, so their types are the Worker's own. */
async function answerOf<T>(response: Response): Promise<T> {
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- The body is what the Worker's typed handler just made.
  const answer: T = await response.json();
  checkOwner();
  return answer;
}

async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const response = await call(path, {
    signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
  });
  return answerOf<T>(response);
}

async function write<T>(
  path: string,
  body: unknown = {},
  timeout = TIMEOUT_MS,
  method = "POST",
  /** Goes on when the page is closed; for a small body. */
  isKept = false,
  signal?: AbortSignal,
): Promise<T> {
  const expired = AbortSignal.timeout(timeout);
  const response = await call(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([expired, signal]) : expired,
    keepalive: isKept,
  });
  return answerOf<T>(response);
}

/** A tool call that runs once its owner approves these exact arguments. */
export type Approval = {
  prompts?: Array<ApprovalPrompt>;
  key: string;
  agentId: string;
  taskId: string;
  tool: string;
  arguments: JsonObject;
  /** The saved draft the arguments name, as its service last returned it. */
  draft?: JsonObject;
  until: number;
};

export type Models = {
  default: { model: string; thinking: string };
  models: Array<ModelOption>;
};

export type ScheduleAction = "run" | "pause" | "resume" | "stop";
export type ScheduleOutcome = "ok" | "ended" | "running";

/** A call whose answer says nothing more than that it worked. */
const change = async (path: string, body: unknown = {}, method = "POST"): Promise<void> => {
  await write<object>(path, body, TIMEOUT_MS, method);
};

// Browsers refuse a request that outlives its page when it holds more than 64 KiB, of which a letter can take 4 bytes.
const KEEPALIVE_CHARS = 16_000;

/** A change that goes on when the page is closed. */
const changeForSure = async (path: string, body: unknown = {}): Promise<void> => {
  await write<object>(path, body, TIMEOUT_MS, "POST", true);
};

const remove = (path: string): Promise<void> => change(path, {}, "DELETE");

/** Who the page's login is (`GET /whoami`). */
export type Person = {
  owner: string;
  role: "admin" | "member";
  displayName: string;
  mapTileAttribution?: string;
};

let knownMapTileAttribution = "";
const mapTileListeners = new Set<() => void>();

export function mapTileAttribution(): string {
  return knownMapTileAttribution;
}

export function onMapTileAttribution(listener: () => void): () => void {
  mapTileListeners.add(listener);
  return () => mapTileListeners.delete(listener);
}

export type { Member };

/** Who is signed in, the members, and how a new agent is shared (`GET /workspace`). */
export type Workspace = {
  /** `recordsUse`: whether the page records what happens in it (`recorder.ts`). */
  me: { owner: string; role: "admin" | "member"; recordsUse?: boolean };
  sharing: Sharing;
  members: Array<Member>;
};

/** A saved Chrome profile (`GET /profiles`). */
export type ProfileRow = { name: string };

/** A project of the reader's, with how many agents they started are in it (`GET /projects`). */
export type ProjectRow = AgentProject & { agents: number };

/** A secret as the list shows it; `how` says in words what `use` does. */
export type SecretRow = SecretSummary & { how: string };

/** The query of a call about one secret: its repositories, or nothing for every agent's. */
const ofRepos = (repos: ReadonlyArray<string> | null) =>
  repos === null ? "" : `?${new URLSearchParams(repos.map((repo) => ["repo", repo])).toString()}`;

/** Where a file is read; `agent` is the agent whose conversation has it, when that is another member's. */
export const fileUrl = (id: string, agent?: string) =>
  `/api/files/${id}${agent === undefined ? "" : `?agent=${agent}`}`;

/** Where a web page an agent sent runs, for a frame (`src/live-page.ts`). */
export const livePageUrl = (id: string, agent?: string) =>
  `/api/files/${id}?as=page${agent === undefined ? "" : `&agent=${agent}`}`;

/** Signs the browser in to a portal, for a tab of its own. */
export const portalUrl = (agent: string, port: number) => `/portal/${agent}/${port}`;

export const imageUrl = (agent: string, entry: number, index: number) =>
  `/api/agents/${agent}/entries/${entry}/images/${index}`;

function resumeQuery(timeline: Timeline | undefined, separator: "?" | "&") {
  const after = timeline?.entries.at(-1)?.id;
  return timeline?.revision && after !== undefined
    ? `${separator}after=${after}&revision=${encodeURIComponent(timeline.revision)}`
    : "";
}

export const api = {
  sandboxProvider: () => read<SandboxProviderSettings>("/sandbox-provider"),
  setSandboxProvider: (provider: SandboxProvider) =>
    write<SandboxProviderSettings>("/sandbox-provider", { provider }, TIMEOUT_MS, "PUT"),
  transcribe: async (file: File, signal: AbortSignal): Promise<string> => {
    const result = await call(
      "/voice/transcribe",
      {
        method: "POST",
        body: file,
        signal: AbortSignal.any([signal, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)]),
      },
      422,
    );
    return result.text();
  },
  voiceAnswer: async (sdp: string, signal: AbortSignal): Promise<string> => {
    const response = await call("/voice/call", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sdp }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)]),
    });
    return response.text();
  },
  voiceSample: async (
    body: { voice: string; language: string; speed: number; text?: string },
    signal?: AbortSignal,
  ): Promise<ArrayBuffer> => {
    const response = await call("/voice/sample", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)])
        : AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    return response.arrayBuffer();
  },
  setVoiceMode: (id: string, active: boolean, language?: string): Promise<void> =>
    changeForSure(`/agents/${id}/voice`, {
      active,
      ...(language !== undefined && { language }),
    }),
  voiceRoomUrl: (id: string, silence: number): string => {
    const url = new URL(`/api/agents/${id}/voice/room?silence=${silence}`, location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url.toString();
  },
  startDesktop: async (id: string, signal: AbortSignal): Promise<void> => {
    await write<object>(`/agents/${id}/desktop`, {}, DESKTOP_TIMEOUT_MS, "POST", false, signal);
  },
  agents: (): Promise<Array<AgentRow>> => read<Array<AgentRecord>>("/agents?all=1&shared=1"),
  list: (cursor?: string, signal?: AbortSignal) =>
    read<
      ListUpdate<AgentRow> & {
        owner?: string;
        approvals?: Array<Approval>;
        drafts?: Record<string, string>;
      }
    >(
      cursor === undefined
        ? "/list?tasks=preview"
        : `/list?tasks=preview&since=${encodeURIComponent(cursor)}`,
      signal,
    ),
  snapshot: async (
    id: string,
    signal?: AbortSignal,
    timeline?: Timeline,
  ): Promise<Extract<TimelineEvent, { type: "snapshot" }>> => {
    const response = await call(`/agents/${id}/snapshot${resumeQuery(timeline, "?")}`, {
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])
        : AbortSignal.timeout(TIMEOUT_MS),
    });
    return answerOf<Extract<TimelineEvent, { type: "snapshot" }>>(response);
  },
  sinceAsked: (id: string) => read<SinceAsked>(`/agents/${id}/since-asked`),
  stream: async (
    id: string,
    signal: AbortSignal,
    timeline?: Timeline,
  ): Promise<ReadableStream<Uint8Array>> => {
    const { body } = await call(`/agents/${id}/stream?deltas=1${resumeQuery(timeline, "&")}`, {
      signal,
    });
    if (body === null) {
      throw new Error("The server sent an empty stream");
    }
    return body;
  },
  earlier: (id: string, through: number) =>
    read<TimelinePage>(`/agents/${id}/entries?through=${through}`),
  decisions: (id: string, entry: number) =>
    read<Array<ApprovalOutcome>>(`/agents/${id}/entries/${entry}/approvals`),
  entry: (id: string, entry: number) => read<TimelineEntry>(`/agents/${id}/entries/${entry}`),
  files: async (id: string): Promise<Array<string>> => {
    // No time limit: the agent's machine may have to start.
    return answerOf<Array<string>>(await call(`/agents/${id}/files`));
  },
  /** The key to subscribe a browser with, and whether the one at `endpoint` is notified. */
  push: (endpoint?: string) =>
    read<{ key: string; on: boolean }>(
      `/push${endpoint === undefined ? "" : `?endpoint=${encodeURIComponent(endpoint)}`}`,
    ),
  /** Notifies this browser from now on. Fails when the first notification can't be sent. */
  pushOn: (device: { endpoint: string; p256dh: string; auth: string; isQuiet: boolean }) =>
    change("/push", device),
  pushOff: (endpoint: string) => change("/push/remove", { endpoint }),
  draft: (key: string, revision: string, next: boolean, signal?: AbortSignal) =>
    read<{ message: Message; revision: string; count: number }>(
      `/drafts/${key}?revision=${encodeURIComponent(revision)}${next ? "&next" : ""}`,
      signal,
    ),
  keepDraft: (
    key: string,
    /** `replaces`: earlier edits of it whose saves may have arrived without an answer. */
    draft: { message: Message; base: string; revision: string; replaces?: Array<string> },
    outlivesPage: boolean,
    signal?: AbortSignal,
  ) => write<{ count: number }>(`/drafts/${key}`, draft, TIMEOUT_MS, "POST", outlivesPage, signal),
  decide: async (
    { key, agentId, taskId }: Approval,
    allow: boolean,
    { reason, edit }: { reason?: string | undefined; edit?: MailEdit | undefined } = {},
  ): Promise<void> => {
    const body = {
      allow,
      agentId,
      taskId,
      ...(reason !== undefined && { reason }),
      ...(edit !== undefined && { edit }),
    };
    const isSmall = JSON.stringify(body).length < KEEPALIVE_CHARS;
    await write<object>(`/approvals/${key}`, body, TIMEOUT_MS, "POST", isSmall);
  },
  changes: (id: string, signal?: AbortSignal) => read<AgentFiles>(`/agents/${id}/changes`, signal),
  usageOf: (id: string) => read<AgentUsage>(`/agents/${id}/usage`),
  bills: (month?: string) => read<Bills>(`/bills${month === undefined ? "" : `?month=${month}`}`),
  billsKept: (month?: string) =>
    read<Bills>(`/bills?kept${month === undefined ? "" : `&month=${month}`}`),
  /** What a subscription costs a month, in dollars; null takes the price away. */
  /** Counts a cost that no agent had for a project; null takes that back. */
  setCostProject: (source: CostSource, project: string | null) =>
    write<{ home?: SourceHome }>("/cost-projects", { source, project }, TIMEOUT_MS, "PUT"),
  setCostSettings: (settings: Partial<CostSettings>) => change("/cost-settings", settings, "PUT"),
  setPlanPrice: (provider: string, monthly: number | null) =>
    change(`/plan-prices/${encodeURIComponent(provider)}`, { monthly }, "PUT"),
  usage: (days: number) => read<UsageReport>(`/usage-report?days=${days}`),
  limits: () => read<Limits>("/limits"),
  search: (text: string, signal: AbortSignal, tasks: "only" | "include") =>
    read<Array<Found> | (Search & { ids: Array<string> })>(
      `/search?q=${encodeURIComponent(text)}&tasks=${tasks}`,
      signal,
    ),
  /** A `SaidPage` as it came, which the page only hands on. */
  saidAfter: async (after: number | undefined, signal: AbortSignal): Promise<string> => {
    const query = after === undefined ? "?compact=1" : `?after=${after}&compact=1`;
    return (await call(`/search/said${query}`, { signal })).text();
  },
  /** `requestId` makes a retry after a lost answer start the same agent. */
  start: (
    of: {
      task: string;
      files: Array<string>;
      model: string;
      thinking: string;
      speed: Speed;
      requestId: string;
      /** A project's id. Without `repo` the agent starts in the project's repository. */
      project?: string;
      repo?: string;
      target?: string;
      cwd?: string;
      sandboxProvider?: SandboxProvider;
      /** Saved Chrome profile name for a sandbox. */
      profile?: string;
      /** The Worker forgets the draft for a new agent when it takes this. */
      sendsDraft: boolean;
      draftRevision?: string;
    },
    signal?: AbortSignal,
  ) => write<{ id: string }>("/agents", of, TIMEOUT_MS, "POST", false, signal),
  /** `messageId` makes a retry after a lost answer send the same message. */
  send: (
    id: string,
    of: {
      text: string;
      files: Array<string>;
      steer: boolean;
      id: string;
      suggestedFor?: number;
      /** The Worker forgets the draft for this agent when it takes the message. */
      sendsDraft?: boolean;
      draftRevision?: string;
    },
    signal?: AbortSignal,
  ): Promise<{ operationId: string }> =>
    write(`/agents/${id}/messages`, of, TIMEOUT_MS, "POST", false, signal),
  /** Sends each thing in `text` to the thread it is about, or to a new one, which starts with this model. */
  say: (
    of: {
      /** The same for each try. */
      key: string;
      text: string;
      files: Array<string>;
      model: string;
      thinking: string;
      speed: Speed;
      sendsDraft: boolean;
      draftRevision?: string;
    },
    signal?: AbortSignal,
  ): Promise<Array<SentPart>> => write("/said", of, PROVIDER_TIMEOUT_MS, "POST", false, signal),
  /** Sends the part at `at` of what was said to a thread, or `new`, or `none`, from where it went. */
  sendElsewhere: (
    key: string,
    at: number,
    of: { to: string; from: string | undefined },
  ): Promise<Array<SentPart>> => write(`/said/${key}/${at}`, of, PROVIDER_TIMEOUT_MS),
  /** Answers questions of the agent's; also when it works, and also when the page is closed right after. */
  answer: (agent: string, answers: ReadonlyArray<{ id: string; text: string }>, id: string) =>
    changeForSure(`/agents/${agent}/messages`, { answers, id, steer: true }),
  /** Hands over what a page wants, for one use by the agent, which gets only the names. */
  give: (agent: string, given: Given) => change(`/agents/${agent}/given`, given),
  /** Closes questions without an answer; also when the page is closed right after. */
  skip: (agent: string, ids: ReadonlyArray<string>) =>
    changeForSure(`/agents/${agent}/skip`, { ids }),
  models: (signal?: AbortSignal) => read<Models>("/models", signal),
  repositories: () => read<Array<RepositoryOption>>("/repositories"),
  /** What an agent in `repo` gets, or one in none. */
  secrets: (repo: string | null) =>
    read<Array<SecretSummary>>(`/secrets?repo=${encodeURIComponent(repo ?? "none")}`),
  settings: (id: string, of: { model?: string; thinking?: string; speed?: Speed }) =>
    change(`/agents/${id}/settings`, of),
  rename: (id: string, name: string) => change(`/agents/${id}/name`, { name }),
  compact: (id: string) => change(`/agents/${id}/compact`),
  /**
   * Keeps `file` for a message to bring; one for another member's agent `to` is kept with that agent's owner.
   * No time limit: a phone's connection may be slow. `onSent` hears how much of it has left, 0 to 1.
   */
  upload: async (
    file: File,
    signal: AbortSignal,
    onSent: (share: number) => void,
    to?: string,
  ): Promise<TimelineFile> => {
    const agent = to === undefined ? "" : `&agent=${to}`;
    changes += 1;
    try {
      const wait = beforeRequest(true);
      if (wait !== undefined) {
        await wait;
      }
      const sending = forOwner(signal);
      const sent = (bytes: number) => onSent(file.size === 0 ? 1 : bytes / file.size);
      if (file.size > PART_SIZE) {
        return await sendInParts(file, sending, sent, agent);
      }
      const path = `/files?name=${encodeURIComponent(file.name)}${agent}`;
      const response = await sendBody("POST", path, file, sending, sent);
      await checkAccess(response, sending);
      return await answerOf<TimelineFile>(await accepted(response));
    } finally {
      changes -= 1;
    }
  },
  /** Ends the run. Answers with what the reader had written that the agent had not read. */
  abort: async (id: string, onlyPending?: ReadonlyArray<string>): Promise<Array<UnreadMessage>> => {
    const { withdrawn } = await write<{ withdrawn?: Array<UnreadMessage> }>(
      `/agents/${id}/abort`,
      { onlyPending },
      TIMEOUT_MS,
      "POST",
      true,
    );
    return withdrawn ?? [];
  },
  /** Asks the model again at once, after a failure or instead of waiting for the next try. */
  retry: (id: string) => change(`/agents/${id}/retry`),
  stopTree: (id: string) =>
    write<{ stopped: Array<string>; ends?: Array<string>; warnings?: Array<string> }>(
      `/agents/${id}/stop`,
      { tree: true },
    ),
  /** The conversation was seen up to entry `through`; 0 marks it as unread. */
  seen: (id: string, through: number) => change(`/agents/${id}/seen`, { through }),
  pin: (id: string, pinned: boolean) => change(`/agents/${id}/pin`, { pinned }),
  /** The pinned families in this order, top first, by the agent at the head of each. */
  orderPins: (order: ReadonlyArray<string>) => change("/pin-order", { order }, "PUT"),
  /**
   * Out of sight until a time, or `news` for when it has some; null takes it back. With `pin` it goes to the top of the
   * list instead, and out of Focus until it has news. It was asked `heldFor` ms ago.
   */
  later: (id: string, until: number | "news" | null, pin = false, heldFor = 0) =>
    change(`/agents/${id}/later`, { until, pin, heldFor }),
  /** `stops` ends the work of it and those it started first, without which a busy one is not archived. */
  archive: (id: string, ends: ReadonlyArray<string>, stops: boolean) =>
    write<{ archived: Array<string>; warnings?: Array<string> }>(
      `/agents/${id}/archive`,
      { ends, stops },
      TIMEOUT_MS,
      "POST",
      true,
    ),
  unwatch: (id: string, url: string) => changeForSure(`/agents/${id}/watches`, { stop: url }),
  schedule: async (
    id: string,
    what: ScheduleAction,
    schedule: string,
  ): Promise<ScheduleOutcome> => {
    const response = await ask(`/agents/${id}/schedules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ [what]: schedule }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      keepalive: true,
    });
    if (response.status === 409) {
      const body: unknown = await response
        .clone()
        .json()
        .catch(() => undefined);
      const reason =
        body !== null && typeof body === "object" && "reason" in body ? body.reason : undefined;
      if (reason === "ended" || reason === "running") {
        return reason;
      }
    }
    await accepted(response);
    return "ok";
  },
  /** `url` opens the portal once, in this browser; `address` can be kept. */
  openPortal: (id: string, port: number) =>
    write<{ url: string; address: string }>(`/agents/${id}/portals`, { open: port }),
  closePortal: (id: string, port: number) => change(`/agents/${id}/portals`, { close: port }),
  restore: (id: string) => write<{ restored: Array<string> }>(`/agents/${id}/restore`),
  whoami: async (signal?: AbortSignal) => {
    const me = await read<Person>("/whoami", signal);
    confirmOwner(me?.owner);
    const next = me?.mapTileAttribution ?? "";
    if (next !== knownMapTileAttribution) {
      knownMapTileAttribution = next;
      for (const listener of mapTileListeners) {
        listener();
      }
    }
    return me;
  },
  workspace: () => read<Workspace>("/workspace"),
  setRecordsUse: (on: boolean) => write<{ on: boolean }>("/app-events", { on }, TIMEOUT_MS, "PUT"),
  setDefaultSharing: (sharing: Sharing) =>
    write<Workspace>("/workspace", { sharing }, TIMEOUT_MS, "PUT"),
  projects: async (): Promise<Array<ProjectRow>> =>
    (await read<{ projects: Array<ProjectRow> }>("/projects")).projects,
  affectedAgents: (id: string) => read<Array<AffectedAgent>>(`/projects/${id}/agents`),
  addProject: (of: ProjectChange & { name: string }) => write<AgentProject>("/projects", of),
  /** A `sharing` shares the agents in it so at once; null lets new ones follow the workspace. */
  changeProject: (id: string, of: ProjectChange) =>
    write<AgentProject>(`/projects/${id}`, of, TIMEOUT_MS, "PUT"),
  /** Its agents stay, in no project. */
  removeProject: (id: string) => remove(`/projects/${id}`),
  profiles: () => read<Array<ProfileRow>>("/profiles"),
  runners: () => read<Array<RunnerRecord>>("/runners"),
  createProfile: (name: string) => write<ProfileRow>("/profiles", { name }),
  deleteProfile: (name: string) => remove(`/profiles/${encodeURIComponent(name)}`),
  agentProfile: (id: string) => read<{ profile: string | null }>(`/agents/${id}/profile`),
  setAgentProfile: (id: string, profile: string | null) =>
    write<{ profile: string | null }>(`/agents/${id}/profile`, { profile }, TIMEOUT_MS, "PUT"),
  stopSandbox: (id: string) => write<{ ok: true; warning?: string }>(`/agents/${id}/stop-sandbox`),
  /** Puts an agent and the agents it started in a project, or in none with null. */
  move: (id: string, project: string | null) =>
    write<{ agents: Array<string>; sharing: Sharing }>(`/agents/${id}/project`, { project }),
  /** Shares an agent, and those it started, with the workspace. */
  share: (id: string, sharing: Sharing) =>
    write<{ agents: Array<string> }>(`/agents/${id}/sharing`, { sharing }),
  /** Adds a member, or changes the one with this id and lets them in again unless keepDisabled. What is left out stays. */
  setMember: (of: {
    owner: string;
    displayName?: string;
    email?: string;
    role?: Person["role"];
    keepDisabled?: true;
  }) => write<UserRecord>("/users", of),
  disableMember: (owner: string) =>
    write<UserRecord>(`/users/${encodeURIComponent(owner)}`, {}, TIMEOUT_MS, "DELETE"),
  signIns: () => read<Array<SignInRow>>("/logins"),
  /** Starts a sign-in; `method` picks one of the provider's ways when the usual one doesn't work. */
  startLogin: (provider: string, method?: string) =>
    write<LoginStep>("/logins", { provider, method }, PROVIDER_TIMEOUT_MS),
  loginStep: (id: string) => read<LoginStep>(`/logins/${id}`),
  answerLogin: (id: string, answer: string) =>
    write<LoginStep>(`/logins/${id}`, { answer }, PROVIDER_TIMEOUT_MS),
  cancelLogin: (id: string) => remove(`/logins/${id}`),
  /** Adds a model provider that Pi doesn't know, once it has listed its models unless they are named. */
  addProvider: (of: Omit<CustomProvider, "id"> & { key: string }) =>
    write<CustomProvider & { row: SignInRow }>("/providers", of, PROVIDER_TIMEOUT_MS),
  removeProvider: (id: string) => remove(`/providers/${encodeURIComponent(id)}`),
  credentials: () => read<Array<CredentialSummary>>("/credentials"),
  setKey: (name: string, key: string) =>
    write<{ credential?: CredentialSummary }>(
      `/credentials/${encodeURIComponent(name)}`,
      { type: "api_key", key },
      TIMEOUT_MS,
      "PUT",
    ),
  removeCredential: (name: string) => remove(`/credentials/${encodeURIComponent(name)}`),
  connectors: () => read<Array<Connection>>("/connectors"),
  directory: () => read<Directory>("/connectors/directory"),
  /** With `returns`, the sign-in ends on the settings instead of on a page that says how it went. */
  connect: (id: string, of: { key?: string; app?: OwnApp | "other"; returns: boolean }) =>
    write<ConnectResult>(`/connectors/${id}`, of, PROVIDER_TIMEOUT_MS),
  disconnect: (id: string) => remove(`/connectors/${id}`),
  /** The owner's own sign-in to Gmail, which sends what they approve. */
  connectSender: (id: string, of: { app?: OwnApp; returns: boolean }) =>
    write<{ authUrl?: string; needsApp?: SenderSetup }>(
      `/connectors/${id}/sender`,
      of,
      PROVIDER_TIMEOUT_MS,
    ),
  /** Starts a sign-in that an agent asked for. */
  signInFor: (id: string, of: { agent: string; for: "agents" | "send"; returns: boolean }) =>
    write<{ authUrl?: string }>(`/connectors/${id}/sign-in`, of, PROVIDER_TIMEOUT_MS),
  disconnectSender: (id: string) => remove(`/connectors/${id}/sender`),
  accounts: (id: string) => read<Array<ConnectorAccount>>(`/connectors/${id}/accounts`),
  addAccount: (id: string) =>
    write<Pick<ConnectResult, "authUrl">>(`/connectors/${id}/accounts`, {}, PROVIDER_TIMEOUT_MS),
  /** Adds a service of the directory or an MCP server by its address, or changes what agents may do with a connector. */
  addConnector: (
    id: string,
    of:
      | { url: string; description: string; auth: string; access: string }
      | { service: string; account?: string }
      | { access: string },
  ) => write<Connector>(`/connectors/${encodeURIComponent(id)}`, of, TIMEOUT_MS, "PUT"),
  details: () => read<ShownDetails>("/details"),
  /** Left out, a detail stays as it is; an empty phone or email is taken away. */
  setDetails: (of: Partial<Details>) => write<ShownDetails>("/details", of, TIMEOUT_MS, "PUT"),
  allSecrets: () => read<Array<SecretRow>>("/secrets"),
  /** Sets it for `repos`, or for every agent with `null`. Left out, `value`, `use` and who gets it (`moveTo`) stay. */
  setSecret: (
    name: string,
    repos: ReadonlyArray<string> | null,
    of: {
      value?: string;
      use?: SecretUse;
      createOnly?: true;
      moveTo?: ReadonlyArray<string> | null;
    },
  ) => write<SecretRow>(`/secrets/${name}${ofRepos(repos)}`, of, TIMEOUT_MS, "PUT"),
  removeSecret: (name: string, repos: ReadonlyArray<string> | null) =>
    remove(`/secrets/${name}${ofRepos(repos)}`),
};

/** The shell in an agent's sandbox, which it starts (`src/terminal.ts`). */
export function shellSocket(id: string, { cols, rows }: TerminalSize): WebSocket {
  const url = new URL(`/api/agents/${id}/terminal?cols=${cols}&rows=${rows}`, location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  checkOwner();
  return new WebSocket(url);
}

/** Opens a desktop socket. An explicit visit starts the desktop first, a reconnect does not. */
export async function desktopSocket(
  id: string,
  channel: DesktopChannel,
  wake: boolean,
  signal: AbortSignal,
): Promise<WebSocket> {
  if (wake) {
    await api.startDesktop(id, signal);
  }
  signal.throwIfAborted();
  const url = new URL(`/api/agents/${id}/desktop/${channel}?resume=1`, location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  checkOwner();
  return new WebSocket(url);
}
