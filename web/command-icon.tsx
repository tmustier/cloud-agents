import { AccountTreeIcon } from "@earendil-works/elanor-icons-react/account-tree";
import { ArchiveIcon } from "@earendil-works/elanor-icons-react/archive";
import { ArrowDownwardIcon } from "@earendil-works/elanor-icons-react/arrow-downward";
import { ArrowUpwardIcon } from "@earendil-works/elanor-icons-react/arrow-upward";
import { CompressIcon } from "@earendil-works/elanor-icons-react/compress";
import { KeepIcon } from "@earendil-works/elanor-icons-react/keep";
import { MarkChatUnreadIcon } from "@earendil-works/elanor-icons-react/mark-chat-unread";
import { ReplyIcon } from "@earendil-works/elanor-icons-react/reply";
import { SkipNextIcon } from "@earendil-works/elanor-icons-react/skip-next";
import { SnoozeIcon } from "@earendil-works/elanor-icons-react/snooze";
import { SwapVertIcon } from "@earendil-works/elanor-icons-react/swap-vert";
import { UnarchiveIcon } from "@earendil-works/elanor-icons-react/unarchive";
import { UndoIcon } from "@earendil-works/elanor-icons-react/undo";
import type { ReactNode } from "react";
import {
  ArchivePlaceIcon,
  ChatIcon,
  ChevronIcon,
  ClockIcon,
  CloseIcon,
  CostIcon,
  DesktopIcon,
  DoneIcon,
  FilesIcon,
  FocusIcon,
  KeyboardIcon,
  ModelsIcon,
  NewIcon,
  PenIcon,
  ProfilesIcon,
  ProjectsIcon,
  SendIcon,
  SettingsIcon,
  ShareIcon,
  StopIcon,
  TerminalIcon,
} from "./icons.tsx";

const ICONS = new Map<string, ReactNode>(
  Object.entries({
    answer: <DoneIcon />,
    approve: <DoneIcon />,
    archive: <ArchiveIcon />,
    archived: <ArchivePlaceIcon />,
    changes: <FilesIcon />,
    compact: <CompressIcon />,
    cost: <CostIcon />,
    desktop: <DesktopIcon />,
    focus: <FocusIcon />,
    keys: <KeyboardIcon />,
    later: <SnoozeIcon />,
    models: <ModelsIcon />,
    move: <ProjectsIcon />,
    new: <NewIcon />,
    next: <ArrowDownwardIcon />,
    open: <ChatIcon />,
    order: <SwapVertIcon />,
    pin: <KeepIcon />,
    previous: <ArrowUpwardIcon />,
    profile: <ProfilesIcon />,
    refuse: <CloseIcon />,
    rename: <PenIcon />,
    reply: <ReplyIcon />,
    restore: <UnarchiveIcon />,
    scheduled: <ClockIcon />,
    send: <SendIcon />,
    settings: <SettingsIcon />,
    share: <ShareIcon />,
    skip: <SkipNextIcon />,
    started: <AccountTreeIcon />,
    stop: <StopIcon />,
    terminal: <TerminalIcon />,
    undo: <UndoIcon />,
    unread: <MarkChatUnreadIcon />,
    usage: <CostIcon />,
  }),
);

export function CommandIcon({ name }: { name: string }) {
  return (
    <span className="command-icon" aria-hidden="true">
      {ICONS.get(/^[a-z]*/.exec(name)?.[0] ?? "") ?? <ChevronIcon />}
    </span>
  );
}
