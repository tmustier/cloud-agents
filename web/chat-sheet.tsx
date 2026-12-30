import { AccountTreeIcon } from "@earendil-works/elanor-icons-react/account-tree";
import { EditIcon } from "@earendil-works/elanor-icons-react/edit";
import { FolderIcon } from "@earendil-works/elanor-icons-react/folder";
import { FormatListBulletedIcon } from "@earendil-works/elanor-icons-react/format-list-bulleted";
import { GroupIcon } from "@earendil-works/elanor-icons-react/group";
import { KeepIcon } from "@earendil-works/elanor-icons-react/keep";
import { LayersIcon } from "@earendil-works/elanor-icons-react/layers";
import { PaymentsIcon } from "@earendil-works/elanor-icons-react/payments";
import { StopCircleIcon } from "@earendil-works/elanor-icons-react/stop-circle";
import { UnfoldMoreIcon } from "@earendil-works/elanor-icons-react/unfold-more";
import { Drawer } from "@earendil-works/elanor-react";
import type { ReactNode } from "react";
import type { AgentRow, AgentTopic } from "../clients/pi-roam/agent-row.ts";
import { contextText, costText, percentText, shareOf } from "./figure-text.ts";
import type { FigureValues } from "./figures.tsx";
import { ChevronIcon, PinnedIcon } from "./icons.tsx";
import { ticks } from "./haptics.ts";
import { ModelPicker } from "./model-picker.tsx";
import type { Picks } from "./model-picker.tsx";
import { TopicPage } from "./topics.tsx";
import { hasTopics, topicsLine } from "./topics-line.ts";

/** A line of the sheet: what is so, more about it, and what a press does to it. */
export type SheetLine = { value: string; about?: string | undefined; run: () => void };

/** What a phone shows for a chat's More: what it runs on, in the look of the card that starts an agent, and what it used. */
export function ChatSheet({
  isOpen,
  onOpenChange,
  name,
  onRename,
  about,
  pin,
  project,
  sharing,
  picks,
  modelNotice,
  figures,
  onCompact,
  plan,
  topics,
  onTopic,
  started,
  stop,
}: {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  name: string;
  /** Undefined for someone who can't. */
  onRename: (() => void) | undefined;
  /** Lines under the name. */
  about: ReactNode;
  pin: { pinned: boolean; toggle: () => void } | undefined;
  project: SheetLine | undefined;
  sharing: SheetLine | undefined;
  /** Undefined for someone who can't change the model. */
  picks: Picks | undefined;
  modelNotice: ReactNode;
  /** Undefined until they are known. */
  figures: FigureValues | undefined;
  /** Undefined while it can't be done. */
  onCompact: (() => void) | undefined;
  /** What is left of the subscription. */
  plan: ReactNode;
  topics: AgentRow["topics"];
  /** Undefined for a reader who can't write here. */
  onTopic: ((topic: AgentTopic) => void) | undefined;
  /** The agents it started. */
  started: SheetLine | undefined;
  /** Ends the work of this agent and those below it. */
  stop: { label: string; run: () => void } | undefined;
}) {
  const leaveFor = (run: () => void) => () => {
    onOpenChange(false);
    run();
  };
  const lineOf = (icon: ReactNode, { value, about: more, run }: SheetLine) => (
    <button type="button" className="setup-line" onClick={leaveFor(run)}>
      {icon}
      <span className="gist">{value}</span>
      {more !== undefined && <span className="from">{more}</span>}
      <UnfoldMoreIcon />
    </button>
  );
  return (
    <Drawer.Root open={isOpen} onOpenChange={onOpenChange}>
      <Sheet
        title={
          onRename === undefined ? (
            name
          ) : (
            <button type="button" aria-label={`Rename ${name}`} onClick={leaveFor(onRename)}>
              {name} <EditIcon />
            </button>
          )
        }
        about={about}
      >
        {pin !== undefined && (
          <div className="setup">
            <button
              ref={ticks}
              type="button"
              className="setup-line"
              data-kind="pin"
              data-pinned={pin.pinned ? "" : undefined}
              onClick={pin.toggle}
            >
              {pin.pinned ? <PinnedIcon /> : <KeepIcon />}
              <span className="gist">{pin.pinned ? "Pinned" : "Pin"}</span>
              <span className="from">
                {pin.pinned ? "At the top of Threads" : "Keep at the top"}
              </span>
              {pin.pinned && <span className="pin-act">Unpin</span>}
            </button>
          </div>
        )}
        {(project !== undefined || sharing !== undefined || picks !== undefined) && (
          <div className="setup" role="group" aria-label="Where it works, and with what">
            {project !== undefined && lineOf(<FolderIcon />, project)}
            {sharing !== undefined && lineOf(<GroupIcon />, sharing)}
            {picks !== undefined && <ModelPicker inCard {...picks} />}
          </div>
        )}
        {modelNotice}
        {figures !== undefined && (
          <div className="setup" role="group" aria-label="What it used">
            <div className="setup-line">
              <LayersIcon />
              {figures.context === undefined ? (
                <>
                  <span className="gist">Context</span>
                  <span className="from">known after its next answer</span>
                </>
              ) : (
                <>
                  <span className="gist">{percentText(shareOf(figures))} full</span>
                  <span className="from">{contextText(figures)} context</span>
                </>
              )}
              {onCompact !== undefined && (
                <button type="button" className="line-act" onClick={leaveFor(onCompact)}>
                  Compact
                </button>
              )}
            </div>
            <button type="button" className="setup-line" onClick={leaveFor(figures.onUsage)}>
              <PaymentsIcon />
              <span className="gist">{costText(figures.spent)}</span>
              <span className="from">at API prices</span>
              <ChevronIcon />
            </button>
            {plan}
          </div>
        )}
        {(hasTopics(topics) || started !== undefined || stop !== undefined) && (
          <div className="setup">
            {hasTopics(topics) && (
              <Drawer.Root>
                <Drawer.Trigger className="setup-line">
                  <FormatListBulletedIcon />
                  <span className="gist">Topics</span>
                  <span className="from">{topicsLine(topics.list, 1)}</span>
                  <ChevronIcon />
                </Drawer.Trigger>
                <Sheet title="Topics" isFurther>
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
                </Sheet>
              </Drawer.Root>
            )}
            {started !== undefined && (
              <button type="button" className="setup-line" onClick={leaveFor(started.run)}>
                <AccountTreeIcon />
                <span className="gist">{started.value}</span>
                {started.about !== undefined && <span className="from">{started.about}</span>}
                <ChevronIcon />
              </button>
            )}
            {stop !== undefined && (
              <button
                type="button"
                className="setup-line"
                data-kind="stop"
                onClick={leaveFor(stop.run)}
              >
                <StopCircleIcon />
                <span className="gist">{stop.label}</span>
              </button>
            )}
          </div>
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
  title: ReactNode;
  about?: ReactNode;
  isFurther?: boolean;
  children: ReactNode;
}) {
  return (
    <Drawer.Portal>
      <Drawer.Backdrop className="scrim" forceRender={isFurther} />
      <Drawer.Viewport>
        <Drawer.Popup
          className="sheet chat-sheet"
          render={(props, state) => <div {...props} inert={!state.open} />}
        >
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
