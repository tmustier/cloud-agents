import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import type { Edit } from "../how-owner-decides";
import type { UseWindow } from "../page-use";
import type { JsonValue } from "../parse";

type ToolContext = Parameters<ToolRegistration["execute"]>[2];

/** What an agent gives a feature: who it is, where it works, its files, and a place for the feature's own values. */
export type FeatureHost = {
  readonly agent: {
    readonly id: string;
    readonly owner: string;
    /** The agent that started it, when one did. */
    readonly parentId?: string | undefined;
  };
  /** Where its commands run and its files are: a sandbox of its own, or one of its owner's machines through a runner. */
  readonly target: "sandbox" | "runner";
  /** A file on that machine, or why it can't be read. */
  readonly file: (
    path: string,
    context: ToolContext,
  ) => Promise<{ bytes: Uint8Array; name: string } | { error: string }>;
  /** How the agent's owner used the web page, in words, from what it recorded while they have that on. */
  readonly pageUse: (window: UseWindow) => Promise<string>;
  /** The text about how the agent's owner decides, as it is now, and changes to it, which the owner approves first. */
  readonly howOwnerDecides: {
    read: () => Promise<string>;
    edit: (edits: ReadonlyArray<Edit>) => Promise<string | Error>;
  };
  /** The feature's own values, kept with the agent for as long as it lives. No other feature reads them. */
  readonly kept: {
    get(key: string): JsonValue | undefined;
    put(key: string, value: JsonValue): void;
    delete(key: string): void;
  };
};

/**
 * One thing a deployment's agents can do. A deployment has the features in its list (`src/features/enabled.ts`, or the
 * file `CLOUD_AGENTS_FEATURES` names when the Worker is built), and each of its agents gets them as it starts.
 */
export type AgentFeature = {
  /** In kebab case. It names the feature's extension and its kept values, so a new name starts without the old ones. */
  readonly name: string;
  /**
   * What it adds to an agent, in Pi Durable's own terms: tools, sections of the system prompt, hooks, wraps and tasks.
   * `undefined` leaves this agent without it, such as a feature for sandboxes on an agent that works through a runner.
   */
  readonly adds: (host: FeatureHost) => Omit<Extension, "name"> | undefined;
};

export const defineFeature = (feature: AgentFeature): AgentFeature => feature;

/** What `features` add to an agent, in the list's order. `hostFor` answers the host of the feature of that name. */
export function featureExtensions(
  features: ReadonlyArray<AgentFeature>,
  hostFor: (name: string) => FeatureHost,
): Array<Extension> {
  const names = new Set<string>();
  return features.flatMap((feature) => {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(feature.name)) {
      throw new Error(`A feature's name is in kebab case: ${JSON.stringify(feature.name)}`);
    }
    if (names.has(feature.name)) {
      throw new Error(`Two features are named ${feature.name}`);
    }
    names.add(feature.name);
    const added = feature.adds(hostFor(feature.name));
    return added === undefined ? [] : [{ ...added, name: feature.name }];
  });
}
