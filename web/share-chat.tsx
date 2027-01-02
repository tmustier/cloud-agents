import "./workspace.css";
import { GroupIcon } from "@earendil-works/elanor-icons-react/group";
import { LinkIcon } from "@earendil-works/elanor-icons-react/link";
import { LanguageIcon } from "@earendil-works/elanor-icons-react/language";
import { Button } from "@earendil-works/elanor-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { answers } from "./answers.ts";
import { api } from "./api.ts";
import type { PublicLink } from "./api.ts";
import { useAction, useAnswer, useCoarsePointer } from "./hooks.ts";
import { ChevronIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import type { Problem } from "./problem.ts";
import { Act } from "./settings-part.tsx";

// agent-default (not a user rule): 2027-01-02 — how long a button says that its link was copied.
const COPIED_MS = 2000;

function useCopy(text: string) {
  const [state, setState] = useState<"rests" | "copied" | "failed">("rests");
  useEffect(() => {
    if (state !== "copied") {
      return undefined;
    }
    const over = setTimeout(() => setState("rests"), COPIED_MS);
    return () => clearTimeout(over);
  }, [state]);
  const problem: Problem | undefined =
    state === "failed"
      ? { text: "The link couldn’t be copied.", signedOut: false, isHint: true }
      : undefined;
  const copy = () =>
    void navigator.clipboard.writeText(text).then(
      () => setState("copied"),
      () => setState("failed"),
    );
  return { isCopied: state === "copied", problem, copy };
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

function whenWords(at: number): string {
  const when = new Date(at);
  const time = clock.format(when);
  return when.toDateString() === new Date().toDateString() ? time : `${day.format(when)}, ${time}`;
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

export function linkHolds({ messages, files, at }: PublicLink): string {
  const what = [
    counted(messages, "message"),
    ...(files === 0 ? [] : [counted(files, "file")]),
  ].join(" and ");
  return `${what}, up to ${whenWords(at)}`;
}

/** Keeps what the pages know of a chat's link in step: its own, and the list of all of them. */
export function changeLink(agent: string, link: PublicLink | null): void {
  answers.linkOf(agent).change(() => ({ link }));
  answers.links.change((all) => [
    ...(link === null ? [] : [link]),
    ...all.filter((one) => one.agent !== agent),
  ]);
}

export const LINK_ENDS =
  "The link stops working for everyone. A new one will have another address.";

export const LinkAddress = ({ link: { url } }: { link: PublicLink }) => (
  <a className="link-address" href={url} target="_blank" rel="noreferrer">
    {url.replace(/^https?:\/\//, "")}
  </a>
);

export function SendLink({ link }: { link: PublicLink }) {
  const { isCopied, problem, copy } = useCopy(link.url);
  const hasShareSheet = useCoarsePointer() && "share" in navigator;
  // It rejects when the person closes the share sheet, which needs no words.
  const share = () => void navigator.share({ title: link.title, url: link.url }).catch(() => {});
  return (
    <>
      <Button type="button" onClick={hasShareSheet ? share : copy}>
        {hasShareSheet ? "Share link" : isCopied ? "Copied" : "Copy link"}
      </Button>
      <Notice problem={problem} />
    </>
  );
}

function PublicLinkPart({ agent, saidAt }: { agent: string; saidAt: number }) {
  const { value, problem, refresh } = useAnswer(answers.linkOf(agent));
  const action = useAction();
  const publish = () =>
    void action.run(async () => changeLink(agent, (await api.publishLink(agent)).link));
  const link = value?.link;
  return (
    <section className="setup public-link" aria-label="Public link">
      <div className="setup-line">
        <LanguageIcon />
        <span className="gist">Public link</span>
        {link !== undefined && <span className="from">{link === null ? "Off" : "On"}</span>}
      </div>
      <div className="public-link-body" aria-busy={value === undefined && problem === undefined}>
        {link ? (
          <>
            <LinkAddress link={link} />
            <p className="quiet">
              Anyone with the link can read {linkHolds(link)}.
              {saidAt > link.at && " There are newer messages."}
            </p>
            <div className="share-acts">
              <SendLink link={link} />
              {saidAt > link.at && (
                <Button
                  type="button"
                  hierarchy="secondary"
                  disabled={action.pending}
                  onClick={publish}
                >
                  Update
                </Button>
              )}
              <Act
                label="Delete link"
                isRisky
                warning={LINK_ENDS}
                run={async () => changeLink(agent, (await api.deleteLink(agent)).link)}
              />
            </div>
          </>
        ) : (
          <>
            <p className="quiet">
              Anyone with the link can read a copy of this thread as it is now: messages, pictures
              and files. Steps, such as commands, are left out.
            </p>
            <div className="share-acts">
              <Button
                type="button"
                disabled={action.pending || value === undefined}
                onClick={publish}
              >
                {action.pending ? "Creating…" : "Create link"}
              </Button>
            </div>
          </>
        )}
        <Notice problem={action.problem ?? problem} retry={() => void refresh()} />
      </div>
    </section>
  );
}

function Line({
  icon,
  label,
  about,
  onPress,
  children,
}: {
  icon: ReactNode;
  label: string;
  about: string;
  onPress: () => void;
  children?: ReactNode;
}) {
  return (
    <button type="button" className="setup-line" onClick={onPress}>
      {icon}
      <span className="gist">{label}</span>
      <span className="from">{about}</span>
      {children}
    </button>
  );
}

export function ShareChat({
  agent,
  saidAt,
  access,
  onAccess,
  onClose,
}: {
  agent: string;
  saidAt: number;
  access: string | undefined;
  onAccess: () => void;
  onClose: () => void;
}) {
  const { isCopied, problem, copy } = useCopy(`${location.origin}/a/${agent}`);
  return (
    <dialog
      ref={(element) => {
        if (element?.open === false) {
          element.showModal();
          element.focus();
        }
      }}
      tabIndex={-1}
      className="share share-chat"
      aria-label="Share thread"
      onClose={onClose}
    >
      <h2>Share thread</h2>
      <PublicLinkPart agent={agent} saidAt={saidAt} />
      <div className="setup">
        <Line
          icon={<LinkIcon />}
          label={isCopied ? "Copied" : "Copy private link"}
          about={access === undefined ? "For you only" : "Needs sign-in"}
          onPress={copy}
        />
        {access !== undefined && (
          <Line icon={<GroupIcon />} label="Workspace" about={access} onPress={onAccess}>
            <ChevronIcon />
          </Line>
        )}
      </div>
      <Notice problem={problem} />
      <div className="share-acts">
        <button type="button" className="plain" onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  );
}
