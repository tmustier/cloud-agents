import { expect, it, vi } from "vite-plus/test";
import { Control, Directory, fake, nodeState } from "./node-worker.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC" });

it.each(["private", "view", "prompt"] as const)(
  "a move from any branch resets the whole family to %s, even across an archive and a restart",
  (sharing) => {
    const state = nodeState("control");
    let control = new Control(state, env);
    const project = control.addProject({ name: "Trip", sharing });
    if ("error" in project) {
      throw new Error(project.error);
    }
    const spawn = (id: string, parentId?: string) =>
      control.spawnAgent({
        id,
        owner,
        requester: owner,
        name: id,
        task: "plan",
        model: "test",
        parentId,
        status: "idle",
        workspaceSharing: "view",
      });
    const visible = () =>
      Object.fromEntries(control.sharedAgents(owner).map(({ id, sharing: how }) => [id, how]));
    spawn("top");
    spawn("west", "top");
    spawn("east", "top");
    spawn("other");
    control.shareAgentTree(owner, "west", "prompt");
    spawn("below", "west");
    expect(visible()).toEqual({
      top: "view",
      east: "view",
      west: "prompt",
      below: "prompt",
      other: "view",
    });
    control.archiveAgentTree(owner, "west");
    expect(visible()).toEqual({ top: "view", east: "view", other: "view" });
    control.moveAgent(owner, "east", project.id, "view");
    control = new Control(state, env);
    control.restoreAgents(owner, ["west", "below"]);
    spawn("later", "below");
    expect(visible()).toEqual(
      sharing === "private"
        ? { other: "view" }
        : {
            other: "view",
            top: sharing,
            west: sharing,
            east: sharing,
            below: sharing,
            later: sharing,
          },
    );
    control.changeProject(project.id, { sharing: "private" });
    expect(visible()).toEqual({ other: "view" });
  },
);

it("keeps each thread's first owner and consumes each sign-in callback once, even across restarts", () => {
  const state = nodeState("directory");
  const open = () => new Directory(state, env);
  const directory = open();
  directory.bindSlackThreadOwner("team", "10", "ada");
  directory.bindSlackThreadOwner("other", "10", "bob");
  directory.registerOAuthState("one", "ada");
  directory.registerOAuthState("two", "bob");
  directory.registerOAuthState("late", "bob");
  const again = open();
  again.bindSlackThreadOwner("team", "10", "bob");
  expect(again.slackThreadOwner("team", "10")).toBe("ada");
  expect(again.slackThreadOwner("other", "10")).toBe("bob");
  expect(again.consumeOAuthState("two")).toBe("bob");
  expect(again.consumeOAuthState("one")).toBe("ada");
  expect(open().consumeOAuthState("one")).toBeUndefined();
  vi.useFakeTimers();
  try {
    vi.setSystemTime(Date.now() + 31 * 60_000);
    expect(open().consumeOAuthState("late")).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
