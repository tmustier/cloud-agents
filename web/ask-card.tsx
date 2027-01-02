import type { ReactNode } from "react";
import type { AgentAsk, AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { asksLine } from "../clients/pi-roam/shared/whose-move.ts";
import { api } from "./api.ts";
import { HeldPress, HOLD_MS, useHeld } from "./held.tsx";

export type AskCardOf<Ask extends AgentAsk> = {
  agent: AgentRow;
  ask: Ask;
  onAnswered: () => Promise<void>;
  leaves: boolean;
};

export function useAnswered({ agent, ask, onAnswered }: AskCardOf<AgentAsk>) {
  const { answered } = useHeld();
  return () => {
    answered(ask.id, { agentId: agent.id, ids: [ask.id], at: Date.now() });
    void onAnswered();
  };
}

export function AskCard({
  agent,
  ask,
  onAnswered,
  leaves,
  label,
  children,
}: AskCardOf<AgentAsk> & {
  label: string;
  children: (skip: ReactNode) => ReactNode;
}) {
  const { id, question, why } = ask;
  const { presses, sent, sending, press, undo } = useHeld();
  const held = presses.get(id);
  if (sent.has(id) && !sending.has(id)) {
    return null;
  }
  const skip = () =>
    press(id, {
      said: "Skipped",
      ms: HOLD_MS,
      ...(leaves && { about: asksLine([ask]) }),
      answers: { agentId: agent.id, ids: [id], at: Date.now() },
      send: async () => {
        await api.skip(agent.id, [id]);
        void onAnswered();
      },
    });
  return (
    <>
      {held !== undefined && <HeldPress press={held} about={question} onUndo={() => undo(id)} />}
      <section
        className="questions"
        aria-label={label}
        hidden={held !== undefined || sending.has(id)}
      >
        <div className="question" role="group" aria-label={question}>
          <h3>{question}</h3>
          {why !== undefined && <p>{why}</p>}
          {children(
            <button type="button" className="skip" onClick={skip}>
              Skip
            </button>,
          )}
        </div>
      </section>
    </>
  );
}
