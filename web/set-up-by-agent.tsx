import { Button } from "@earendil-works/elanor-react";
import { useState } from "react";
import { api } from "./api.ts";
import { go, useAction, useStillHere } from "./hooks.ts";
import { lastChoice } from "./last-choice.ts";
import { Notice } from "./notice.tsx";
import { Act } from "./settings-part.tsx";
import { beginStart } from "./starting.ts";
import { startAgent } from "./start-agent.ts";

type Purpose = "agents" | "send";

const taskFor = (id: string, purpose: Purpose): string =>
  [
    purpose === "send"
      ? `Set up my Send button for the connection ${id}, so that the emails I approve go out through my own sign-in.`
      : `Connect ${id} for my agents.`,
    `Google wants an app of my own for that account first. Make it for me: connect_account (connector ${id}, for ${purpose}) says how, and keep_secret keeps its secret, so I copy nothing. I sign in to Google when you show me your desktop.`,
    purpose === "send"
      ? "Tell me once it is set up."
      : "Once it is connected, check that you can read something there and tell me.",
  ].join("\n\n");

/** Has an agent make the owner's app at Google, which leaves them the sign-in alone. */
export function SetUpByAgent({
  id,
  purpose,
  onByHand,
  onClose,
}: {
  id: string;
  purpose: Purpose;
  onByHand: () => void;
  onClose: () => void | Promise<void>;
}) {
  const action = useAction();
  const stillHere = useStillHere();
  const [requestId] = useState(() => crypto.randomUUID());
  const start = async () => {
    const choice = lastChoice(await api.models());
    if (choice === undefined) {
      throw new Error("Connect a model provider under Models first.");
    }
    const task = taskFor(id, purpose);
    const agent = await startAgent(
      beginStart({ task, model: choice.model }),
      () =>
        Promise.resolve({
          task,
          files: [],
          ...choice,
          // Of the sandboxes, this one alone has a desktop with Chrome.
          sandboxProvider: "cloudflare" as const,
          requestId,
          sendsDraft: false,
        }),
      {},
    );
    if (stillHere()) {
      go(`/a/${agent}`);
    }
  };
  return (
    <div className="fields">
      <p>
        Google wants an app of your own for each account. An agent makes it on its desktop, and you
        sign in to Google when it asks. There is nothing to copy.
      </p>
      <Notice problem={action.problem} />
      <div className="does">
        <Button type="button" disabled={action.pending} onClick={() => void action.run(start)}>
          Have an agent set it up
        </Button>
        <button type="button" className="plain" onClick={onByHand}>
          Do it myself
        </button>
        <Act label="Cancel" run={async () => onClose()} />
      </div>
    </div>
  );
}
