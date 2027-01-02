import { api } from "./api.ts";
import type { PublicLink } from "./api.ts";
import { AgentLink } from "./agent-link.tsx";
import { Notice } from "./notice.tsx";
import type { Answered } from "./question.ts";
import { Act, Group, Item } from "./settings-part.tsx";
import { changeLink, LINK_ENDS, LinkAddress, linkHolds, SendLink } from "./share-chat.tsx";

export function SharedLinks({
  links: { value: links, problem },
}: {
  links: Answered<Array<PublicLink>>;
}) {
  return (
    <>
      <Notice problem={problem} />
      {links !== undefined && (
        <Group
          label="Shared links"
          note={
            links.length === 0
              ? "Share a thread from its menu, and its public link is listed here."
              : "Anyone with one of these links can read the copy of the thread behind it."
          }
        >
          {links.map((link) => (
            <Item key={link.agent} name={link.title} detail={linkHolds(link)}>
              {() => (
                <>
                  <LinkAddress link={link} />
                  <div className="share-acts">
                    <SendLink link={link} />
                    <AgentLink agent={link.agent} className="plain">
                      Open thread
                    </AgentLink>
                    <Act
                      label="Delete link"
                      isRisky
                      warning={LINK_ENDS}
                      run={async () =>
                        changeLink(link.agent, (await api.deleteLink(link.agent)).link)
                      }
                    />
                  </div>
                </>
              )}
            </Item>
          ))}
        </Group>
      )}
    </>
  );
}
