import type { AuthPrompt, Credential, Provider } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vite-plus/test";
import { namedToMeta } from "../src/meta-fetch.ts";
import { modelProvider } from "../src/models.ts";

const providerOf = async (id: string): Promise<Provider> => {
  const found = await modelProvider(id);
  if (found === undefined) {
    throw new Error(`no ${id}`);
  }
  return found;
};

/** What a person who answers in this order ends up with, and what requests are then made with. */
async function addKey(id: string, ...answers: ReadonlyArray<string>) {
  const { apiKey } = (await providerOf(id)).auth;
  const left = [...answers];
  const asked: Array<AuthPrompt["type"]> = [];
  const { signal } = new AbortController();
  const credential = await apiKey?.login?.({
    signal,
    prompt: async ({ type }) => {
      asked.push(type);
      return left.shift() ?? "";
    },
    notify: () => {},
  });
  const ctx = { env: async () => undefined, fileExists: async () => false };
  const used = await apiKey?.resolve({ ctx, signal, ...(credential && { credential }) });
  return { asked, credential, used };
}

describe("the clouds' models, by key alone", () => {
  it("asks for the Azure resource, by name or address, and for deployments with other names", async () => {
    const byName = await addKey("azure", "k-1", "my-resource", "");
    expect(byName.asked).toEqual(["secret", "text", "text"]);
    expect(byName.used).toMatchObject({
      auth: { apiKey: "k-1" },
      env: { AZURE_OPENAI_RESOURCE_NAME: "my-resource" },
    });
    const byAddress = await addKey("azure", "k-1", "r.services.ai.azure.com", "gpt-6.2-sol=sol");
    expect(byAddress.used?.env).toEqual({
      AZURE_OPENAI_BASE_URL: "https://r.services.ai.azure.com",
      AZURE_OPENAI_DEPLOYMENT_NAME_MAP: "gpt-6.2-sol=sol",
    });
    await expect(addKey("azure", "k-1", "http://r.example.test", "")).rejects.toThrow("https://");
    await expect(addKey("azure", "k-1", "", "")).rejects.toThrow("https://");
  });

  it("takes either kind of key for Bedrock, in a region", async () => {
    const bedrock = await addKey("amazon-bedrock", "bedrock", "b-1", "");
    expect(bedrock.asked).toEqual(["select", "secret", "text"]);
    expect(bedrock.used).toEqual({
      auth: { apiKey: "b-1" },
      env: { AWS_REGION: "us-east-1" },
    });
    const iam = await addKey("amazon-bedrock", "iam", "AKIA1", "s-1", "eu-west-2");
    expect(iam.credential).toEqual({
      type: "api_key",
      key: "s-1",
      env: { AWS_REGION: "eu-west-2", AWS_ACCESS_KEY_ID: "AKIA1" },
    });
    expect(iam.used).toEqual({
      auth: {},
      env: {
        AWS_REGION: "eu-west-2",
        AWS_ACCESS_KEY_ID: "AKIA1",
        AWS_SECRET_ACCESS_KEY: "s-1",
      },
    });
    await expect(addKey("amazon-bedrock", "bedrock", "b-1", "London")).rejects.toThrow(
      "London is no AWS region",
    );
  });

  it("offers Bedrock's models that take requests from the region", async () => {
    const provider = await providerOf("amazon-bedrock");
    const placesIn = (region: string) => {
      const credential: Credential = { type: "api_key", key: "b", env: { AWS_REGION: region } };
      const models = provider.filterModels?.(provider.getModels(), credential) ?? [];
      return new Set(models.map(({ id }) => id.split(".")[0]));
    };
    const london = placesIn("eu-west-2");
    expect([...london]).toEqual(expect.arrayContaining(["eu", "global", "anthropic"]));
    expect(["us", "apac", "au", "jp", "ca"].filter((place) => london.has(place))).toEqual([]);
    expect(placesIn("us-east-1").has("us")).toBe(true);
    expect(placesIn("ap-southeast-2").has("au")).toBe(true);
  });

  it("takes a Google Cloud key for Vertex", async () => {
    expect((await addKey("google-vertex", "g-1")).used?.auth).toEqual({ apiKey: "g-1" });
  });
});

it("names itself to Meta alone, which sends requests without a User-Agent elsewhere", async () => {
  const sent: Array<[string, string | null]> = [];
  const send = namedToMeta(async (input, init) => {
    const { url, headers } = new Request(input, init);
    sent.push([url, headers.get("user-agent")]);
    return new Response();
  });
  await send("https://auth.meta.com/oidc/device/token/", { method: "POST", body: "a=b" });
  await send("https://api.meta.ai/v1/responses", { headers: { "user-agent": "own" } });
  await send("https://api.x.ai/v1/models");
  expect(sent).toEqual([
    ["https://auth.meta.com/oidc/device/token/", "cloud-agents"],
    ["https://api.meta.ai/v1/responses", "own"],
    ["https://api.x.ai/v1/models", null],
  ]);
});
