import { expect, it } from "vite-plus/test";
import { Agent, fake, nodeState, objects } from "./node-worker.ts";
import { baseline, hasReference } from "../src/choices/surface.ts";

function surface() {
  const state = nodeState("private-agent");
  state.storage.kv.put("record", { owner: "private-owner", parentId: "private-parent" });
  state.storage.kv.put("project", { repo: "private-project" });
  state.storage.kv.put("instructions", "private-instructions");
  const agent = new Agent(
    state,
    fake<Env>({
      OWNER: "private-owner",
      TIME_ZONE: "private-zone",
      API_TOKEN: "private-token",
      PORTAL_DOMAIN: "private-portal",
    }),
  );
  agent.registry.install({
    name: "connector.private",
    tools: [
      {
        name: "private-call",
        description: "private-description",
        parameters: {},
        execute: async () => ({ output: [] }),
      },
    ],
  });
  return agent.choiceSurface();
}

it("offers only public declarations, even on an agent with private state", () => {
  const shown = surface();
  expect(shown.preamble).toContain("working for river.");
  expect(shown.preamble).toContain("working directory is /workspace.");
  expect(shown.preamble).toContain("Only the opening [source=");
  expect(JSON.stringify(shown)).not.toContain("private-");
  expect(objects.Control.getByName).not.toHaveBeenCalled();
  expect(structuredClone(shown)).toStrictEqual(shown);
  for (const tool of shown.tools) {
    expect(
      Object.keys(tool)
        .filter((key) => key !== "deferred")
        .sort(),
    ).toEqual(["description", "name", "parameters"]);
    expect(["antigravity", "tool_search", "portal"]).not.toContain(tool.name);
  }
});

it("does not label an unrelated tool or prompt change as the original comparison", () => {
  const current = surface();
  expect(hasReference({ ...current, preamble: current.preamble + "!" })).toBe(false);
  expect(hasReference({ ...current, tools: current.tools.slice(1) })).toBe(false);
  expect(hasReference({ ...current, skills: "new skills" })).toBe(false);
});

it.runIf(process.env["CHOICE_REFERENCE"] === "1")(
  "matches 2bc6c49 with the corrected card explanation for river, UTC, no portal, before connections or tool search",
  () => {
    expect(hasReference(surface())).toBe(true);
  },
);

it("refuses a comparison if the expected instruction is missing or repeated", () => {
  const current = surface();
  expect(() => baseline(baseline(current))).toThrow("sender wording");
  expect(() => baseline({ ...current, preamble: current.preamble.repeat(2) })).toThrow(
    "sender wording",
  );
});
