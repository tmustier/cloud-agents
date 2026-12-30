import { answers } from "./answers.ts";
import { fileUrl } from "./api.ts";
import { Loading } from "./cloud.tsx";
import { ServiceIcon } from "./connector-directory.tsx";
import { timeOf } from "./days.ts";
import { go, useAnswer } from "./hooks.ts";
import { ChevronIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import type { Shown } from "./work-views.tsx";

/** What a sign-in that an agent asked for allowed, and to whom. */
export function SignedInShown(shown: Shown) {
  const { value: view, problem } = useAnswer(answers.signedInView(fileUrl(shown.id, shown.shared)));
  if (view === undefined) {
    return problem === undefined ? <Loading what="sign-in" /> : <Notice problem={problem} />;
  }
  const { service, serviceId, purpose, account, allows, where, at } = view;
  const name = purpose === "send" ? "Your Send button is on" : `${service} is connected`;
  return (
    <figure id={`view-${shown.id}`} className="view signed-in">
      <button
        type="button"
        className="view-head"
        aria-label={`${name}. Open Connections`}
        disabled={shown.shared !== undefined}
        onClick={() => go("/settings/connections")}
      >
        <ServiceIcon id={serviceId} />
        <span className="name">{name}</span>
        <span className="quiet">{timeOf(at)}</span>
        {shown.shared === undefined && <ChevronIcon />}
      </button>
      <dl className="allowed">
        <dt>Account</dt>
        <dd>{account ?? `${service} doesn’t say`}</dd>
        <dt>Allows</dt>
        <dd>{allows}</dd>
        <dt>Allowed</dt>
        <dd>{where === "desktop" ? "On the agent’s desktop" : "By you, from the card"}</dd>
        <dt>Lasts</dt>
        <dd>Until you remove it in Connections</dd>
      </dl>
    </figure>
  );
}
