import { createModels } from "@earendil-works/pi-ai";
import type { Credential } from "@earendil-works/pi-ai";
import { modelProviders } from "../models";
import { MODELS } from "./fixture";
import { parseTrial, runTrial, trialInstructions } from "./run";
import { hasReference } from "./surface";
import { isToolCase } from "./tools";
import type { ChoiceSurface } from "./surface";

declare const WORKER_REVISION: string;

export async function fingerprint(surface: ChoiceSurface) {
  const providers = modelProviders();
  const models = MODELS.map((id) => {
    const [provider, name] = id.split("/");
    const model = providers
      .find((p) => p.id === provider)
      ?.getModels()
      .find((m) => m.id === name);
    if (!model) {
      return { id };
    }
    const { cost: _cost, ...settings } = model;
    return settings;
  });
  const inputs = JSON.stringify([models, surface, await trialInstructions()]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(inputs));
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
}

/** An internal sandbox request names a fixed fictional case, not a prompt, tools, model options or a destination. */
export async function choiceRequest(
  request: Request,
  publicSurface: () => Promise<ChoiceSurface>,
  read: (provider: string) => Promise<Credential | undefined>,
): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  const revision = WORKER_REVISION;
  if (request.method === "GET") {
    const surface = await publicSurface();
    return Response.json(
      { revision, fingerprint: await fingerprint(surface), reference: hasReference(surface) },
      { headers },
    );
  }
  if (request.method !== "POST") {
    return new Response("Expected GET or POST", { status: 405 });
  }
  const trial = parseTrial(await request.json().catch(() => undefined));
  if (!trial) {
    return new Response("Unknown trial", { status: 400 });
  }
  const provider = modelProviders().find((candidate) => trial.model.startsWith(`${candidate.id}/`));
  if (!provider || !provider.getModels().some((m) => `${provider.id}/${m.id}` === trial.model)) {
    return new Response("Model not listed", { status: 503 });
  }
  try {
    const credentials = await read(provider.id);
    if (!credentials) {
      return new Response("Model not connected", { status: 503 });
    }
    const forProvider = async (key: string) => (key === provider.id ? credentials : undefined);
    const models = createModels({
      credentials: {
        read: forProvider,
        modify: forProvider,
        list: async () => [],
        delete: async () => {},
      },
    });
    models.setProvider(provider);
    const surface = await publicSurface();
    if (trial.before && !isToolCase(trial.task) && !hasReference(surface)) {
      return new Response("Historical reference changed", { status: 409 });
    }
    const result = await runTrial(trial, surface, models);
    return Response.json(
      { revision, fingerprint: await fingerprint(surface), ...result },
      { headers },
    );
  } catch {
    return new Response("Unable to run this trial", { status: 503 });
  }
}
