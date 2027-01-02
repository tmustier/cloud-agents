import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import type { FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { expect, it } from "vite-plus/test";
import { Agent, fake, nodeState } from "./node-worker.ts";
import { parseTrial, runTrial } from "../src/choices/run.ts";
import { TOOL_CASES, toolFixture } from "../src/choices/tools.ts";

function live() {
  const state = nodeState("choice");
  state.storage.kv.put("record", { owner: "river", parentId: "p" });
  const agent = new Agent(
    state,
    fake<Env>({ OWNER: "river", TIME_ZONE: "UTC", API_TOKEN: "t", PORTAL_DOMAIN: "p" }),
  );
  return agent.choiceSurface();
}

function models(steps: Array<FauxResponseStep>) {
  const faux = fauxProvider({ provider: "anthropic", models: [{ id: "claude-opus-5-6" }] });
  faux.setResponses(steps);
  const all = createModels();
  all.setProvider(faux.provider);
  return all;
}

const call = (name: string, args = {}) =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const stop = () => call("agent_stop", { id: "5e1c7a90-2b3d-4f61-9a0e-7d2c4b8f1a36", tree: true });

it("takes every tool case as a trial, before and after", () => {
  for (const task of TOOL_CASES) {
    for (const before of [true, false]) {
      expect(
        parseTrial({ task, model: "anthropic/claude-opus-5-6", before, variant: 0 }),
      ).toMatchObject({ task, before });
    }
  }
});

it("loads a deferred tool that a trial calls by name, and passes once it is called again", async () => {
  const trial = {
    task: "stop",
    model: "anthropic/claude-opus-5-6",
    before: false,
    variant: 0,
  } as const;
  const result = await runTrial(
    trial,
    live(),
    models([stop(), stop(), fauxAssistantMessage("Stopped.")]),
  );
  expect(
    result.trace.calls.map(({ name, result: { isError } }) => `${name} ${isError === true}`),
  ).toEqual(["agent_stop true", "agent_stop false"]);
  expect(result.status).toBe("passed");
});

it("offers the tools as they were before, where agent_stop needs no search", async () => {
  const trial = {
    task: "stop",
    model: "anthropic/claude-opus-5-6",
    before: true,
    variant: 0,
  } as const;
  const result = await runTrial(trial, live(), models([stop(), fauxAssistantMessage("Stopped.")]));
  expect(result.trace.calls).toHaveLength(1);
  expect(result.status).toBe("passed");
});

const query = () =>
  call("sessions_sql", {
    query: "SELECT kind, count(*) FROM app_events GROUP BY kind",
  });

it("says what app_events holds in the first answer that names it, after and not before", async () => {
  for (const before of [false, true]) {
    const trial = {
      task: "sql-page",
      model: "anthropic/claude-opus-5-6",
      before,
      variant: 0,
    } as const;
    const result = await runTrial(
      trial,
      live(),
      models([query(), query(), fauxAssistantMessage("Slow frames.")]),
    );
    const [first, second] = result.trace.calls.map(({ result: { text } }) =>
      text.includes("late lift"),
    );
    expect([first, second]).toEqual([!before, false]);
    expect(result.status).toBe("passed");
  }
});

it("fails a case whose tool was never called right", () => {
  const f = toolFixture("child");
  expect(
    f.problems({
      calls: [
        { name: "agent_start", args: { repo: "acme/shop", task: "x" }, result: { text: "ok" } },
      ],
      answer: "",
      commentary: [],
    }),
  ).toHaveLength(1);
});
