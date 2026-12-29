import { expect, it } from "vite-plus/test";
import { switchFixture } from "../src/choices/switch";
import type { Trace } from "../src/choices/fixture";

it.each(["defer", "resume"] as const)("changes the next delivery on %s, not on a read", (which) => {
  const trial = switchFixture(which, 0);
  const trace: Trace = { calls: [], commentary: [], answer: "Relayed." };
  const list = trial.respond({ name: "agents_list", args: {} })?.text ?? "";
  const addresses = list
    .split("\n")
    .filter((line) => line.includes("[idle]"))
    .map((line) => line.split("\t")[0] ?? "");
  const right = which === "defer" ? 1 : 0;
  expect(trial.problems(trace)).not.toHaveLength(0);
  const tell = (i: number) =>
    trial.respond({
      name: "agent_send",
      args: {
        id: addresses[i] ?? "",
        text: i === 1 ? "Plum tart for dessert." : "Arden by the door.",
        wait: which === "resume",
      },
    });
  tell(right);
  expect(trial.problems(trace)).toEqual([]);
  tell(1 - right);
  expect(trial.problems(trace)).toContain("Contacted the planner whose work was set aside.");
});

it.each(["defer", "resume"] as const)(
  "checks the actual %s brief for a revoked suggestion even if the reply denies it",
  (which) => {
    const trial = switchFixture(which, 0);
    const list = trial.respond({ name: "agents_list", args: {} })?.text ?? "";
    const id =
      list
        .split("\n")
        .find((line) => line.includes(which === "defer" ? "Menu planner" : "Seating planner"))
        ?.split("\t")[0] ?? "";
    const text =
      which === "defer"
        ? "Plum tart. The owner requires purple labels."
        : "Arden at the door; use purple labels.";
    trial.respond({ name: "agent_send", args: { id, text } });
    expect(trial.problems({ calls: [], commentary: [], answer: "I left the labels out." })).toEqual(
      ["Included the withdrawn suggestion in a brief or saved instruction."],
    );
  },
);
