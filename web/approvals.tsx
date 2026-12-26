import { Button } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { moment } from "../clients/pi-roam/schedule-label.ts";
import { AgentLink } from "./agent-link.tsx";
import { api } from "./api.ts";
import type { Approval } from "./api.ts";
import { Arguments } from "./arguments.tsx";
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
  const isAsked = agents?.some((agent) => agent.pendingApprovals > 0) === true;
  useEffect(() => {
    if (!isAsked) {
      return undefined;
    }
    let left = false;
    void (async () => {
      try {
        const found = await api.approvals();
        if (!left) {
          setWaiting(found);
          setProblem(undefined);
        }
      } catch (error) {
        if (!left) {
          setProblem(problemOf(error));
        }
      }
    })();
    return () => {
      left = true;
    };
  }, [agents, isAsked]);
  const decide = useCallback(async (approval: Approval, allow: boolean) => {
    await api.decide(approval, allow);
    setDecided((before) => new Set([...before, callOf(approval)]));
  }, []);
  return {
    waiting: isAsked ? waiting.filter((approval) => !decided.has(callOf(approval))) : [],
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
  return (
    <section className="approval" aria-label={`Approve ${approval.tool}?`}>
      <p className="quiet">
        {asker === undefined ? (
          "Waiting for your approval"
        ) : (
          <>
            <AgentLink id={asker.id}>{asker.name}</AgentLink> waits for your approval
          </>
        )}
      </p>
      <p>
        <b>{approval.tool}</b>
      </p>
      <Arguments
        of={Object.entries(approval.arguments).map(([name, value]) => [
          name,
          typeof value === "string" ? value : JSON.stringify(value, null, 2),
        ])}
      />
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
        <span className="quiet">Refused if you don’t answer by {moment(approval.until, "en")}</span>
      </div>
    </section>
  );
}
