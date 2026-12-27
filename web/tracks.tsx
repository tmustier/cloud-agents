import type { AgentLanding } from "../clients/pi-roam/agent-row.ts";
import { trackOf } from "./track.ts";

/** How far the work has got, step by step. */
export function Tracks({ landings }: { landings: ReadonlyArray<AgentLanding> }) {
  const repos = new Set(landings.map(({ repo }) => repo));
  return landings.map((landing) => (
    <div key={`${landing.repo} ${landing.branch}`} className="track">
      {landings.length > 1 && (
        <span className="quiet">
          {repos.size > 1
            ? `${landing.repo.split("/").at(-1)} · ${landing.branch}`
            : landing.branch}
        </span>
      )}
      <ol aria-label={`How far ${landing.branch} has got`}>
        {trackOf(landing).map(({ label, state, pull }) => (
          <li key={label} data-state={state} aria-current={state === "next" ? "step" : undefined}>
            {pull === undefined ? (
              label
            ) : (
              <a
                href={`https://github.com/${landing.repo}/pull/${pull}`}
                target="_blank"
                rel="noreferrer"
              >
                {label}
              </a>
            )}
          </li>
        ))}
      </ol>
    </div>
  ));
}
