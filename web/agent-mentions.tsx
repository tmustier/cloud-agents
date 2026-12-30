import { imageLinks, markdownComponents } from "@earendil-works/elanor-markdown/react";
import type {
  MarkdownComponents,
  MarkdownInlineCodeProps,
  MarkdownLinkProps,
} from "@earendil-works/elanor-markdown/react";
import { createContext, use, useContext } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { AgentLink } from "./agent-link.tsx";
import { AGENT_PATH, agentIdOf, isOnMachine } from "./agent-ids.ts";

export { linkAgents } from "./agent-ids.ts";

/** Every agent, for rows that show another agent's name and state. */
export const AgentsContext = createContext<ReadonlyArray<AgentRow>>([]);

/** Stable across status updates, so they reach the chips but not every answer and code span. */
export const AgentIdsContext = createContext<ReadonlyArray<Pick<AgentRow, "id">> | undefined>(
  undefined,
);

export const useAgentIds = () => use(AgentIdsContext) ?? use(AgentsContext);

function agentOfLink({ target }: Pick<MarkdownLinkProps, "target">): string | undefined {
  if (target.kind === "local") {
    return AGENT_PATH.exec(target.raw)?.[1];
  }
  const url = URL.parse(target.href);
  return url !== null && url.origin === location.origin
    ? AGENT_PATH.exec(url.pathname)?.[1]
    : undefined;
}

function AgentChip({ id, written }: { id: string; written: string }) {
  const agent = useContext(AgentsContext).find((one) => one.id === id);
  return (
    <AgentLink agent={id} className="agent-chip" title={id} data-status={agent?.status}>
      {agent?.name ?? written}
    </AgentLink>
  );
}

function Link(props: MarkdownLinkProps) {
  const id = agentOfLink(props);
  const DefaultLink = markdownComponents.link;
  const { target } = props;
  if (isOnMachine(target.kind === "local" ? target.raw : target.href)) {
    return <span title="A file on the agent’s own machine">{props.children}</span>;
  }
  return id === undefined ? (
    <DefaultLink {...props} />
  ) : (
    <AgentChip id={id} written={id.slice(0, 8)} />
  );
}

function InlineCode(props: MarkdownInlineCodeProps) {
  const id = agentIdOf(props.code, useAgentIds());
  const DefaultCode = markdownComponents.inlineCode;
  return id === undefined ? <DefaultCode {...props} /> : <AgentChip id={id} written={props.code} />;
}

/** What an answer's Markdown draws differently: pictures as links, and agents by name, which open them. */
export const answerComponents: Partial<MarkdownComponents> = {
  ...imageLinks,
  link: Link,
  inlineCode: InlineCode,
};
