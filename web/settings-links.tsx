import { useState } from "react";
import type { PublicLink } from "./api.ts";
import { ChevronIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import type { Answered } from "./question.ts";
import { Group } from "./settings-part.tsx";
import { linkHolds, ShareThread } from "./share-chat.tsx";

export function SharedLinks({
  links: { value: links, problem },
}: {
  links: Answered<Array<PublicLink>>;
}) {
  const [opened, setOpened] = useState<PublicLink>();
  return (
    <>
      <Notice problem={problem} />
      {links !== undefined && (
        <Group
          label="Shared links"
          note={
            links.length === 0
              ? "Threads with a public link are listed here. To create one, open a thread’s menu and choose Share."
              : "Anyone with the link can read these threads."
          }
        >
          {links.map((link) => (
            <div key={link.agent} className="item">
              <button
                type="button"
                className="item-head"
                aria-haspopup="dialog"
                onClick={() => setOpened(link)}
              >
                <span className="what">
                  <span>{link.title}</span>
                  <span className="quiet">{linkHolds(link)}</span>
                </span>
                <ChevronIcon />
              </button>
            </div>
          ))}
        </Group>
      )}
      {opened !== undefined && (
        <ShareThread
          agent={opened.agent}
          name={opened.title}
          isFromSettings
          onClose={() => setOpened(undefined)}
        />
      )}
    </>
  );
}
