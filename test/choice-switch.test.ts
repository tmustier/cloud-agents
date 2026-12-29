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
