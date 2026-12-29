import { Fragment, useCallback } from "react";
import { moment } from "../clients/pi-roam/schedule-label.ts";
import type { ApprovalPrompt } from "../src/approvals.ts";
import { AgentLink } from "./agent-link.tsx";
import { api } from "./api.ts";
import { useRead } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { useWorkspace } from "./workspace.ts";

export function PromptLinks({
  agent,
  prompts,
}: {
  agent: string;
  prompts: ReadonlyArray<ApprovalPrompt>;
}) {
  const workspace = useWorkspace();
  return prompts.map(({ author, entry }, index) => (
    <Fragment key={entry}>
      {index > 0 && (index === prompts.length - 1 ? " and " : ", ")}
      <AgentLink agent={agent} entry={entry}>
        {workspace?.me.owner === author
          ? "you"
          : (workspace?.members.find((member) => member.owner === author)?.displayName ??
            "a member")}
      </AgentLink>
    </Fragment>
  ));
}

export function ApprovalDetails({
  agent,
  entry,
  tool,
}: {
  agent: string;
  entry: number;
  tool: string;
}) {
  const workspace = useWorkspace();
  const { value, problem } = useRead(
    useCallback(() => api.decisions(agent, entry), [agent, entry]),
  );
  if (problem !== undefined) {
    return <Notice problem={problem} />;
  }
  return value?.map(({ prompts, tool: called, owner, outcome, at }, index) => {
    const name =
      workspace?.me.owner === owner
        ? "you"
        : (workspace?.members.find((member) => member.owner === owner)?.displayName ?? "the owner");
    const label = {
      approved: `Approved by ${name}`,
      edited: `Edited and approved by ${name}`,
      overtaken: `Put aside when ${name} wrote a message`,
      refused: `Refused by ${name}`,
      expired: "Approval expired",
      withdrawn: "Approval withdrawn",
    }[outcome];
    return (
      <p className="quiet" key={index}>
        {prompts !== undefined && (
          <>
            Asked by <PromptLinks agent={agent} prompts={prompts} />
            <br />
          </>
        )}
        {tool !== called && `${called}: `}
        {label} · <time dateTime={new Date(at).toISOString()}>{moment(at, "en")}</time>
      </p>
    );
  });
}
