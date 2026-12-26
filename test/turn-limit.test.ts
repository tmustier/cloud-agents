import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import type { Conversation } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { expect, it } from "vite-plus/test";
import { removeTurnLimits } from "../src/turn-limit.ts";

const LIMIT = 3;
const ROUNDS = 7;

it("lets a run go on past the limit its conversation was created with", async () => {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "test",
      tools: [
        defineTool({
          name: "look",
          description: "Looks",
          parameters: obj({}),
          execute: async () => ({ output: [{ type: "text", text: "seen" }] }),
        }),
      ],
    }),
  );
  const pi = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
  const model = faux.getModel();
  const agent = { model: { provider: model.provider, modelId: model.id }, maxTurns: LIMIT };
  const conversations = [
    await pi.root(BACKGROUND_CONTEXT, { agent }),
    await pi.createConversation({ ownership: { kind: "ownerless" }, agent }, BACKGROUND_CONTEXT),
  ];
  const run = async (conversation: Conversation) => {
    faux.setResponses([
      ...Array.from({ length: ROUNDS }, () =>
        fauxAssistantMessage([fauxToolCall("look", {})], { stopReason: "toolUse" }),
      ),
      fauxAssistantMessage("Done."),
    ]);
    const submission = await conversation.submit(
      { type: "input", content: "Look." },
      BACKGROUND_CONTEXT,
    );
    return submission.wait(BACKGROUND_CONTEXT);
  };

  for (const conversation of conversations) {
    expect(await run(conversation)).toMatchObject({ status: "unanswered", reason: "turn_limit" });
  }
  await removeTurnLimits(pi, BACKGROUND_CONTEXT);
  for (const conversation of conversations) {
    expect(await run(conversation)).toMatchObject({ status: "done" });
    expect((await conversation.agent(BACKGROUND_CONTEXT)).model?.modelId).toBe(model.id);
  }
});
