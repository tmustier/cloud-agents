import { Button } from "@earendil-works/elanor-react";
import { useMemo } from "react";
import { signOf } from "../clients/pi-roam/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { familyOf } from "../clients/pi-roam/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { isWorkerWatch, watchLabel } from "../clients/pi-roam/watch-label.ts";
import { ago, NodeSign } from "./agent-list.tsx";
import { api } from "./api.ts";
import { useHeld, usePresence } from "./held.tsx";
import { back, go, useNow } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import { isAmiss, needsOwner, standingOf } from "./sections.ts";
import { Standing } from "./standing.tsx";

// agent-default (not a user rule): 2026-12-28 — matches Standing's undo hold for ending a watch.
const HOLD_MS = 5000;
const EXIT_MS = 200;

/** All active agents with repeating schedules or Cloudflare Worker watches. */
export function StandingView({
  agents,
  refresh,
}: {
  agents: ReadonlyArray<AgentRow>;
  refresh: () => Promise<void>;
}) {
  const now = useNow();
  const nodes = useMemo(() => standingOf(agents, now), [agents, now]);
  return (
    <section className="chat" aria-label="Standing">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="All agents"
          onClick={() => back("/")}
        >
          <BackIcon />
        </button>
        <h1>Standing</h1>
      </header>
      <div className="scroll">
        <div className="rows standing-page">
          {nodes.length === 0 ? (
            <p className="quiet">
              No repeating schedules or Worker watches right now. Agents with one appear here; when
              one runs, replies or needs you, it shows in the list too.
            </p>
          ) : (
            nodes.map((node) => (
              <StandingCard key={node.agent.id} node={node} now={now} refresh={refresh} />
            ))
          )}
        </div>
      </div>
    </section>
  );
}

function StandingCard({
  node,
  now,
  refresh,
}: {
  node: AgentNode;
  now: number;
  refresh: () => Promise<void>;
}) {
  const { agent } = node;
  const family = familyOf(node);
  const amiss = isAmiss(node, now);
  const mark = signOf(node);
  const runs = family.flatMap(({ schedules = [] }) => schedules.map(({ last }) => last?.at ?? 0));
  const lastAt = Math.max(agent.updatedAt, ...runs);
  const members = family.flatMap((member) => {
    const schedules = (member.schedules ?? []).filter(({ time }) => !("once" in time));
    const watches = (member.watches ?? []).filter(isWorkerWatch);
    return schedules.length + watches.length === 0 ? [] : [{ member, schedules, watches }];
  });
  return (
    <article className="standing-card" data-off={amiss ? "" : undefined}>
      <div className="standing-head">
        <a
          href={`/a/${agent.id}`}
          onClick={(event) => {
            if (!event.metaKey && !event.ctrlKey) {
              event.preventDefault();
              go(`/a/${agent.id}`);
            }
          }}
        >
          {(mark !== "none" || needsOwner(node, now)) && <NodeSign node={node} now={now} />}
          <span className="name">{agent.name}</span>
        </a>
        <span className="meta quiet">
          {agent.project !== undefined && <span className="project">{agent.project.name}</span>}
          <time>{ago(lastAt, now)}</time>
        </span>
      </div>
      {members.map(({ member, schedules, watches }) => (
        <div key={member.id} className="standing-member">
          {member.id !== agent.id && (
            <a
              className="quiet standing-helper"
              href={`/a/${member.id}`}
              onClick={(event) => {
                if (!event.metaKey && !event.ctrlKey) {
                  event.preventDefault();
                  go(`/a/${member.id}`);
                }
              }}
            >
              {member.name}
            </a>
          )}
          <Standing agent={member.id} schedules={schedules} refresh={refresh} />
          {watches.length > 0 && (
            <ul className="standing" aria-label="Worker watches">
              {watches.map((url) => (
                <WatchItem key={url} agent={member.id} url={url} refresh={refresh} />
              ))}
            </ul>
          )}
        </div>
      ))}
    </article>
  );
}

const watchKey = (agent: string, url: string) => `stop watch ${agent} ${url}`;

function WatchItem({
  agent,
  url,
  refresh,
}: {
  agent: string;
  url: string;
  refresh: () => Promise<void>;
}) {
  const { presses, sent, press, problems } = useHeld();
  const key = watchKey(agent, url);
  const visible = !presses.has(key) && !sent.has(key);
  const { mounted, shown } = usePresence(visible, EXIT_MS);
  if (!mounted) {
    return null;
  }
  const label = watchLabel(url);
  return (
    <li className="job-item" data-leaving={shown ? undefined : ""} inert={!visible}>
      <div className="job-item-inner">
        <div className="job watch-row">
          <span className="sign" aria-hidden="true" />
          <span className="gist">
            Watches{" "}
            <a href={url} target="_blank" rel="noreferrer" title={url}>
              {label}
            </a>
          </span>
          <Button
            hierarchy="tertiary"
            onClick={() =>
              press(key, {
                said: "Stopped",
                about: `watching ${label}`,
                ms: HOLD_MS,
                send: async () => {
                  await api.unwatch(agent, url);
                  await refresh();
                },
              })
            }
          >
            Stop
          </Button>
        </div>
        <Notice problem={problems.get(key)} />
      </div>
    </li>
  );
}
