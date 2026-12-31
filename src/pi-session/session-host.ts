import { AgentDoc, configure } from "@earendil-works/pi-durable";
import type { AgentChange, EntryRecord, Harness, Wake } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { imageLimits } from "@earendil-works/pi-durable/tools";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  BACKGROUND_CONTEXT,
  collectedByKey,
  contribute,
  createHost,
  defineFacet,
  epochNow,
  epochOf,
  epochPlus,
  Session,
  until,
  webSocketLink,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import type {
  Context,
  Ctx,
  Host,
  PiRoamPrincipal,
  SessionId,
  StoreSelf,
  WebSocketLike,
} from "@earendil-works/pi-roam/v1";
import { conversationId, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { WorkerBusy, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
  HeldThings,
  SessionHarness,
  SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import type { Deadline, KnownSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { MentionExpanders, SlashRewrites } from "@earendil-works/pi-roam/v1/worker/mentions";
import type { MentionExpanderEntry } from "@earendil-works/pi-roam/v1/worker/mentions";
import { fileMentionWorker } from "pi-roam-plugins/files/file-expansion.ts";
import { serveShownThings } from "pi-roam-plugins/harness/shown-things.ts";
import { serveExpansion } from "pi-roam-plugins/mentions/expansion.ts";
import idleStop from "pi-roam-plugins/runner/worker.ts";
import { serveMentions } from "pi-roam-plugins/mentions/mentions-object.ts";
import { partyExpander } from "pi-roam-plugins/mentions/party.ts";
import { workspaceExpander } from "pi-roam-plugins/mentions/workspace.ts";
import { serveAgentConversation } from "pi-roam-plugins/sessions/agent-conversation.ts";
import { serveNaming } from "pi-roam-plugins/sessions/naming.ts";
import { serveReporter } from "pi-roam-plugins/sessions/reporter.ts";
import { sessionMentionWorker } from "pi-roam-plugins/sessions/session-expansion.ts";
import { serveSessionControl } from "pi-roam-plugins/sessions/session-control.ts";
import { serveSettings } from "pi-roam-plugins/sessions/settings.ts";
import { serveStart } from "pi-roam-plugins/sessions/start.ts";
import { parseThinking, selectModel } from "../models";
import { formatError, isJsonObject } from "../parse";
import { AgentThings } from "./agent-things";
import { withPictures } from "./pictures";
import { withFittingImages } from "./mention-images";

// agent-default (not a user rule): 2026-12-22 — how long a silent connection to Pi stays open.
const HEARTBEAT_CLOSE_MS = 60_000;
const MENTIONS_MS = 60_000;

export type SessionSource = {
  readonly durable: Harness;
  /** How long the connection stays open once nothing of Pi's uses it and the agent does not work. */
  readonly idleMs: number;
  /** Whether the agent has a provider of this name, so its models can run here. */
  readonly hasProvider: (provider: string) => boolean;
  readonly model: (provider: string, id: string) => Model<Api> | undefined;
  readonly env: () => ExecutionEnv;
  /** An entry with the image data its transcript only refers to. */
  readonly withImageData: (entry: EntryRecord) => Promise<EntryRecord>;
  readonly onMessage: (text: string) => void;
  /** The model chosen last for the main conversation, by Pi or by another client. */
  readonly choice: ChoiceKeeper;
  readonly onWake: (listener: (wake: Wake) => void) => () => void;
  readonly onError: (what: string, error: unknown) => void;
};

export type Choice = { provider: string; model: string; thinking: string };

export type ChoiceKeeper = {
  /** What another client chose and Pi doesn't show yet. */
  readonly elsewhere: () => Choice | undefined;
  /** What Pi's own setting last was. */
  readonly inPi: () => Choice | undefined;
  readonly fromPi: (choice: Choice) => Promise<void>;
  readonly onElsewhere: (listener: () => void) => () => void;
};

export const isSameChoice = (one: Choice, other: Choice | undefined): boolean =>
  one.provider === other?.provider && one.model === other.model && one.thinking === other.thinking;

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
      { name: "pi.mentions", facet: mentionsFacet },
      { name: "pi.runner", facet: idleStop },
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

/** What Pi reads of a message's mentions and attached files. Skills, models and things need parts not served here. */
const mentionsFacet = defineFacet((host, self) => {
  host.serve(MentionExpanders, {
    compose: (table, context) =>
      collectedByKey<MentionExpanderEntry>(
        table,
        (entry) => entry.type.name,
        (problem) => context.report(problem),
      ),
  });
  host.serve(SlashRewrites, { compose: () => null });
  serveExpansion(host);
  serveMentions(host);
  fileMentionWorker(self);
  partyExpander(self);
  sessionMentionWorker(self);
  workspaceExpander(self);
});

function harnessFacet(session: SessionId, host: Host<PiRoamPrincipal>, source: SessionSource) {
  return defineFacet((facet) => {
    facet.serve(WorkerRuntime, {
      compose: () => runtimeOf(session, host, source.idleMs),
    });
    facet.serve(WorkerBusy, {
      compose: (table) => table.reduce((sum, { value }) => sum + value, 0),
    });
    facet.serve(SessionSettings, { compose: (table) => table[0]?.value ?? null });
    facet.serve(HeldThings, { compose: () => null });
    facet.serve(SessionHarness, { compose: (table) => table[0]?.value });
    serveShownThings(facet);
    contribute(facet, "pi.harness.cloud", (self) => contributeHarness(self, session, source));
  });
}

function runtimeOf(session: SessionId, host: Host<PiRoamPrincipal>, idleMs: number): WorkerRuntime {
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
    idleMs,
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

type SettingsSyncState =
  | { readonly kind: "unapplied" }
  | { readonly kind: "applied"; readonly settings: unknown }
  | { readonly kind: "failed"; readonly settings: unknown; readonly error: string };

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
  const here = self.get(Workspace, { workspace: session });
  const wake = durable.wake();
  const active = self.writable(wake.active);
  const deadline = self.writable<Deadline>(deadlineOf(wake));
  // Unlike a worker on Pi's machine, the agent wakes itself at its deadline: only its work keeps Pi connected.
  self.contribute(
    WorkerBusy,
    self.derive([active], ([now]) => (now ? 1 : 0)),
  );
  const given = self.get(AgentThings, { session }).things;
  const changes = self.writable(0);
  self.open(
    async () => source.choice.onElsewhere(() => changes.set(changes.value + 1)),
    (unsubscribe) => unsubscribe(),
  );
  const applied = self.writable<SettingsSyncState>({ kind: "unapplied" });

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

  const choiceOf = async (chosen: ModelChoice, context: Ctx<PiRoamPrincipal>): Promise<Choice> => {
    const { model, thinkingLevel } = await agentChange(chosen, context);
    return {
      provider: model?.provider ?? "",
      model: model?.modelId ?? "",
      thinking: thinkingLevel ?? "",
    };
  };

  /** Pi's name for `choice`, if it offers that model through the same provider. */
  const offeredInPi = async (choice: Choice, context: Ctx<PiRoamPrincipal>) => {
    const rows = (await models.list?.({}, context)) ?? [];
    const thinking = parseThinking(choice.thinking);
    for (const { provider, models: offered } of rows) {
      const found = offered.find(({ model }) => model === choice.model);
      if (found !== undefined && thinking !== undefined) {
        const chosen: ModelChoice = { provider, model: found.model, thinking };
        if ((await choiceOf(chosen, context)).provider === choice.provider) {
          return chosen;
        }
      }
    }
    return undefined;
  };

  const showInPi = async (choice: Choice, main: ConversationKey, context: Ctx<PiRoamPrincipal>) => {
    const { rows } = await until(given, (now) => now !== undefined, context);
    const thing = rows.find((row) => row.kind === AgentKind.name && row.depth === 0)?.thing;
    const chosen = await offeredInPi(choice, context);
    if (thing !== undefined && chosen !== undefined) {
      const agent = await context.get(AgentKind.contract, { workspace: session, thing });
      await until(agent.state, (state) => state.kind !== "loading", context);
      await agent.setModel?.({ conversation: main, model: chosen }, context);
    }
  };

  /** Whether another client chose the main conversation's model since Pi last did, which Pi is then told. */
  const chosenElsewhere = async (known: KnownSettings, context: Ctx<PiRoamPrincipal>) => {
    const own = known.conversations.get(known.main)?.model ?? known.model;
    if (own === null) {
      return false;
    }
    const inPi = await choiceOf(own, context);
    const elsewhere = source.choice.elsewhere();
    const before = source.choice.inPi();
    const changedInPi = before !== undefined && !isSameChoice(inPi, before);
    if (elsewhere === undefined || isSameChoice(inPi, elsewhere) || changedInPi) {
      await source.choice.fromPi(inPi);
      return false;
    }
    await showInPi(elsewhere, known.main, context);
    return true;
  };

  const apply = async (known: KnownSettings, context: Ctx<PiRoamPrincipal>) => {
    const choices = new Map<ConversationKey, ModelChoice>();
    if (known.model !== null) {
      choices.set(known.main, known.model);
    }
    for (const [key, own] of known.conversations) {
      if (own.model !== null && own.model !== undefined) {
        choices.set(key, own.model);
      }
    }
    if (await chosenElsewhere(known, context)) {
      choices.delete(known.main);
    }
    const changes = await Promise.all(
      [...choices].map(
        async ([key, choice]) => [conversationId(key), await agentChange(choice, context)] as const,
      ),
    );
    await durable.commit(async (tx) => {
      for (const [id, change] of changes) {
        if ((await tx.conversation(id)) !== undefined) {
          const current = await tx.doc(AgentDoc, id);
          const model =
            change.model &&
            selectModel(
              change.model,
              change.thinkingLevel && change.thinkingLevel !== current.thinkingLevel
                ? { thinking: change.thinkingLevel }
                : {},
              current.model,
            );
          await configure(tx, id, { ...change, model });
        }
      }
    }, context);
  };

  const follow = async (value: unknown, context: Ctx<PiRoamPrincipal>) => {
    const known = knownOf(settings.value);
    if (known === undefined) {
      return;
    }
    try {
      await apply(known, context);
      applied.set({ kind: "applied", settings: value });
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      source.onError("pi session settings", error);
      applied.set({ kind: "failed", settings: value, error: formatError(error) });
    }
  };
  self.on(settings, ({ value }, context) => follow(value, context));
  self.on(
    self.derive([changes, settings], ([count]) => count),
    (_change, context) => follow(settings.value, context),
  );

  const ready = async (context: Context): Promise<KnownSettings> => {
    const latest = await until(
      applied,
      (now) => now.kind !== "unapplied" && now.settings === settings.value,
      context,
    );
    if (latest.kind === "failed") {
      throw new Error(latest.error);
    }
    const known = knownOf(settings.value);
    if (known === undefined) {
      throw new Error("this session has no settings");
    }
    await until(here.info, (info) => info !== undefined, context);
    return known;
  };

  self.contribute(SessionHarness, {
    durable: withPictures(durable, source.withImageData),
    closing: false,
    active,
    deadline,
    locations: self.derive([settings], ([now]) => {
      const known = knownOf(now);
      return known?.location ? { [known.main]: known.location } : {};
    }),
    objects: {
      here,
      get agent(): never {
        throw new Error("a cloud session does not hold its agent thing");
      },
      given: async () => "not-given",
    },
    location: async (conversation) => {
      const known = knownOf(settings.value);
      return known?.conversations.get(conversation)?.location ?? known?.location ?? undefined;
    },
    env: async ({ machine }) =>
      machine === knownOf(settings.value)?.location?.machine ? source.env() : undefined,
    ready: async (context) => void (await ready(context)),
    submit: async (
      conversation,
      { text, requestId, author, whenBusy, mentions, entry, chat },
      context,
    ) => {
      const { main } = await ready(context);
      const key = conversation ?? main;
      const target = await durable.conversation(conversationId(key), context);
      if (target === undefined) {
        throw new Error(`no conversation ${key}`);
      }
      // agent-default (not a user rule): 2026-12-22 — longest to read what a message mentions.
      const deadline = epochPlus(epochNow(), MENTIONS_MS);
      const said = (await mentions?.(deadline, context)) ?? { text, mentions: [] };
      const { model } = await target.agent(context);
      const limits = imageLimits(
        model === undefined ? undefined : source.model(model.provider, model.modelId),
      );
      const read = await withFittingImages(said.mentions, limits);
      const draft = inputDraft(author, said.text, read, entry, chat);
      const { id } = await target.submit({ ...draft, requestId, whenBusy }, context);
      source.onMessage(text);
      return id;
    },
  });
}
