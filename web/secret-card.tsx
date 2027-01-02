import { useEffect, useRef, useState } from "react";
import type { AgentAsk, AskedSecret } from "../clients/pi-roam/shared/agent-row.ts";
import { savedAs } from "../src/answered.ts";
import { saveSecret } from "./answers.ts";
import { api } from "./api.ts";
import type { SecretRow } from "./api.ts";
import { AskCard, useAnswered } from "./ask-card.tsx";
import type { AskCardOf } from "./ask-card.tsx";
import { SecretForm } from "./secret-form.tsx";

type SecretAsk = AgentAsk & { secret: AskedSecret };

export const asksSecret = (ask: AgentAsk): ask is SecretAsk => ask.secret !== undefined;

export function SecretCard(props: AskCardOf<SecretAsk>) {
  const { agent, ask } = props;
  const onSaved = useAnswered(props);
  const { id, secret } = ask;
  const [secrets, setSecrets] = useState<ReadonlyArray<SecretRow>>();
  const saved = useRef<string>(undefined);
  const [once] = useState(() => crypto.randomUUID());
  useEffect(() => {
    let active = true;
    api.allSecrets().then(
      (rows) => {
        if (active) {
          setSecrets(rows);
        }
      },
      () => {
        if (active) {
          setSecrets([]);
        }
      },
    );
    return () => {
      active = false;
    };
  }, []);
  return (
    <AskCard {...props} label="Secret">
      {(skip) => (
        <>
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
                await saveSecret(name, repos, {
                  ...of,
                  ...(saved.current !== undefined && { createOnly: undefined }),
                });
                saved.current = all;
              }
              await api.answer(agent.id, [{ id, text: savedAs(name) }], once);
            }}
            onSaved={onSaved}
            beside={skip}
          />
        </>
      )}
    </AskCard>
  );
}
