import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { BusyCloud } from "./cloud.tsx";
import { CheckedIcon } from "./icons.tsx";

/** The steps of what the agent is doing, for as long as it is at it. */
export function PlanCard({ agent }: { agent: AgentRow }) {
  const { plan, status, asks = [] } = agent;
  const isGoing = status === "running" || status === "waiting_approval";
  if (plan === undefined || !(isGoing || (asks.length > 0 && plan.done < plan.steps.length))) {
    return null;
  }
  const { steps, done } = plan;
  return (
    <section className="agent-plan" aria-label="Plan">
      <header>
        <span>Plan</span>
        <span>
          {done} of {steps.length}
        </span>
      </header>
      <ol>
        {steps.map((step, index) => {
          const state = index < done ? "done" : index > done ? "ahead" : isGoing ? "now" : "next";
          return (
            <li
              key={step}
              data-state={state}
              aria-current={state === "now" ? "step" : undefined}
              aria-label={state === "done" ? `${step}, done` : undefined}
            >
              {state === "done" ? <CheckedIcon /> : state === "now" ? <BusyCloud /> : <i />}
              {step}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
