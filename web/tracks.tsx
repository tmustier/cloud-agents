import type { AgentLanding } from "../clients/pi-roam/shared/agent-row.ts";
import { trackOf } from "./track.ts";

/** How far the work has got: a line for each branch, with the last step it took. */
export function Tracks({ landings }: { landings: ReadonlyArray<AgentLanding> }) {
  if (landings.length === 0) {
    return null;
  }
  const repos = new Set(landings.map(({ repo }) => repo));
  return (
    <ul className="tracks" aria-label="How far the work has got">
      {landings.map((landing) => {
        const steps = trackOf(landing);
        const last = steps.findLast(({ state }) => state !== "next");
        const next = steps.find(({ state }) => state === "next");
        const pull = landing.pull;
        return (
          <li key={`${landing.repo} ${landing.branch}`} data-state={next?.state ?? last?.state}>
            {last !== undefined && last.pull === undefined && <span>{last.label}</span>}
            {last === undefined && <span>Not pushed yet</span>}
            {pull !== undefined && (
              <a
                href={`https://github.com/${landing.repo}/pull/${pull}`}
                target="_blank"
                rel="noreferrer"
              >
                {last?.pull === undefined ? `PR ${pull}` : last.label}
              </a>
            )}
            {landings.length > 1 && (
              <span className="quiet gist">
                {repos.size > 1
                  ? `${landing.repo.split("/").at(-1)} · ${landing.branch}`
                  : landing.branch}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
