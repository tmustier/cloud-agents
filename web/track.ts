import type { AgentLanding } from "../clients/pi-roam/shared/agent-row.ts";

export type TrackStep = { label: string; state: "done" | "next" | "ended"; pull?: number };

// agent-default (not a user rule): 2026-12-27 — how many branches an answer shows the way of.
const MAX_TRACKS = 3;

/** The branches worth showing under an answer: those on their way, else the one that got where it was going last. */
export function trackedOf(landings: ReadonlyArray<AgentLanding>): ReadonlyArray<AgentLanding> {
  const onTheWay = landings.filter(({ over }) => !over);
  return onTheWay.length > 0 ? onTheWay.slice(-MAX_TRACKS) : landings.slice(-1);
}

/** The way of a branch to where its repository takes work. That it releases is known once the work is merged. */
export function trackOf({ branch, stage, pull, over }: AgentLanding): ReadonlyArray<TrackStep> {
  const isMerged = stage === "merged" || stage === "released";
  const isDirect = isMerged && pull === undefined && (branch === "main" || branch === "master");
  const steps: Array<TrackStep> = isDirect
    ? []
    : [{ label: "Pushed", state: stage === "unpushed" ? "next" : "done" }];
  if (pull !== undefined) {
    steps.push(
      stage === "closed"
        ? { label: `PR ${pull} closed`, state: "ended", pull }
        : { label: `PR ${pull}`, state: "done", pull },
    );
  }
  if (stage !== "closed") {
    steps.push({ label: isDirect ? `On ${branch}` : "Merged", state: isMerged ? "done" : "next" });
  }
  if (stage === "released" || (stage === "merged" && !over)) {
    steps.push({ label: "Released", state: stage === "released" ? "done" : "next" });
  }
  return steps;
}
