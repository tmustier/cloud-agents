import { KeyboardArrowDownIcon } from "@earendil-works/elanor-icons-react/keyboard-arrow-down";
import { OpenInFullIcon } from "@earendil-works/elanor-icons-react/open-in-full";
import { Button } from "@earendil-works/elanor-react";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { moment } from "../clients/pi-roam/schedule-label.ts";
import { askView, isRelinked, RELINKED } from "../src/ask-view.ts";
import { editableMail, losesFiles, mailChanges } from "../src/mail-edit.ts";
import type { MailEdit } from "../src/mail-edit.ts";
import { PromptLinks } from "./approval-details.tsx";
import { AgentLink } from "./agent-link.tsx";
import { api } from "./api.ts";
import type { Approval } from "./api.ts";
import { callOf } from "./call-key.ts";
import { ticks } from "./haptics.ts";
import { HeldPress, prefersReducedMotion, useHeightMorph, useHeld } from "./held.tsx";
import { problemOf, useNarrow } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { KeyHint } from "./keys.tsx";
import { editOf, LetterEditor, letterOf } from "./letter-editor.tsx";
import type { Letter } from "./letter-editor.tsx";
import { Notice } from "./notice.tsx";
import { useOffered } from "./offered.ts";

export type Approvals = {
  waiting: ReadonlyArray<Approval>;
  problem: Problem | undefined;
};

// agent-default (not a user rule): 2026-12-27 — how long a press can be taken back; longer for a yes, which nothing undoes.
const HOLD_MS = { yes: 10_000, no: 5000 };
const EXIT_MS = 200;

// agent-default (not a user rule): 2026-12-27 — a longer text is cut in the card until it is opened.
const SHORT_BODY = 400;
const SHORT_LINES = 8;

/** What was to change, by call, when it could not be sent: its card comes back with the words in it. */
const unsentChanges = new Map<string, string>();

type LeavingApproval = { key: string; said: string; about: string };

/** Calls that wait for a yes; with `agents`, each says who asks. */
export function ApprovalCards({
  approvals: { waiting, problem },
  agents,
}: {
  approvals: Approvals;
  agents?: ReadonlyArray<AgentRow>;
}) {
  const { presses } = useHeld();
  const [tracked, setTracked] = useState<ReadonlyArray<LeavingApproval>>([]);
  const [leaving, setLeaving] = useState<ReadonlyArray<LeavingApproval>>([]);
  const currentHeld: Array<LeavingApproval> = waiting.flatMap((approval) => {
    const key = callOf(approval);
    const held = presses.get(key);
    if (held === undefined) {
      return [];
    }
    const { title } = askView(approval.tool, approval.arguments, approval.draft);
    return [{ key, said: held.said, about: title.replace(/\?$/, "") }];
  });
  const waitingKeys = new Set(waiting.map(callOf));
  const trackedSignature = tracked.map((one) => `${one.key}:${one.said}`).join("|");
  const currentSignature = currentHeld.map((one) => `${one.key}:${one.said}`).join("|");
  if (trackedSignature !== currentSignature) {
    const gone = tracked.filter((one) => !waitingKeys.has(one.key));
    setTracked(currentHeld);
    if (gone.length > 0 && !prefersReducedMotion()) {
      setLeaving((before) => [
        ...before.filter((one) => !gone.some((next) => next.key === one.key)),
        ...gone,
      ]);
    }
  }
  useEffect(() => {
    if (leaving.length === 0) {
      return undefined;
    }
    const timer = setTimeout(() => setLeaving([]), EXIT_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  return (
    <>
      <Notice problem={problem} />
      {waiting.map((approval, index) => (
        <ApprovalCard
          key={callOf(approval)}
          approval={approval}
          isFirst={index === 0}
          asker={agents?.find((agent) => agent.id === approval.agentId)}
        />
      ))}
      {leaving.map(({ key, said, about }) => (
        <div key={`leaving-${key}`} className="card-collapse" data-leaving="" aria-hidden="true">
          <div className="card-collapse-inner">
            <div className="approval held-leaving">
              <span>
                <b>{said}</b> · <span className="quiet">{about}</span>
              </span>
            </div>
          </div>
        </div>
      ))}
    </>
  );
}

/** Lets a card take the whole screen as it stands, with the cursor and what was written in it. */
function useFullScreen(shell: RefObject<HTMLElement | null>) {
  const card = useRef<HTMLElement>(null);
  const [isFull, setFull] = useState(false);
  const fill = () => {
    const { current } = card;
    if (current === null || isFull) {
      return;
    }
    // What is around the card stays where it is.
    shell.current?.style.setProperty("min-block-size", `${current.offsetHeight}px`);
    current.setAttribute("popover", "manual");
    current.showPopover();
    setFull(true);
    requestAnimationFrame(() => {
      const chosen = document.getSelection()?.anchorNode ?? null;
      if (chosen !== null && current.contains(document.activeElement)) {
        (chosen.nodeType === Node.ELEMENT_NODE
          ? current.querySelector(":focus")
          : chosen.parentElement
        )?.scrollIntoView({ block: "nearest" });
      }
    });
  };
  const shrink = () => {
    const { current } = card;
    if (current === null || !isFull) {
      return;
    }
    current.querySelector<HTMLElement>(":focus")?.blur();
    current.hidePopover();
    current.removeAttribute("popover");
    shell.current?.style.removeProperty("min-block-size");
    setFull(false);
  };
  return { card, isFull, fill, shrink };
}

/** What an agent would do, drawn as what it is, with the buttons that let it or don't. */
export function ApprovalCard({
  approval,
  asker,
  isFirst,
  leaves = false,
}: {
  approval: Approval;
  asker: AgentRow | undefined;
  isFirst: boolean;
  /** Whether the card goes once it is pressed, so that a line on the page offers to take the press back. */
  leaves?: boolean;
}) {
  const { title, fields, body, quoted, says, warning, url } = askView(
    approval.tool,
    approval.arguments,
    approval.draft,
  );
  const [isOpen, setOpen] = useState(asker === undefined);
  const isLong = (body ?? "").length > SHORT_BODY || (body ?? "").split("\n").length > SHORT_LINES;
  const key = callOf(approval);
  const { presses, problems, press, sendAtOnce, undo } = useHeld();
  const held = presses.get(key);
  const shell = useRef<HTMLDivElement>(null);
  const isHeld = held !== undefined;
  const [prevHeld, setPrevHeld] = useState(isHeld);
  const [hasSwapped, setSwapped] = useState(false);
  if (prevHeld !== isHeld) {
    setPrevHeld(isHeld);
    setSwapped(true);
  }
  useHeightMorph(shell, isHeld);
  const [change, setChange] = useState(() => unsentChanges.get(key) ?? "");
  const wanted = change.trim();
  const editable = editableMail(approval.arguments, approval.draft);
  /** The email as its owner made it, once they changed something. */
  const [written, setWritten] = useState<Letter>();
  const [discards, setDiscards] = useState(0);
  const [refused, setRefused] = useState<Problem>();
  const narrow = useNarrow();
  const { card, isFull, fill, shrink } = useFullScreen(shell);
  const isCut = isLong && !isFull && (narrow || !isOpen);
  const isTextWritten =
    written !== undefined &&
    editable !== undefined &&
    JSON.stringify(written.text) !== JSON.stringify(letterOf(editable).text);
  const isLinkChanged = isRelinked(
    approval.arguments,
    approval.draft,
    isTextWritten ? (written.text.html ?? written.text.body) : undefined,
  );
  /** It goes out through the owner's own sign-in to Gmail, as from an email app. */
  const isOwnSend = approval.draft?.["isOwnSend"] === true;
  const yes = isOwnSend ? "Send" : written === undefined ? "Approve" : "Approve edits";
  const isFixed = losesFiles(approval.arguments, approval.draft);
  const decide = (allow: boolean) => {
    let edit: MailEdit | undefined;
    if (allow && written !== undefined) {
      try {
        edit = mailChanges(approval.arguments, approval.draft, editOf(written));
      } catch (error) {
        setRefused(problemOf(error));
        return;
      }
    }
    setRefused(undefined);
    shrink();
    press(key, {
      said: !allow
        ? "Refused"
        : isOwnSend
          ? "Sending"
          : edit === undefined
            ? "Approved"
            : "Approved as you edited it",
      ms: allow ? HOLD_MS.yes : HOLD_MS.no,
      ...(leaves && { about: title.replace(/\?$/, "") }),
      send: () => api.decide(approval, allow, { edit }),
    });
  };
  const sendBack = () => {
    unsentChanges.set(key, change);
    void sendAtOnce(key, async () => {
      await api.decide(approval, false, { reason: wanted });
      unsentChanges.delete(key);
    });
  };
  const hasKeys =
    asker === undefined && isFirst && held === undefined && wanted === "" && written === undefined;
  const shownFields =
    editable === undefined
      ? fields
      : fields.filter(
          ({ name }) =>
            !["From", "To", "Cc", "Bcc", "Attached"].includes(name) &&
            (name !== "Subject" || editable.subject === undefined) &&
            (name !== "Plain text alternative" || written === undefined),
        );
  const valueOf = (label: string) => fields.find(({ name }) => name === label)?.value;
  const notice = <Notice problem={refused ?? problems.get(key)} />;
  useOffered(
    hasKeys
      ? [
          { name: "approve", label: `${yes}: ${title}`, run: () => decide(true) },
          { name: "refuse", label: `Don’t: ${title}`, run: () => decide(false) },
        ]
      : [],
  );
  return (
    <div ref={shell} className="card-morph" data-swapped={hasSwapped ? "" : undefined}>
      {held !== undefined ? (
        <HeldPress press={held} about={title.replace(/\?$/, "")} onUndo={() => undo(key)} />
      ) : (
        <section
          ref={card}
          className="approval"
          aria-label={title}
          role={isFull ? "dialog" : undefined}
          data-full={isFull ? "" : undefined}
          onKeyDown={(event) => {
            if (isFull && event.key === "Escape") {
              event.stopPropagation();
              shrink();
            }
          }}
          data-as-asked={written === undefined && wanted === "" ? "" : undefined}
        >
          {asker !== undefined && (
            <p className="quiet">
              <AgentLink agent={asker.id}>{asker.name}</AgentLink>
              {asker.project !== undefined && ` in ${asker.project.name}`} asks
            </p>
          )}
          <header className="approval-head">
            {isFull && (
              <button
                type="button"
                className="icon"
                aria-label="Back to the small card"
                onClick={shrink}
              >
                <KeyboardArrowDownIcon />
              </button>
            )}
            <h3>{title}</h3>
            {isFull
              ? wanted === "" && (
                  <Button ref={ticks} onClick={() => decide(true)}>
                    {yes}
                  </Button>
                )
              : body !== undefined && (
                  <button type="button" className="icon" aria-label="Full screen" onClick={fill}>
                    <OpenInFullIcon />
                  </button>
                )}
          </header>
          <div className="approval-rest">
            {isFull && notice}
            {(shownFields.length > 0 || approval.prompts !== undefined) && (
              <dl>
                {approval.prompts !== undefined && (
                  <div>
                    <dt>Asked by</dt>
                    <dd>
                      <PromptLinks agent={approval.agentId} prompts={approval.prompts} />
                    </dd>
                  </div>
                )}
                {shownFields.map(({ name, value }) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {editable !== undefined && (
              <LetterEditor
                key={discards}
                title={title}
                letter={written ?? letterOf(editable)}
                from={valueOf("From")}
                attached={valueOf("Attached")}
                isCut={isCut}
                onOpen={narrow ? fill : () => setOpen(true)}
                onWrite={() => {
                  if (narrow) {
                    fill();
                  }
                }}
                onChange={(next) => {
                  const isAsBefore = JSON.stringify(next) === JSON.stringify(letterOf(editable));
                  setWritten(isAsBefore ? undefined : next);
                  setRefused(undefined);
                }}
              />
            )}
            {editable !== undefined && quoted !== undefined && !isCut && (
              <div className="letter quoted" data-plain="">
                {quoted}
              </div>
            )}
            {editable !== undefined && says !== undefined && (
              <>
                <p className="quiet">
                  {approval.draft?.["mail"] === "gmail"
                    ? "What Gmail says"
                    : "What the service says"}
                </p>
                <div className="letter" data-plain="">
                  {says}
                </div>
              </>
            )}
            {editable === undefined && body !== undefined && (
              <div className="letter" data-plain="" data-cut={isCut ? "" : undefined}>
                {body}
              </div>
            )}
            {isFixed && (
              <p className="quiet">
                To change it, open the draft: it has files that would be lost here, as there is no
                copy of them. {yes} then shows you the new version first.
              </p>
            )}
            {isLong && narrow && !isFull && (
              <button type="button" className="plain read-all" onClick={fill}>
                {editable === undefined ? "Read all of it" : "Read all of it, or edit"}
              </button>
            )}
            {isLong && !narrow && asker !== undefined && written === undefined && (
              <button
                type="button"
                className="plain"
                aria-expanded={isOpen}
                onClick={() => setOpen(!isOpen)}
              >
                {isOpen ? "Show less" : "Read all of it"}
              </button>
            )}
            {warning !== undefined && <p className="warning">{warning}</p>}
            {isLinkChanged && <p className="quiet">{RELINKED}</p>}
            {url !== undefined && (
              <a href={url} target="_blank" rel="noreferrer">
                Open the draft
              </a>
            )}
            {!isFull && notice}
            {written === undefined && (
              <textarea
                className="to-change"
                rows={1}
                aria-label={`What to change: ${title}`}
                placeholder="Or say what to change"
                value={change}
                onChange={(event) => setChange(event.target.value)}
              />
            )}
            <div className="buttons">
              {written !== undefined ? (
                <>
                  {!isFull && (
                    <Button ref={ticks} onClick={() => decide(true)}>
                      {yes}
                    </Button>
                  )}
                  <Button
                    hierarchy="secondary"
                    onClick={() => {
                      setWritten(undefined);
                      setRefused(undefined);
                      setDiscards(discards + 1);
                    }}
                  >
                    Discard edits
                  </Button>
                </>
              ) : wanted === "" ? (
                <>
                  {!isFull && (
                    <Button ref={ticks} onClick={() => decide(true)}>
                      {yes} {hasKeys && <KeyHint name="approve" />}
                    </Button>
                  )}
                  <Button ref={ticks} hierarchy="secondary" onClick={() => decide(false)}>
                    Don’t {hasKeys && <KeyHint name="refuse" />}
                  </Button>
                </>
              ) : (
                <Button ref={ticks} onClick={sendBack}>
                  Send back with this change
                </Button>
              )}
              <span className="quiet">Until {moment(approval.until, "en")}</span>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
