import { Button } from "@earendil-works/elanor-react";
import type { JsonObject } from "@earendil-works/pi-durable";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { moment } from "../clients/pi-roam/schedule-label.ts";
import { AgentLink } from "./agent-link.tsx";
import { api } from "./api.ts";
import type { Approval } from "./api.ts";
import { problemOf, useAction } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { Notice } from "./notice.tsx";

export type Approvals = {
  waiting: ReadonlyArray<Approval>;
  problem: Problem | undefined;
  decide: (approval: Approval, allow: boolean) => Promise<void>;
};

const callOf = ({ agentId, taskId, key }: Approval) => `${agentId}/${taskId}/${key}`;

/** What waits for a decision, read again with the list of `agents`. */
export function useApprovals(agents: ReadonlyArray<AgentRow> | undefined): Approvals {
  const [waiting, setWaiting] = useState<ReadonlyArray<Approval>>([]);
  const [problem, setProblem] = useState<Problem>();
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
  const isReading = useRef(false);
  const asking = new Set(agents?.flatMap((one) => (one.pendingApprovals > 0 ? [one.id] : [])));
  const isAsked = asking.size > 0;
  useEffect(() => {
    if (!isAsked || isReading.current) {
      return;
    }
    isReading.current = true;
    void (async () => {
      try {
        setWaiting(await api.approvals());
        setProblem(undefined);
      } catch (error) {
        setProblem(problemOf(error));
      } finally {
        isReading.current = false;
      }
    })();
  }, [agents, isAsked]);
  const decide = useCallback(async (approval: Approval, allow: boolean) => {
    await api.decide(approval, allow);
    setDecided((before) => new Set([...before, callOf(approval)]));
  }, []);
  return {
    waiting: waiting.filter(
      (approval) => asking.has(approval.agentId) && !decided.has(callOf(approval)),
    ),
    problem: isAsked ? problem : undefined,
    decide,
  };
}

/** Calls that wait for a yes; with `agents`, each says who asks. */
export function ApprovalCards({
  approvals: { waiting, problem, decide },
  agents,
}: {
  approvals: Approvals;
  agents?: ReadonlyArray<AgentRow>;
}) {
  return (
    <>
      <Notice problem={problem} />
      {waiting.map((approval) => (
        <ApprovalCard
          key={callOf(approval)}
          approval={approval}
          decide={decide}
          asker={agents?.find((agent) => agent.id === approval.agentId)}
        />
      ))}
    </>
  );
}

/** Text as it is; a list or object on one line, unless it holds others. */
function words(value: JsonObject[string]): string {
  if (typeof value === "string") {
    return value;
  }
  const isDeep =
    typeof value === "object" &&
    value !== null &&
    Object.values(value).some((inner) => typeof inner === "object" && inner !== null);
  return JSON.stringify(value, null, isDeep ? 2 : undefined);
}

/** The arguments on one line, to tell one call from another before it is opened. */
function gistOf(call: JsonObject): string {
  return Object.entries(call)
    .map(([name, value]) => {
      const isList = Array.isArray(value) && value.every((item) => typeof item === "string");
      return `${name}: ${isList ? value.join(", ") : words(value)}`;
    })
    .join(" · ");
}

function ApprovalCard({
  approval,
  decide,
  asker,
}: {
  approval: Approval;
  decide: Approvals["decide"];
  asker: AgentRow | undefined;
}) {
  const { pending, problem, run } = useAction();
  const [isOpen, setOpen] = useState(asker === undefined);
  return (
    <section className="approval" aria-label={`Approve ${approval.tool}?`}>
      <p className="quiet">
        {asker === undefined ? (
          "Waiting for your approval"
        ) : (
          <>
            <AgentLink agent={asker.id}>{asker.name}</AgentLink>
            {asker.project !== undefined && ` in ${asker.project.name}`} waits for your approval
          </>
        )}
      </p>
      <p>
        <b>{approval.tool}</b>
      </p>
      {isOpen ? (
        <dl>
          {Object.entries(approval.arguments).map(([name, value]) => (
            <div key={name}>
              <dt className="quiet">{name}</dt>
              <dd>{words(value)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <button
          type="button"
          className="gist-of"
          aria-expanded="false"
          onClick={() => setOpen(true)}
        >
          {gistOf(approval.arguments)}
        </button>
      )}
      <Notice problem={problem} />
      <div className="buttons">
        <Button disabled={pending} onClick={() => void run(() => decide(approval, true))}>
          Approve
        </Button>
        <Button
          hierarchy="secondary"
          disabled={pending}
          onClick={() => void run(() => decide(approval, false))}
        >
          Refuse
        </Button>
        {isOpen ? (
          <span className="quiet">
            Refused if you don’t answer by {moment(approval.until, "en")}
          </span>
        ) : (
          <button type="button" className="plain" onClick={() => setOpen(true)}>
            Show all of it
          </button>
        )}
      </div>
    </section>
  );
}
