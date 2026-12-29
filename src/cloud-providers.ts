import { envApiKeyAuth } from "@earendil-works/pi-ai";
import type { ApiKeyAuth, Credential, Provider, ProviderEnv } from "@earendil-works/pi-ai";

/** `provider`, whose key `apiKey` asks for in place of a login of the machine Pi runs on. */
const keyed = (provider: Provider, apiKey: ApiKeyAuth): Provider => ({
  ...provider,
  auth: { apiKey },
});

/** Azure, asking with the key for the resource that has the models, which Pi otherwise reads from its environment. */
export function azureByKey(provider: Provider): Provider {
  const auth = envApiKeyAuth("Azure API key", []);
  return keyed(provider, {
    ...auth,
    login: async (person) => {
      const key = await person.prompt({ type: "secret", message: "Enter Azure API key" });
      const where = await person.prompt({
        type: "text",
        message: "Enter the resource’s name or address",
        placeholder: "https://my-resource.openai.azure.com",
      });
      const names = await person.prompt({
        type: "text",
        message: "Deployments not named after their model (blank for none)",
        placeholder: "gpt-6.2-sol=my-sol, gpt-6-luna=my-luna",
      });
      return { type: "api_key", key, env: { ...resourceAt(where.trim()), ...named(names.trim()) } };
    },
  });
}

function resourceAt(where: string): ProviderEnv {
  if (/^[\w-]+$/.test(where)) {
    return { AZURE_OPENAI_RESOURCE_NAME: where };
  }
  const url = where.includes("://") ? where : `https://${where}`;
  if (!URL.canParse(url) || !url.startsWith("https://")) {
    throw new Error("The resource needs a name, or an address that starts with https://.");
  }
  return { AZURE_OPENAI_BASE_URL: url };
}

const named = (names: string): ProviderEnv =>
  names === "" ? {} : { AZURE_OPENAI_DEPLOYMENT_NAME_MAP: names };

const DEFAULT_REGION = "us-east-1";

/** Amazon Bedrock, by one of its own API keys or an IAM access key, in a region of the owner's. */
export function bedrockByKey(provider: Provider): Provider {
  return {
    ...keyed(provider, {
      name: "Amazon Bedrock key",
      login: async (person) => {
        const by = await person.prompt({
          type: "select",
          message: "Which kind of key?",
          options: [
            { id: "bedrock", label: "Bedrock API key" },
            { id: "iam", label: "IAM access key" },
          ],
        });
        const id =
          by === "iam"
            ? (await person.prompt({ type: "text", message: "Enter the access key ID" })).trim()
            : undefined;
        const key = await person.prompt({
          type: "secret",
          message: id === undefined ? "Enter the Bedrock API key" : "Enter the secret access key",
        });
        const region = (
          await person.prompt({
            type: "text",
            message: `Region (blank for ${DEFAULT_REGION})`,
            placeholder: DEFAULT_REGION,
          })
        ).trim();
        if (region !== "" && !/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region)) {
          throw new Error(`${region} is no AWS region, such as ${DEFAULT_REGION}.`);
        }
        return {
          type: "api_key",
          key,
          env: {
            AWS_REGION: region || DEFAULT_REGION,
            ...(id !== undefined && { AWS_ACCESS_KEY_ID: id }),
          },
        };
      },
      resolve: async ({ credential }) => {
        if (credential?.key === undefined) {
          return undefined;
        }
        const { key } = credential;
        const env: ProviderEnv = { AWS_REGION: DEFAULT_REGION, ...credential.env };
        return env["AWS_ACCESS_KEY_ID"] !== undefined
          ? { auth: {}, env: { ...env, AWS_SECRET_ACCESS_KEY: key } }
          : { auth: { apiKey: key }, env };
      },
    }),
    filterModels: (models, credential) =>
      models.filter(({ id }) => isServedIn(regionOf(credential), id)),
  };
}

const regionOf = (credential: Credential | undefined): string =>
  (credential?.type === "api_key" ? credential.env?.["AWS_REGION"] : undefined) ?? DEFAULT_REGION;

/** The regions each cross-region inference profile takes requests from, by what its name begins with. */
// https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-support.html
const SERVED: ReadonlyMap<string, RegExp> = new Map([
  ["us", /^(?:us|ca)-/],
  ["ca", /^ca-/],
  ["eu", /^eu-/],
  ["apac", /^ap-/],
  ["au", /^ap-southeast-[24]$/],
  ["jp", /^ap-northeast-[13]$/],
]);

const isServedIn = (region: string, id: string): boolean =>
  SERVED.get(id.split(".")[0] ?? "")?.test(region) ?? true;

/** Google Vertex AI, by a Google Cloud API key. */
export const vertexByKey = (provider: Provider): Provider =>
  keyed(provider, envApiKeyAuth("Google Cloud API key", []));
