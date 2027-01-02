import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import { FEATURES } from "../src/features/enabled.ts";
import { defineFeature, featureExtensions } from "../src/features/feature.ts";
import type { FeatureHost } from "../src/features/feature.ts";
import type { JsonValue } from "../src/parse.ts";
import { FEATURES as WITH_NOTES } from "./features/with-notes.ts";

const ctx = BACKGROUND_CONTEXT;

/** An agent's storage, as its features see it: each its own values. */
function hosts(target: FeatureHost["target"] = "sandbox") {
  const stored = new Map<string, JsonValue>();
  const hostFor = (name: string): FeatureHost => ({
    agent: { id: "a1", owner: "ann" },
    target,
    file: async (path) => ({ error: `Could not read ${path}` }),
    pageUse: async () => "Nothing recorded",
    howOwnerDecides: { read: async () => "", edit: async () => "" },
    kept: {
      get: (key) => stored.get(`${name}:${key}`),
      put: (key, value) => void stored.set(`${name}:${key}`, value),
      delete: (key) => void stored.delete(`${name}:${key}`),
    },
  });
  return { stored, hostFor };
}

const toolsOf = (extensions: ReturnType<typeof featureExtensions>) =>
  extensions.flatMap(({ tools }) => tools ?? []).map(({ name }) => name);

describe("what a deployment's agents can do", () => {
  it("comes from its list, each feature an extension of its own name", () => {
    const extensions = featureExtensions(FEATURES, hosts().hostFor);
    expect(extensions.map(({ name }) => name)).toEqual([
      "feedback",
      "audio",
      "page-use",
      "how-owner-decides",
      "codemode",
    ]);
    expect(toolsOf(extensions)).toEqual([
      "feedback",
      "read_audio",
      "page_use",
      "how_owner_decides",
      "codemode",
    ]);
  });

  it("takes a feature from outside beside its own, and leaves out one that doesn't apply to an agent", () => {
    const sandboxOnly = defineFeature({
      name: "sandbox-only",
      adds: ({ target }) => (target === "sandbox" ? { tools: [] } : undefined),
    });
    const names = (target: FeatureHost["target"]) =>
      featureExtensions([...WITH_NOTES, sandboxOnly], hosts(target).hostFor).map(
        ({ name }) => name,
      );
    expect(names("sandbox")).toEqual([
      "feedback",
      "audio",
      "page-use",
      "how-owner-decides",
      "codemode",
      "notes",
      "sandbox-only",
    ]);
    expect(names("runner")).toEqual([
      "feedback",
      "audio",
      "page-use",
      "how-owner-decides",
      "codemode",
      "notes",
    ]);
  });

  it("refuses two features of one name, and a name that could not key its values", () => {
    const one = defineFeature({ name: "notes", adds: () => ({}) });
    expect(() => featureExtensions([one, one], hosts().hostFor)).toThrow(
      "Two features are named notes",
    );
    const odd = defineFeature({ name: "My Notes", adds: () => ({}) });
    expect(() => featureExtensions([odd], hosts().hostFor)).toThrow("kebab case");
  });

  it("runs an outside feature's tool and prompt in an agent's harness, with values no other feature sees", async () => {
    const { stored, hostFor } = hosts();
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
    const models = createModels();
    models.setProvider(faux.provider);
    const registry = createRegistry();
    for (const extension of featureExtensions(WITH_NOTES, hostFor)) {
      registry.install(extension);
    }
    const pi = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
    const root = await pi.root(ctx, { agent: { model: { provider: "faux", modelId: "faux" } } });
    const prompts: Array<string> = [];
    const answering =
      (message: ReturnType<typeof fauxAssistantMessage>) =>
      (context: { messages: ReadonlyArray<{ role: string }> }) => {
        prompts.push(JSON.stringify(context.messages.filter(({ role }) => role === "system")));
        return message;
      };
    faux.setResponses([
      answering(
        fauxAssistantMessage(
          [fauxToolCall("note_keep", { text: " Staging deploys need the VPN. " })],
          { stopReason: "toolUse" },
        ),
      ),
      answering(fauxAssistantMessage("Noted.")),
      answering(fauxAssistantMessage("Through the VPN.")),
    ]);
    const first = await root.submit(
      { type: "input", content: "Remember how staging deploys." },
      ctx,
    );
    expect((await first.wait(ctx)).status).toBe("done");
    expect([...stored]).toEqual([["notes:lines", ["Staging deploys need the VPN."]]]);
    expect(hostFor("audio").kept.get("lines")).toBeUndefined();
    const second = await root.submit(
      { type: "input", content: "How do I deploy to staging?" },
      ctx,
    );
    expect((await second.wait(ctx)).status).toBe("done");
    expect(prompts[0]).not.toContain("- Staging deploys need the VPN.");
    expect(prompts[2]).toContain("- Staging deploys need the VPN.");
    await pi.close(ctx);
  });
});
