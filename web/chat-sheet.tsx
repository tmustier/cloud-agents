import { AccountCircleIcon } from "@earendil-works/elanor-icons-react/account-circle";
import { CompressIcon } from "@earendil-works/elanor-icons-react/compress";
import { DataUsageIcon } from "@earendil-works/elanor-icons-react/data-usage";
import { EditIcon } from "@earendil-works/elanor-icons-react/edit";
import { FolderOpenIcon } from "@earendil-works/elanor-icons-react/folder-open";
import { FormatListBulletedIcon } from "@earendil-works/elanor-icons-react/format-list-bulleted";
import { GroupIcon } from "@earendil-works/elanor-icons-react/group";
import { KeepIcon } from "@earendil-works/elanor-icons-react/keep";
import { KeepOffIcon } from "@earendil-works/elanor-icons-react/keep-off";
import { MarkChatUnreadIcon } from "@earendil-works/elanor-icons-react/mark-chat-unread";
import { SnoozeIcon } from "@earendil-works/elanor-icons-react/snooze";
import { StopCircleIcon } from "@earendil-works/elanor-icons-react/stop-circle";
import { Drawer } from "@earendil-works/elanor-react";
import type { ReactNode } from "react";
import type { AgentRow, AgentTopic } from "../clients/pi-roam/agent-row.ts";
import { ChangesIcon, DesktopIcon, MoreIcon } from "./icons.tsx";
import { ModelRow, ModeRow } from "./model-picker.tsx";
import type { Picks } from "./model-picker.tsx";
import { TopicPage } from "./topics.tsx";
import { hasTopics, topicsLine } from "./topics-line.ts";

export type SheetItem = {
  name: string;
  label: string;
  run: () => Promise<void>;
  disabled: boolean;
};

const ICONS = new Map<string, ReactNode>([
  ["pin", <KeepIcon key="pin" />],
  ["unpin", <KeepOffIcon key="unpin" />],
  ["later", <SnoozeIcon key="later" />],
  ["stop", <StopCircleIcon key="stop" />],
  ["changes", <ChangesIcon key="changes" />],
  ["desktop", <DesktopIcon key="desktop" />],
  ["usage", <DataUsageIcon key="usage" />],
  ["rename", <EditIcon key="rename" />],
  ["share", <GroupIcon key="share" />],
  ["move", <FolderOpenIcon key="move" />],
  ["profile", <AccountCircleIcon key="profile" />],
  ["unread", <MarkChatUnreadIcon key="unread" />],
  ["compact", <CompressIcon key="compact" />],
]);
const FIRST = ["pin", "unpin", "later", "stop"] as const;
/** What the bar over the chat has. */
const IN_BAR = new Set(["archive", "restore"]);

/** What a phone shows for a chat's More: what can be changed about it and done with it, the rarer of it a press further. */
export function ChatSheet({
  isOpen,
  onOpenChange,
  name,
  about,
  picks,
  topics,
  onTopic,
  items,
  act,
}: {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  name: string;
  /** Lines under the name. */
  about: ReactNode;
  /** Undefined for someone who can't change the model. */
  picks: Picks | undefined;
  topics: AgentRow["topics"];
  /** Undefined for a reader who can't write here. */
  onTopic: ((topic: AgentTopic) => void) | undefined;
  items: ReadonlyArray<SheetItem>;
  act: (work: () => Promise<void>) => void;
}) {
  const shown = items.filter((item) => !IN_BAR.has(item.name));
  const first = FIRST.flatMap((name) => shown.filter((item) => item.name === name));
  const rest = shown.filter((item) => !first.includes(item));
  const rowOf = (item: SheetItem) => (
    <Drawer.Close
      key={item.name}
      className="sheet-row"
      data-kind={item.name}
      disabled={item.disabled}
      onClick={() => {
        onOpenChange(false);
        act(item.run);
      }}
    >
      {ICONS.get(item.name)}
      <span className="what">{item.label}</span>
    </Drawer.Close>
  );
  return (
    <Drawer.Root open={isOpen} onOpenChange={onOpenChange}>
      <Sheet title={name} about={about}>
        {(picks !== undefined || hasTopics(topics)) && (
          <div className="sheet-rows">
            {picks !== undefined && (
              <>
                <ModelRow {...picks} />
                <ModeRow {...picks} mode="thinking" />
              </>
            )}
            {hasTopics(topics) && (
              <Further
                icon={<FormatListBulletedIcon />}
                label="Topics"
                value={topicsLine(topics.list, 1)}
              >
                <TopicPage
                  list={topics.list}
                  onPick={
                    onTopic &&
                    ((topic) => {
                      onOpenChange(false);
                      onTopic(topic);
                    })
                  }
                />
              </Further>
            )}
          </div>
        )}
        {first.length === 0 ? (
          <div className="sheet-rows">{rest.map(rowOf)}</div>
        ) : (
          <>
            <div className="sheet-rows">{first.map(rowOf)}</div>
            <div className="sheet-rows">
              <Further icon={<MoreIcon />} label="More">
                <div className="sheet-rows">
                  {picks !== undefined && <ModeRow {...picks} mode="speed" />}
                  {rest.map(rowOf)}
                </div>
              </Further>
            </div>
          </>
        )}
      </Sheet>
    </Drawer.Root>
  );
}

function Sheet({
  title,
  about,
  isFurther = false,
  children,
}: {
  title: string;
  about?: ReactNode;
  isFurther?: boolean;
  children: ReactNode;
}) {
  return (
    <Drawer.Portal>
      <Drawer.Backdrop className="scrim" forceRender={isFurther} />
      <Drawer.Viewport>
        <Drawer.Popup className="sheet chat-sheet">
          <Drawer.Content>
            <div className="grab" aria-hidden="true" />
            <Drawer.Title className="name">{title}</Drawer.Title>
            {about}
            {children}
          </Drawer.Content>
        </Drawer.Popup>
      </Drawer.Viewport>
    </Drawer.Portal>
  );
}

/** A row that opens a sheet over this one. */
function Further({
  icon,
  label,
  value,
  children,
}: {
  icon: ReactNode;
  label: string;
  value?: string;
  children: ReactNode;
}) {
  return (
    <Drawer.Root>
      <Drawer.Trigger className="sheet-row">
        {icon}
        <span className="what">{label}</span>
        {value !== undefined && <span className="value">{value}</span>}
      </Drawer.Trigger>
      <Sheet title={label} isFurther>
        {children}
      </Sheet>
    </Drawer.Root>
  );
}
