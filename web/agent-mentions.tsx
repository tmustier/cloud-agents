import { imageLinks, markdownComponents } from "@earendil-works/elanor-markdown/react";
import type {
  MarkdownComponents,
  MarkdownContentProps,
  MarkdownInlineCodeProps,
  MarkdownLinkProps,
} from "@earendil-works/elanor-markdown/react";
import { Children, cloneElement, createContext, isValidElement, use, useContext } from "react";
import type { ComponentType, ReactNode } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { AgentLink } from "./agent-link.tsx";
import { AGENT_PATH, agentIdOf, ID_IN_TEXT, isOnMachine } from "./agent-ids.ts";

const InLink = createContext(false);

/** Every agent, for rows that show another agent's name and state. */
export const AgentsContext = createContext<ReadonlyArray<AgentRow>>([]);

/** Stable across status updates, so they reach the chips but not every answer and code span. */
export const AgentIdsContext = createContext<ReadonlyArray<Pick<AgentRow, "id">> | undefined>(
  undefined,
);

const useAgentIds = () => use(AgentIdsContext) ?? use(AgentsContext);

function agentOfLink({ target }: Pick<MarkdownLinkProps, "target">): string | undefined {
  if (target.kind === "local") {
    return AGENT_PATH.exec(target.raw)?.[1];
  }
  const url = URL.parse(target.href);
  return url !== null && url.origin === location.origin && !url.search && !url.hash
    ? AGENT_PATH.exec(url.pathname)?.[1]
    : undefined;
}

const agentsByIdCache = new WeakMap<ReadonlyArray<AgentRow>, Map<string, AgentRow>>();

/** O(1) lookup table for `agents`, cached per array identity. */
export function agentsById(agents: ReadonlyArray<AgentRow>): Map<string, AgentRow> {
  const cached = agentsByIdCache.get(agents);
  if (cached !== undefined) {
    return cached;
  }
  const map = new Map(agents.map((agent) => [agent.id, agent]));
  agentsByIdCache.set(agents, map);
  return map;
}

function AgentChip({ id, written }: { id: string; written: string }) {
  const agent = agentsById(useContext(AgentsContext)).get(id);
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
  const label = <InLink value>{props.children}</InLink>;
  if (isOnMachine(target.kind === "local" ? target.raw : target.href)) {
    return <span title="A file on the agent’s own machine">{label}</span>;
  }
  return id === undefined ? (
    <DefaultLink {...props}>{label}</DefaultLink>
  ) : (
    <AgentChip id={id} written={id.slice(0, 8)} />
  );
}

function InlineCode(props: MarkdownInlineCodeProps) {
  const agents = useAgentIds();
  const id = use(InLink) ? undefined : agentIdOf(props.code, agents);
  const DefaultCode = markdownComponents.inlineCode;
  return id === undefined ? <DefaultCode {...props} /> : <AgentChip id={id} written={props.code} />;
}

/** What an answer's Markdown draws differently: pictures as links, and agents by name, which open them. */
export const answerComponents: Partial<MarkdownComponents> = {
  ...imageLinks,
  link: Link,
  inlineCode: InlineCode,
};

function Mention({ written }: { written: string }) {
  const id = agentIdOf(written, useAgentIds());
  return id === undefined ? written : <AgentChip id={id} written={id.slice(0, 8)} />;
}

function linkWords(child: ReactNode): ReactNode {
  // Elanor can wrap the final two words of a paragraph in a span to keep them together.
  if (
    isValidElement<MarkdownContentProps>(child) &&
    child.type === "span" &&
    typeof child.props.children === "string" &&
    ID_IN_TEXT.test(child.props.children)
  ) {
    return cloneElement(child, {}, linkWords(child.props.children));
  }
  if (typeof child !== "string" || !ID_IN_TEXT.test(child)) {
    return child;
  }
  return child
    .split(ID_IN_TEXT)
    .map((word, index) => (index % 2 === 0 ? word : <Mention key={index} written={word} />));
}

function withMentions<Props extends MarkdownContentProps>(Component: ComponentType<Props>) {
  return function WithMentions(props: Props) {
    const children = use(InLink) ? props.children : Children.map(props.children, linkWords);
    return <Component {...props}>{children}</Component>;
  };
}

/** In a chat answer, ids in prose link to agents. Markdown has already separated code and links from prose. */
export const chatComponents: Partial<MarkdownComponents> = {
  ...answerComponents,
  paragraph: withMentions(markdownComponents.paragraph),
  listItem: withMentions(markdownComponents.listItem),
  tableCell: withMentions(markdownComponents.tableCell),
  heading: withMentions(markdownComponents.heading),
  strong: withMentions(markdownComponents.strong),
  emphasis: withMentions(markdownComponents.emphasis),
  strikethrough: withMentions(markdownComponents.strikethrough),
  highlight: withMentions(markdownComponents.highlight),
  small: withMentions(markdownComponents.small),
  underline: withMentions(markdownComponents.underline),
  superscript: withMentions(markdownComponents.superscript),
  subscript: withMentions(markdownComponents.subscript),
  keyboard: withMentions(markdownComponents.keyboard),
};
