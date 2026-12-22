import { configure } from "@earendil-works/pi-durable";
import type { AgentChange, Harness, Wake } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import {
  BACKGROUND_CONTEXT,
  contribute,
  createHost,
  defineFacet,
  epochOf,
  Session,
  until,
  webSocketLink,
} from "@earendil-works/pi-roam/v1";
import type {
  Context,
  Host,
  PiRoamPrincipal,
  SessionId,
  StoreSelf,
  WebSocketLike,
} from "@earendil-works/pi-roam/v1";
import { conversationId, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { WorkerBusy, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
  HeldThings,
  SessionHarness,
  SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import type { Deadline, KnownSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { serveShownThings } from "pi-roam-plugins/harness/shown-things.ts";
import { serveAgentConversation } from "pi-roam-plugins/sessions/agent-conversation.ts";
import { serveNaming } from "pi-roam-plugins/sessions/naming.ts";
import { serveReporter } from "pi-roam-plugins/sessions/reporter.ts";
import { serveSessionControl } from "pi-roam-plugins/sessions/session-control.ts";
import { serveSettings } from "pi-roam-plugins/sessions/settings.ts";
import { serveStart } from "pi-roam-plugins/sessions/start.ts";
import { formatError, isJsonObject } from "../parse";

// agent-default (not a user rule): 2026-12-22 — how long a silent connection to Pi stays open.
const HEARTBEAT_CLOSE_MS = 60_000;

export type SessionSource = {
  readonly durable: Harness;
  /** Whether the agent has a provider of this name, so its models can run here. */
  readonly hasProvider: (provider: string) => boolean;
  readonly env: () => ExecutionEnv;
  readonly onMessage: (text: string) => void;
  readonly onWake: (listener: (wake: Wake) => void) => () => void;
  readonly onError: (what: string, error: unknown) => void;
};

export type SessionConnection = { close(): Promise<void> };

function principalKey(principal: PiRoamPrincipal): string {
  switch (principal.kind) {
    case "person":
      return `person:${principal.person}`;
    case "worker":
      return `worker:${principal.session}`;
    default:
      return principal.kind;
  }
}

/** Serves Pi's session protocol for one agent's harness, so Pi's own coding chat works against it. */
export async function connectSession(
  id: string,
  socket: WebSocketLike,
  source: SessionSource,
): Promise<SessionConnection> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Pi Roam brands session ids and exports no parser; the Worker checked this one's form.
  const session = id as SessionId;
  const host = createHost<PiRoamPrincipal>({
    address: Session({ session }),
    principal: { kind: "worker", session },
    principalKey,
    heartbeat: { close: HEARTBEAT_CLOSE_MS },
    onError: (error) => source.onError("pi session", error),
  });
  host.connect(
    webSocketLink(socket),
    { principal: { kind: "server" }, trusted: true },
    BACKGROUND_CONTEXT,
  );
  const report = await host.load(
    [
      { name: "pi.harness", facet: harnessFacet(session, host, source) },
      { name: "pi.sessions", facet: sessionsFacet },
    ],
    BACKGROUND_CONTEXT,
  );
  for (const failure of report.failed) {
    source.onError(`pi session: ${failure.plugin}`, failure.error);
  }
  return { close: () => host.close(BACKGROUND_CONTEXT) };
}

const sessionsFacet = defineFacet((host) => {
  serveStart(host);
  serveSettings(host);
  serveReporter(host);
  serveAgentConversation(host);
  serveSessionControl(host);
  serveNaming(host);
});

function harnessFacet(session: SessionId, host: Host<PiRoamPrincipal>, source: SessionSource) {
  return defineFacet((facet) => {
    facet.serve(WorkerRuntime, {
      compose: () => runtimeOf(session, host),
    });
    facet.serve(WorkerBusy, { compose: () => 0 });
    facet.serve(SessionSettings, { compose: (table) => table[0]?.value ?? null });
    facet.serve(HeldThings, { compose: () => null });
    facet.serve(SessionHarness, { compose: (table) => table[0]?.value });
    serveShownThings(facet);
    contribute(facet, "pi.harness.cloud", (self) => contributeHarness(self, session, source));
  });
}

function runtimeOf(session: SessionId, host: Host<PiRoamPrincipal>): WorkerRuntime {
  let ending = false;
  const steps = new Set<(context: Context) => Promise<void>>();
  const close = () => void host.close(BACKGROUND_CONTEXT);
  return {
    session,
    host,
    get store(): never {
      throw new Error("a cloud session has no Pi store of its own");
    },
    get images(): never {
      throw new Error("a cloud session fits images in its own agent");
    },
    dir: "/",
    idleMs: Number.MAX_SAFE_INTEGER,
    codemode: { worker: undefined },
    close,
    end: () => {
      if (ending) {
        return;
      }
      ending = true;
      void Promise.allSettled([...steps].map((step) => step(BACKGROUND_CONTEXT))).then(close);
    },
    atEnd: (step) => {
      steps.add(step);
      return () => void steps.delete(step);
    },
    get ending() {
      return ending;
    },
  };
}

function deadlineOf(wake: Wake): Deadline {
  return { wakeAt: wake.at === undefined ? undefined : epochOf(wake.at) };
}

function knownOf(settings: SessionSettings | undefined | null): KnownSettings | undefined {
  return settings?.known === true ? settings : undefined;
}

function contributeHarness(
  self: StoreSelf<PiRoamPrincipal>,
  session: SessionId,
  source: SessionSource,
): void {
  const { durable } = source;
  const settings = self.registry(SessionSettings);
  const models = self.get(SessionModels, { workspace: session, agents: "own" });
  const wake = durable.wake();
  const active = self.writable(wake.active);
  const deadline = self.writable<Deadline>(deadlineOf(wake));
  const applied = self.writable<{ settings: unknown; error?: string }>({ settings: undefined });

  self.open(
    async () =>
      source.onWake((now) => {
        active.set(now.active);
        deadline.set(deadlineOf(now));
      }),
    (unsubscribe) => unsubscribe(),
  );

  const agentChange = async (choice: ModelChoice, context: Context): Promise<AgentChange> => {
    if (models.definition === undefined) {
      throw new Error("Pi does not let this session read its models");
    }
    const definition: unknown = await models.definition(
      { provider: choice.provider, model: choice.model },
      context,
    );
    if (
      !isJsonObject(definition) ||
      typeof definition["provider"] !== "string" ||
      typeof definition["id"] !== "string"
    ) {
      throw new Error(`Pi gave no definition of ${choice.model}`);
    }
    if (!source.hasProvider(definition["provider"])) {
      throw new Error(
        `Cloud sessions can't use ${choice.model}: they have no such model provider.`,
      );
    }
    return {
      model: { provider: definition["provider"], modelId: definition["id"] },
      thinkingLevel: choice.thinking,
    };
  };

  const apply = async (known: KnownSettings, context: Context) => {
    const choices = new Map<ConversationKey, ModelChoice>();
    if (known.model !== null) {
      choices.set(known.main, known.model);
    }
    for (const [key, own] of known.conversations) {
      if (own.model !== null && own.model !== undefined) {
        choices.set(key, own.model);
      }
    }
    const changes = await Promise.all(
      [...choices].map(
        async ([key, choice]) => [conversationId(key), await agentChange(choice, context)] as const,
      ),
    );
    await durable.commit(async (tx) => {
      for (const [id, change] of changes) {
        if ((await tx.conversation(id)) !== undefined) {
          await configure(tx, id, change);
        }
      }
    }, context);
  };

  self.on(settings, async ({ value }, context) => {
    const known = knownOf(value);
    if (known === undefined) {
      return;
    }
    try {
      await apply(known, context);
      applied.set({ settings: value });
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      source.onError("pi session settings", error);
      applied.set({ settings: value, error: formatError(error) });
    }
  });

  const ready = async (context: Context): Promise<KnownSettings> => {
    const latest = await until(
      applied,
      (now) => now.settings !== undefined && now.settings === settings.value,
      context,
    );
    if (latest.error !== undefined) {
      throw new Error(latest.error);
    }
    const known = knownOf(settings.value);
    if (known === undefined) {
      throw new Error("this session has no settings");
    }
    return known;
  };

  self.contribute(SessionHarness, {
    durable,
    closing: false,
    active,
    deadline,
    locations: self.derive([settings], ([now]) => {
      const known = knownOf(now);
      return known?.location ? { [known.main]: known.location } : {};
    }),
    objects: undefined,
    location: async (conversation) => {
      const known = knownOf(settings.value);
      return known?.conversations.get(conversation)?.location ?? known?.location ?? undefined;
    },
    env: async () => source.env(),
    ready: async (context) => void (await ready(context)),
    submit: async (conversation, { text, requestId, author, whenBusy, entry, chat }, context) => {
      const { main } = await ready(context);
      const key = conversation ?? main;
      const target = await durable.conversation(conversationId(key), context);
      if (target === undefined) {
        throw new Error(`no conversation ${key}`);
      }
      const draft = inputDraft(author, text, [], entry, chat);
      const { id } = await target.submit({ ...draft, requestId, whenBusy }, context);
      source.onMessage(text);
      return id;
    },
  });
}
