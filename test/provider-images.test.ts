import type { Message } from "@earendil-works/pi-ai";
import { createModels, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { providerWithImages, storedBlock } from "../src/images.ts";
import type { ImageStore } from "../src/images.ts";
import { modelProviders } from "../src/models.ts";

const kept = new Map<string, string>();
const store: ImageStore = {
  save: (id, data) => void kept.set(id, data),
  async *read(id) {
    yield kept.get(id) ?? "";
  },
  warm: async () => {},
  carried: () => {},
};

const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

const SETTINGS = {
  AZURE_OPENAI_RESOURCE_NAME: "r",
  CLOUDFLARE_ACCOUNT_ID: "a",
  CLOUDFLARE_GATEWAY_ID: "g",
};

afterEach(() => vi.unstubAllGlobals());

/** Of each way that a provider is asked, one model that takes images. */
const waysToAsk = async () =>
  [
    ...new Map(
      (await modelProviders()).toReversed().flatMap((provider) =>
        provider
          .getModels()
          .filter(({ input }) => input.includes("image"))
          .map((model) => [model.api, { provider, model }] as const),
      ),
    ).values(),
  ].map(({ provider, model }) => ({ api: model.api, provider, model }));

it.each(await waysToAsk())(
  "puts the image itself in a request by $api",
  async ({ provider, model }) => {
    vi.stubGlobal(
      "FixedLengthStream",
      class extends TransformStream {
        constructor() {
          super();
        }
      },
    );
    const credentials = new InMemoryCredentialStore();
    const token = `x.${btoa(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "a" } }))}.x`;
    await credentials.modify(provider.id, async () =>
      provider.auth.apiKey === undefined
        ? { type: "oauth", access: token, refresh: "r", expires: Date.now() + 1e9 }
        : { type: "api_key", key: "k", env: SETTINGS },
    );
    const models = createModels({ credentials });
    models.setProvider(providerWithImages(provider, store));
    const image = { type: "image" as const, mimeType: "image/png", data: PIXEL };
    const reordered = { type: "image" as const, data: PIXEL, mimeType: "image/png" };
    const messages: Array<Message> = [
      {
        role: "user",
        content: [storedBlock(image, store), storedBlock(reordered, store)],
        timestamp: 0,
      },
    ];
    const sent: Array<string> = [];
    const listen: typeof fetch = async (_input, init) => {
      sent.push(await new Response(init?.body).text());
      return new Response("{}", { status: 400 });
    };
    await models.completeSimple(
      model,
      { messages },
      {
        maxRetries: 0,
        ...(model.api !== "bedrock-converse-stream" && { fetch: listen }),
        onPayload: (payload) => {
          if (model.api === "bedrock-converse-stream") {
            sent.push(
              JSON.stringify(payload, (_, value: unknown) =>
                ArrayBuffer.isView(value)
                  ? Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64")
                  : value,
              ),
            );
            throw new Error("Not sent");
          }
          return undefined;
        },
      },
    );
    expect(sent.join("\n").split(PIXEL)).toHaveLength(3);
    expect(sent.join("\n")).not.toContain("stored:");
  },
);
