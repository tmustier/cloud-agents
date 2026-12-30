import { describe, expect, it } from "vite-plus/test";
import type { AgentLanding } from "../clients/pi-roam/shared/agent-row.ts";
import { trackedOf, trackOf } from "../web/track.ts";

const landing = (more: Partial<AgentLanding>): AgentLanding => ({
  repo: "ada/weather-app",
  branch: "rain",
  stage: "pushed",
  over: false,
  ...more,
});
const words = (more: Partial<AgentLanding>) =>
  trackOf(landing(more))
    .map(({ label, state }) => (state === "done" ? label : `(${label})`))
    .join(" ");

describe("the way of a branch", () => {
  it.each([
    [{ stage: "unpushed" }, "(Pushed) (Merged)"],
    [{}, "Pushed (Merged)"],
    [{ stage: "open", pull: 12 }, "Pushed PR 12 (Merged)"],
    [{ stage: "closed", pull: 12, over: true }, "Pushed (PR 12 closed)"],
    [{ stage: "merged", pull: 12, over: true }, "Pushed PR 12 Merged"],
    [{ stage: "merged", pull: 12 }, "Pushed PR 12 Merged (Released)"],
    [{ stage: "released", over: true }, "Pushed Merged Released"],
    [{ stage: "merged", branch: "main" }, "On main (Released)"],
  ] as const)("%j is %s", (more, expected) => {
    expect(words(more)).toBe(expected);
  });

  it("shows what is on its way before what has arrived", () => {
    const old = landing({ branch: "old", stage: "merged", over: true });
    const last = landing({ branch: "last", stage: "released", over: true });
    const open = landing({ branch: "open", stage: "open", pull: 3 });
    expect(trackedOf([old, last])).toEqual([last]);
    expect(trackedOf([old, open, last])).toEqual([open]);
    expect(trackedOf([])).toEqual([]);
  });
});
