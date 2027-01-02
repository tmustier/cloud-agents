import { AccountTreeIcon } from "@earendil-works/elanor-icons-react/account-tree";
import { EditIcon } from "@earendil-works/elanor-icons-react/edit";
import { FolderIcon } from "@earendil-works/elanor-icons-react/folder";
import { FormatListBulletedIcon } from "@earendil-works/elanor-icons-react/format-list-bulleted";
import { KeepIcon } from "@earendil-works/elanor-icons-react/keep";
import { LayersIcon } from "@earendil-works/elanor-icons-react/layers";
import { PaymentsIcon } from "@earendil-works/elanor-icons-react/payments";
import { StopCircleIcon } from "@earendil-works/elanor-icons-react/stop-circle";
import { UnfoldMoreIcon } from "@earendil-works/elanor-icons-react/unfold-more";
import { Drawer } from "@earendil-works/elanor-react";
import type { ReactNode } from "react";
import type { AgentRow, AgentTopic } from "../clients/pi-roam/shared/agent-row.ts";
import { contextText, costText, percentText, shareOf } from "./figure-text.ts";
import type { FigureValues } from "./figures.tsx";
import { ChevronIcon, PinnedIcon, ShareIcon } from "./icons.tsx";
import { ticks } from "./haptics.ts";
import { ModelPicker } from "./model-picker.tsx";
import type { Picks } from "./model-picker.tsx";
import { Sheet } from "./sheet.tsx";
import { TopicPage } from "./topics.tsx";
import { hasTopics, topicsLine } from "./topics-line.ts";

export type SheetLine = { value: string; about?: string | undefined; run: () => void };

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
  onRename: (() => void) | undefined;
  about: ReactNode;
  pin: { pinned: boolean; toggle: () => void } | undefined;
  project: SheetLine | undefined;
  sharing: SheetLine | undefined;
  picks: Picks | undefined;
  modelNotice: ReactNode;
  figures: FigureValues | undefined;
  onCompact: (() => void) | undefined;
  plan: ReactNode;
  topics: AgentRow["topics"];
  onTopic: ((topic: AgentTopic) => void) | undefined;
  started: SheetLine | undefined;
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
                {pin.pinned ? "At the top of Threads" : "Keep at the top of Threads"}
              </span>
              {pin.pinned && <span className="pin-act">Unpin</span>}
            </button>
          </div>
        )}
        {(project !== undefined || sharing !== undefined || picks !== undefined) && (
          <div className="setup" role="group" aria-label="Project, sharing and model">
            {project !== undefined && lineOf(<FolderIcon />, project)}
            {sharing !== undefined && (
              <button type="button" className="setup-line" onClick={leaveFor(sharing.run)}>
                <ShareIcon />
                <span className="gist">{sharing.value}</span>
                {sharing.about !== undefined && <span className="from">{sharing.about}</span>}
                <ChevronIcon />
              </button>
            )}
            {picks !== undefined && <ModelPicker inCard {...picks} />}
          </div>
        )}
        {modelNotice}
        {figures !== undefined && (
          <div className="setup" role="group" aria-label="Usage">
            <div className="setup-line">
              <LayersIcon />
              {figures.context === undefined ? (
                <>
                  <span className="gist">Context</span>
                  <span className="from">available after the next reply</span>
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
