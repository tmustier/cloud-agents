import { createHash } from "node:crypto";
import { expect, it } from "vite-plus/test";
import { Agent, fake, nodeState, objects } from "./node-worker.ts";
import { baseline } from "../src/choices/surface.ts";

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
    expect(Object.keys(tool).sort()).toEqual(["description", "name", "parameters"]);
    expect(["antigravity", "tool_search", "portal"]).not.toContain(tool.name);
  }
});

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

it("matches the 2bc6c49 sandbox registry for river, UTC, no portal, before connections or tool search", () => {
  const current = surface();
  const old = baseline(current);
  expect(digest(old.preamble)).toBe(
    "176a5bfaea73dbe072606103396d1410fdc0c17e46029df60fe75a0cbd91621b",
  );
  expect(digest(old.skills)).toBe(
    "881ca68c9f99cc05226b85fc8432d1e3b634611ab467ce002dbfe76a9a8cc816",
  );
  expect(digest(old.tools)).toBe(
    "69396cd7f32153283327afb7a96c346066496a44289786da43d84a18bc655a5f",
  );
  expect(current.preamble).toContain("Only the opening [source=");
  expect(old.skills).toEqual(current.skills);
  expect(old.tools).toEqual(current.tools);
});

it("refuses a comparison if the expected instruction is missing or repeated", () => {
  const current = surface();
  expect(() => baseline(baseline(current))).toThrow("sender wording");
  expect(() => baseline({ ...current, preamble: current.preamble.repeat(2) })).toThrow(
    "sender wording",
  );
});
