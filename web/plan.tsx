import { useCallback, useRef, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { usePresence } from "./held.tsx";
import { useDismissal } from "./hooks.ts";
import { CheckedIcon, ChevronIcon } from "./icons.tsx";
import { useRetained } from "./retained.ts";

const EXIT_MS = 200;
const POPUP_MS = 160;

/** The step in hand on one line above the message box while the agent is at work, which opens over the chat to all of them. */
export function PinnedPlan({ agent }: { agent: AgentRow }) {
  const { plan, status } = agent;
  const isGoing = status === "running" || status === "waiting_approval";
  const current = isGoing ? plan : undefined;
  const { mounted, shown } = usePresence(current !== undefined, EXIT_MS);
  const kept = useRetained(current, mounted);
  const [wantsOpen, setOpen] = useState(false);
  const isOpen = wantsOpen && current !== undefined;
  if (wantsOpen && !isOpen) {
    setOpen(false);
  }
  const list = usePresence(isOpen, POPUP_MS);
  const root = useRef<HTMLElement>(null);
  useDismissal(
    isOpen,
    root,
    useCallback(() => setOpen(false), []),
  );
  if (!mounted || kept === undefined) {
    return null;
  }
  const { steps, done } = kept;
  return (
    <section
      ref={root}
      className="agent-plan"
      aria-label="Plan"
      data-open={shown ? "" : undefined}
      inert={current === undefined}
    >
      <div className="plan-inner">
        <button
          type="button"
          className="plan-line"
          aria-expanded={isOpen}
          onClick={() => setOpen(!isOpen)}
        >
          {done < steps.length ? <i data-state="now" /> : <CheckedIcon />}
          <span className="gist">{isOpen ? "Plan" : (steps[done] ?? "All steps done")}</span>
          <span className="quiet">
            {done} of {steps.length}
          </span>
          <ChevronIcon />
        </button>
      </div>
      {list.mounted && (
        <ol data-open={list.shown ? "" : undefined} inert={!isOpen}>
          {steps.map((step, index) => {
            const state = index < done ? "done" : index > done ? "ahead" : "now";
            return (
              <li
                key={step}
                data-state={state}
                aria-current={state === "now" ? "step" : undefined}
                aria-label={state === "done" ? `${step}, done` : undefined}
              >
                {state === "done" ? <CheckedIcon /> : <i data-state={state} />}
                {step}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
