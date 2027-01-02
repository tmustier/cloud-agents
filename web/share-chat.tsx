import "./workspace.css";
import { AddCommentIcon } from "@earendil-works/elanor-icons-react/add-comment";
import { ForumIcon } from "@earendil-works/elanor-icons-react/forum";
import { GroupIcon } from "@earendil-works/elanor-icons-react/group";
import { LinkIcon } from "@earendil-works/elanor-icons-react/link";
import { LinkOffIcon } from "@earendil-works/elanor-icons-react/link-off";
import { OpenInNewIcon } from "@earendil-works/elanor-icons-react/open-in-new";
import { Button } from "@earendil-works/elanor-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { answers } from "./answers.ts";
import { api } from "./api.ts";
import type { PublicLink } from "./api.ts";
import { Panel } from "./dialog.tsx";
import { go, useAction, useAnswer, useCoarsePointer } from "./hooks.ts";
import { ChevronIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

// agent-default (not a user rule): 2027-01-02 — how long a button says that its link was copied.
const COPIED_MS = 2000;

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

function whenWords(at: number): string {
  const when = new Date(at);
  const time = clock.format(when);
  return when.toDateString() === new Date().toDateString() ? time : `${day.format(when)}, ${time}`;
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

const sizeOf = ({ messages, files }: PublicLink): string =>
  [counted(messages, "message"), ...(files === 0 ? [] : [counted(files, "file")])].join(", ");

export const linkHolds = (link: PublicLink): string => `${sizeOf(link)} · ${whenWords(link.at)}`;

/** Ahead of its sheet, which then opens at the size it keeps. */
export const lookUpLink = (agent: string): void => void answers.linkOf(agent).look();

/** Keeps what the pages know of a thread's link in step: its own, and the list of all of them. */
function changeLink(agent: string, link: PublicLink | null): void {
  answers.linkOf(agent).change(() => ({ link }));
  answers.links.change((all) => [
    ...(link === null ? [] : [link]),
    ...all.filter((one) => one.agent !== agent),
  ]);
}

async function publish(agent: string): Promise<PublicLink> {
  const { link } = await api.publishLink(agent);
  if (link === null) {
    throw new Error("The link couldn’t be created.");
  }
  changeLink(agent, link);
  return link;
}

/** Safari copies what comes later only if the copy itself begins with the press. */
async function copyText(text: Promise<string>): Promise<void> {
  const plain = text.then((value) => new Blob([value], { type: "text/plain" }));
  const copied = navigator.clipboard.write([new ClipboardItem({ "text/plain": plain })]).then(
    () => true,
    () => false,
  );
  await text;
  if (!(await copied)) {
    throw new Error("The link couldn’t be copied.");
  }
}

function Line({
  icon,
  label,
  about,
  isDisabled,
  kind,
  onPress,
  children,
}: {
  icon: ReactNode;
  label: string;
  about?: string;
  isDisabled?: boolean;
  kind?: "stop";
  onPress: () => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className="setup-line"
      data-kind={kind}
      disabled={isDisabled}
      onClick={onPress}
    >
      {icon}
      <span className="gist">{label}</span>
      {about !== undefined && <span className="from">{about}</span>}
      {children}
    </button>
  );
}

export function ShareThread({
  agent,
  name,
  saidAt,
  access,
  isFromSettings = false,
  onAccess,
  onClose,
}: {
  agent: string;
  name: string;
  saidAt?: number;
  /** Who in the workspace can open it, where there is anyone else. */
  access?: string | undefined;
  isFromSettings?: boolean;
  onAccess?: () => void;
  onClose: () => void;
}) {
  const { value, problem, refresh } = useAnswer(answers.linkOf(agent));
  const action = useAction();
  const [doing, setDoing] = useState<"send" | "add" | "end">();
  const [copied, setCopied] = useState<"public" | "private">();
  const [isEnding, setEnding] = useState(false);
  const hasShareSheet = useCoarsePointer() && "share" in navigator;
  useEffect(() => {
    if (copied === undefined) {
      return undefined;
    }
    const over = setTimeout(() => setCopied(undefined), COPIED_MS);
    return () => clearTimeout(over);
  }, [copied]);
  const link = value?.link;
  const act = (what: NonNullable<typeof doing>, work: () => Promise<void>) => {
    setDoing(what);
    void action.run(work);
  };
  const linkToSend = async () =>
    link ??
    (value === undefined ? (await api.publicLink(agent)).link : null) ??
    (await publish(agent));
  const send = () =>
    act("send", async () => {
      if (hasShareSheet) {
        const { title, url } = await linkToSend();
        // It rejects when the person closes the share sheet, which needs no words.
        void navigator.share({ title, url }).catch(() => {});
      } else {
        await copyText(linkToSend().then(({ url }) => url));
        setCopied("public");
      }
    });
  const copyPrivate = () =>
    act("send", async () => {
      await copyText(Promise.resolve(`${location.origin}/a/${agent}`));
      setCopied("private");
    });
  const does = (what: typeof doing) => action.pending && doing === what;
  return (
    <Panel
      title={isEnding ? "Turn off public link?" : "Share"}
      about={name}
      className="share-thread"
      onClose={onClose}
    >
      {(close) =>
        isEnding ? (
          <>
            <p>It will stop working for everyone who has it.</p>
            <Notice problem={action.problem} />
            <div className="share-main">
              <Button
                type="button"
                disabled={action.pending}
                onClick={() =>
                  act("end", async () => {
                    changeLink(agent, (await api.deleteLink(agent)).link);
                    if (isFromSettings) {
                      close();
                    } else {
                      setEnding(false);
                    }
                  })
                }
              >
                {does("end") ? "Turning off…" : "Turn off"}
              </Button>
              <Button type="button" hierarchy="secondary" onClick={() => setEnding(false)}>
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            <p>
              {link
                ? `Anyone with the public link can read this thread and its files, up to ${whenWords(link.at)}.`
                : "Anyone with the public link can read this thread and its files. New messages and commands aren’t included."}
            </p>
            <Notice problem={action.problem ?? problem} retry={() => void refresh()} />
            <div className="share-main">
              <Button type="button" disabled={action.pending} onClick={send}>
                {does("send") && !link && value !== undefined
                  ? "Creating link…"
                  : hasShareSheet
                    ? "Share public link"
                    : copied === "public"
                      ? "Copied"
                      : "Copy public link"}
              </Button>
            </div>
            <div className="setup">
              {link && (
                <a className="setup-line" href={link.url} target="_blank" rel="noreferrer">
                  <OpenInNewIcon />
                  <span className="gist">View shared page</span>
                  <span className="from">{sizeOf(link)}</span>
                </a>
              )}
              {link && saidAt !== undefined && saidAt > link.at && (
                <Line
                  icon={<AddCommentIcon />}
                  label={does("add") ? "Adding new messages…" : "Add new messages"}
                  isDisabled={action.pending}
                  onPress={() => act("add", async () => void (await publish(agent)))}
                />
              )}
              {isFromSettings ? (
                <Line
                  icon={<ForumIcon />}
                  label="Open thread"
                  onPress={() => {
                    close();
                    go(`/a/${agent}`);
                  }}
                />
              ) : (
                <Line
                  icon={<LinkIcon />}
                  label={copied === "private" ? "Copied" : "Copy private link"}
                  about={
                    access === undefined || access === "Private"
                      ? "Works only for you"
                      : "Works for your workspace"
                  }
                  onPress={copyPrivate}
                />
              )}
              {access !== undefined && onAccess !== undefined && (
                <Line icon={<GroupIcon />} label="Workspace" about={access} onPress={onAccess}>
                  <ChevronIcon />
                </Line>
              )}
              {link && (
                <Line
                  icon={<LinkOffIcon />}
                  kind="stop"
                  label="Turn off public link"
                  onPress={() => setEnding(true)}
                />
              )}
            </div>
          </>
        )
      }
    </Panel>
  );
}
