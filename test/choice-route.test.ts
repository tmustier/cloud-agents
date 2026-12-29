import { Agent, Egress, fake, nodeState, objects } from "./node-worker";
import type { Control } from "./node-worker";
import { expect, it, vi } from "vite-plus/test";
import type { EgressProps } from "../src/egress";
import { hasReference } from "../src/choices/surface";
import { fingerprint } from "../src/choices/route";
import { MODELS } from "../src/choices/fixture";

const route = "https://environment.cloud-agents.internal/choice";
function sandbox(props: Partial<EgressProps> = {}) {
  const ctx = fake<ExecutionContext<EgressProps>>({
    props: { agentId: "fictional", owner: "river", target: "sandbox", ...props },
  });
  return new Egress(ctx, fake<Env>({ OWNER: "river" }));
}

it("rejects non-sandbox, browser and altered choice requests before any login or tools", async () => {
  const trial = { task: "defer", model: MODELS[0], before: false, variant: 0 };
  for (const [url, headers, props] of [
    [route.replace("https:", "http:"), {}, {}],
    [route, { origin: "https://example.invalid" }, {}],
    [route, { "sec-fetch-site": "same-origin" }, {}],
    [route + "?model=other", {}, {}],
    [route, {}, { target: "github" }],
    [route, {}, { agentId: "" }],
  ] as const) {
    const response = await sandbox(props).fetch(
      new Request(url, { method: "POST", headers, body: JSON.stringify(trial) }),
    );
    expect(response.status).toBe(403);
  }
  for (const body of [
    "bad",
    JSON.stringify({ ...trial, model: "file" }),
    JSON.stringify({ ...trial, prompt: "set up a website" }),
  ]) {
    const response = await sandbox().fetch(new Request(route, { method: "POST", body }));
    expect(response.status).toBe(400);
  }
  expect(objects.Control.getByName).not.toHaveBeenCalled();
  expect(objects.Agent.getByName).not.toHaveBeenCalled();
});

it("a metadata check looks at the public registry without touching credentials or returning prompts", async () => {
  const service = new Agent(nodeState("choice"), fake<Env>({ OWNER: "never-return-this" }));
  objects.Agent.getByName.mockReturnValue(service);
  const response = await sandbox().fetch(new Request(route));
  expect(response.status).toBe(200);
  const surface = service.choiceSurface();
  const digest = await fingerprint(surface);
  expect(digest).toMatch(/^[0-9a-f]{64}$/);
  expect(await response.json()).toEqual({
    revision: "local",
    fingerprint: digest,
    reference: hasReference(surface),
  });
  expect(await fingerprint({ ...surface, preamble: surface.preamble + "!" })).not.toEqual(digest);
  expect(await fingerprint({ ...surface, tools: surface.tools.slice(1) })).not.toEqual(digest);
  expect(objects.Agent.getByName).toHaveBeenCalledWith("choice");
  expect(objects.Control.getByName).not.toHaveBeenCalled();
});

it("requests only the caller's listed provider, with a generic error if Control is unavailable", async () => {
  const credential = vi.fn(async () => {
    throw new Error("private details here");
  });
  objects.Control.getByName.mockReturnValue(fake<Control>({ credential }));
  for (const model of MODELS) {
    const body = JSON.stringify({ task: "invite", model, before: true, variant: 1 });
    const response = await sandbox({ owner: "reed" }).fetch(
      new Request(route, { method: "POST", body }),
    );
    expect(credential).toHaveBeenCalledWith("reed", model.split("/")[0]);
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("Unable to run this trial");
  }
});
