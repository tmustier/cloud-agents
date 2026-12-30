import { useEffect, useRef, useState } from "react";
import type { AgentAsk, AgentRow, AskedSecret } from "../clients/pi-roam/agent-row.ts";
import { asksLine } from "../clients/pi-roam/whose-move.ts";
import { savedAs } from "./answered.ts";
import { api } from "./api.ts";
import type { SecretRow } from "./api.ts";
import { HeldPress, HOLD_MS, useHeld } from "./held.tsx";
import { Notice } from "./notice.tsx";
import { SecretForm } from "./secret-form.tsx";

type SecretAsk = AgentAsk & { secret: AskedSecret };

export const asksSecret = (ask: AgentAsk): ask is SecretAsk => ask.secret !== undefined;

/**
 * A question of an agent's for a secret, with everything filled in but its value. That goes to the Worker's store by
 * itself: the agent's answer only names the secret.
 */
export function SecretCard({
  agent,
  ask,
  onAnswered,
  leaves,
}: {
  agent: AgentRow;
  ask: SecretAsk;
  onAnswered: () => Promise<void>;
  /** Whether it goes once skipped, so that a line on the page offers to take that back. */
  leaves: boolean;
}) {
  const { id, question, why, secret } = ask;
  const { presses, sent, problems, press, undo } = useHeld();
  const [secrets, setSecrets] = useState<ReadonlyArray<SecretRow>>();
  /** What was saved, for when only the answer that says so has to be sent once more. */
  const saved = useRef<string>(undefined);
  const [once] = useState(() => crypto.randomUUID());
  useEffect(() => {
    api.allSecrets().then(setSecrets, () => setSecrets([]));
  }, []);
  const held = presses.get(id);
  if (sent.has(id)) {
    return null;
  }
  if (held !== undefined) {
    return <HeldPress press={held} about={question} onUndo={() => undo(id)} />;
  }
  const skip = () =>
    press(id, {
      said: "Skipped",
      ms: HOLD_MS,
      ...(leaves && { about: asksLine([ask]) }),
      answers: { agentId: agent.id, ids: [id], at: Date.now() },
      send: async () => {
        await api.skip(agent.id, [id]);
        await onAnswered();
      },
    });
  return (
    <section className="questions" aria-label="Secret">
      <div className="question" role="group" aria-label={question}>
        <h3>{question}</h3>
        {why !== undefined && <p>{why}</p>}
        {secret.link !== undefined && (
          <p>
            <a href={secret.link} target="_blank" rel="noreferrer">
              Get it from {new URL(secret.link).hostname.replace(/^www\./, "")}
            </a>
          </p>
        )}
        <SecretForm
          asked={{ ...secret, repos: agent.repo === undefined ? null : [agent.repo] }}
          secrets={secrets}
          save={async (name, repos, of) => {
            const all = JSON.stringify([name, repos, of]);
            if (saved.current !== all) {
              await api.setSecret(name, repos, {
                ...of,
                ...(saved.current !== undefined && { createOnly: undefined }),
              });
              saved.current = all;
            }
            await api.answer(agent.id, [{ id, text: savedAs(name) }], once);
          }}
          onSaved={() => void onAnswered()}
          beside={
            <button type="button" className="skip" onClick={skip}>
              Skip
            </button>
          }
        />
        <Notice problem={problems.get(id)} />
      </div>
    </section>
  );
}
