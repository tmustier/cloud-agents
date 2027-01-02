import { Button } from "@earendil-works/elanor-react";
import type { AgentAsk, AskedSignIn } from "../clients/pi-roam/shared/agent-row.ts";
import { api } from "./api.ts";
import { AskCard } from "./ask-card.tsx";
import type { AskCardOf } from "./ask-card.tsx";
import { canComeBack } from "./home-screen.tsx";
import { useAction, useStillHere } from "./hooks.ts";
import { Notice } from "./notice.tsx";

type SignInAsk = AgentAsk & { connect: AskedSignIn };

export const asksSignIn = (ask: AgentAsk): ask is SignInAsk => ask.connect !== undefined;

/** An app's ID, which is long, by its beginning and the last of its first part. */
const shortId = (id: string): string => {
  const [first = id] = id.split(".");
  return first.length > 14 ? `${first.slice(0, 6)}…${first.slice(-4)}` : first;
};

const providerOf = (serviceId: string): string | undefined =>
  /^(?:gmail|google)/.test(serviceId) ? "Google" : undefined;

/** A sign-in that an agent asks its owner to do. The question closes by itself once the service sent them back. */
export function ConnectCard(props: AskCardOf<SignInAsk>) {
  const { agent, ask } = props;
  const { connector, purpose, client, service = connector, serviceId = connector } = ask.connect;
  const signIn = useAction();
  const stillHere = useStillHere();
  return (
    <AskCard {...props} label="Sign-in">
      {(skip) => (
        <div className="fields">
          {client !== undefined && (
            <dl className="allowed">
              <dt>App</dt>
              <dd>{shortId(client)}</dd>
              <dt>Its secret</dt>
              <dd>Stored securely, not shown here</dd>
            </dl>
          )}
          <Notice problem={signIn.problem} />
          <fieldset className="does" disabled={signIn.pending}>
            <Button
              disabled={signIn.pending}
              onClick={() =>
                void signIn.run(async () => {
                  const { authUrl } = await api.signInFor(connector, {
                    agent: agent.id,
                    for: purpose,
                    returns: canComeBack,
                  });
                  if (!stillHere()) {
                    return;
                  }
                  if (authUrl === undefined) {
                    throw new Error(`${service} didn’t return a sign-in page.`);
                  }
                  location.assign(authUrl);
                })
              }
            >
              {signIn.pending ? "Opening…" : `Sign in to ${providerOf(serviceId) ?? service}`}
            </Button>
            {skip}
          </fieldset>
        </div>
      )}
    </AskCard>
  );
}
