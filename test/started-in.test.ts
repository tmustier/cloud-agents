import { expect, it } from "vite-plus/test";
import { PAGE_STARTS_MARKED } from "../src/agent-rows.ts";
import { Control, fake, nodeState } from "./node-worker.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC" });
const input = { owner, requester: owner, name: "one", task: "work", model: "test" };
const startedIn = (from: Control) =>
  Object.fromEntries(from.listAgents(owner).map((one) => [one.id, one.startedIn]));

it("keeps that the page started an agent, but not for one another agent started", () => {
  const state = nodeState("control");
  const control = new Control(state, env);
  const { id: mine } = control.spawnAgent({ ...input, startedIn: "page" }).record;
  const { id: scripted } = control.spawnAgent(input).record;
  const { id: child } = control.spawnAgent({
    ...input,
    parentId: mine,
    startedIn: "page",
  }).record;
  const expected = { [mine]: "page", [scripted]: undefined, [child]: undefined };
  expect(startedIn(control)).toEqual(expected);
  expect(startedIn(new Control(state, env))).toEqual(expected);
});

it("marks once the agents the page started before the Worker kept that, by their request IDs", () => {
  const state = nodeState("control");
  const before = new Control(state, env);
  const made = (requestId: string | undefined, more: { parentId?: string } = {}) =>
    before.spawnAgent({ ...input, ...more, ...(requestId !== undefined && { requestId }) }).record
      .id;
  const typed = made("new:4be0:12.250.3");
  const spoken = made("0e6a78f3-a56f-4065-8dff-43a7428ed4fc");
  const scripted = made(undefined);
  const inSlack = made("slack:C1:10.0");
  const alert = made("cloudflare-jump:2026-12-28");
  const child = made(`start:${typed}:call-1`, { parentId: typed });
  state.storage.kv.delete(PAGE_STARTS_MARKED);

  const control = new Control(state, env);
  const byPage = () =>
    control
      .listAgents(owner)
      .filter((one) => one.startedIn === "page")
      .map(({ id }) => id)
      .toSorted();
  expect(byPage()).toEqual([typed, spoken].toSorted());
  expect([scripted, inSlack, alert, child].filter((id) => byPage().includes(id))).toEqual([]);

  const later = control.spawnAgent({ ...input, requestId: "from-a-script" }).record.id;
  expect(new Control(state, env).agent(owner, later)?.startedIn).toBeUndefined();
});
