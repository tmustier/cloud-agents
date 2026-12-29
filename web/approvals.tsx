import { Button } from "@earendil-works/elanor-react";
import { useEffect, useRef, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { moment } from "../clients/pi-roam/schedule-label.ts";
import { askView } from "../src/ask-view.ts";
import { editableMail, mailChanges, splitPeople } from "../src/mail-edit.ts";
import type { MailEdit } from "../src/mail-edit.ts";
import { PromptLinks } from "./approval-details.tsx";
import { AgentLink } from "./agent-link.tsx";
import { api } from "./api.ts";
import type { Approval } from "./api.ts";
import { callOf } from "./call-key.ts";
import { ticks } from "./haptics.ts";
import { HeldPress, prefersReducedMotion, useHeightMorph, useHeld } from "./held.tsx";
import { problemOf } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { KeyHint } from "./keys.tsx";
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

type LeavingApproval = { key: string; said: string; about: string };

/** An email as it stands in the fields of its card while its owner writes in them. */
type Letter = Partial<Record<keyof MailEdit, string>>;

const LETTER_FIELDS = [
  ["to", "To"],
  ["cc", "Cc"],
  ["bcc", "Bcc"],
  ["subject", "Subject"],
] as const;

const letterOf = ({ to, cc, bcc, subject, body }: MailEdit): Letter => ({
  to: (to ?? []).join(", "),
  cc: (cc ?? []).join(", "),
  ...(bcc !== undefined && { bcc: bcc.join(", ") }),
  ...(subject !== undefined && { subject }),
  body: body ?? "",
});

const editOf = ({ to, cc, bcc, subject, body }: Letter): MailEdit => ({
  ...(to !== undefined && { to: splitPeople(to) }),
  ...(cc !== undefined && { cc: splitPeople(cc) }),
  ...(bcc !== undefined && { bcc: splitPeople(bcc) }),
  ...(subject !== undefined && { subject }),
  ...(body !== undefined && { body }),
});

// Browsers without `field-sizing` take the height from the number of rows; a phone fits about 36 letters in one.
const rowsOf = (text: string): number =>
  text.split("\n").reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / 36)), 1);

/** The words of an email to write over, where the card showed them. */
function LetterFields({
  letter,
  onChange,
}: {
  letter: Letter;
  onChange: (letter: Letter) => void;
}) {
  return (
    <div className="letter-fields">
      {LETTER_FIELDS.map(([key, label]) =>
        letter[key] === undefined ? null : (
          <label key={key}>
            <span className="quiet">{label}</span>
            <input
              type="text"
              {...(key !== "subject" && {
                inputMode: "email" as const,
                autoCapitalize: "none",
                autoCorrect: "off",
                spellCheck: false,
              })}
              value={letter[key]}
              onChange={(event) => onChange({ ...letter, [key]: event.target.value })}
            />
          </label>
        ),
      )}
      <textarea
        aria-label="Text"
        autoFocus
        rows={rowsOf(letter.body ?? "")}
        value={letter.body}
        onChange={(event) => onChange({ ...letter, body: event.target.value })}
      />
    </div>
  );
}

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
  const { title, fields, body, warning, url } = askView(
    approval.tool,
    approval.arguments,
    approval.draft,
  );
  const [isOpen, setOpen] = useState(asker === undefined);
  const isLong = (body ?? "").length > SHORT_BODY || (body ?? "").split("\n").length > SHORT_LINES;
  const key = callOf(approval);
  const { presses, problems, press, undo } = useHeld();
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
  const [change, setChange] = useState("");
  const wanted = change.trim();
  const editable = editableMail(approval.tool, approval.arguments, approval.draft);
  const [letter, setLetter] = useState<Letter>();
  const [refused, setRefused] = useState<Problem>();
  const decide = (allow: boolean) => {
    let edit: MailEdit | undefined;
    if (allow && letter !== undefined) {
      try {
        edit = mailChanges(approval.tool, approval.arguments, approval.draft, editOf(letter));
      } catch (error) {
        setRefused(problemOf(error));
        return;
      }
    }
    setRefused(undefined);
    press(key, {
      said: allow
        ? edit === undefined
          ? "Approved"
          : "Approved as you edited it"
        : wanted === ""
          ? "Refused"
          : "Sent back",
      ms: allow ? HOLD_MS.yes : HOLD_MS.no,
      ...(leaves && { about: title.replace(/\?$/, "") }),
      send: () => api.decide(approval, allow, { reason: wanted === "" ? undefined : wanted, edit }),
    });
  };
  const hasKeys =
    asker === undefined && isFirst && held === undefined && wanted === "" && letter === undefined;
  const shownFields =
    letter === undefined
      ? fields
      : fields.filter(
          ({ name }) =>
            !LETTER_FIELDS.some(([field, label]) => label === name && letter[field] !== undefined),
        );
  useOffered(
    hasKeys
      ? [
          { name: "approve", label: `Approve: ${title}`, run: () => decide(true) },
          { name: "refuse", label: `Don’t: ${title}`, run: () => decide(false) },
        ]
      : [],
  );
  return (
    <div ref={shell} className="card-morph" data-swapped={hasSwapped ? "" : undefined}>
      {held !== undefined ? (
        <HeldPress press={held} about={title.replace(/\?$/, "")} onUndo={() => undo(key)} />
      ) : (
        <section className="approval" aria-label={title}>
          {asker !== undefined && (
            <p className="quiet">
              <AgentLink agent={asker.id}>{asker.name}</AgentLink>
              {asker.project !== undefined && ` in ${asker.project.name}`} asks
            </p>
          )}
          <h3>{title}</h3>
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
          {letter !== undefined && (
            <LetterFields
              letter={letter}
              onChange={(next) => {
                setLetter(next);
                setRefused(undefined);
              }}
            />
          )}
          {letter === undefined && body !== undefined && (
            <div className="letter" data-cut={isLong && !isOpen ? "" : undefined}>
              {body}
            </div>
          )}
          {isLong && asker !== undefined && letter === undefined && (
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
          {url !== undefined && (
            <a href={url} target="_blank" rel="noreferrer">
              Open the draft
            </a>
          )}
          <Notice problem={refused ?? problems.get(key)} />
          {letter === undefined && (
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
            {letter !== undefined ? (
              <>
                <Button ref={ticks} onClick={() => decide(true)}>
                  Approve edits
                </Button>
                <Button
                  hierarchy="secondary"
                  onClick={() => {
                    setLetter(undefined);
                    setRefused(undefined);
                  }}
                >
                  Discard edits
                </Button>
              </>
            ) : wanted === "" ? (
              <>
                <Button ref={ticks} onClick={() => decide(true)}>
                  Approve {hasKeys && <KeyHint name="approve" />}
                </Button>
                <Button ref={ticks} hierarchy="secondary" onClick={() => decide(false)}>
                  Don’t {hasKeys && <KeyHint name="refuse" />}
                </Button>
                {editable !== undefined && (
                  <Button hierarchy="secondary" onClick={() => setLetter(letterOf(editable))}>
                    Edit
                  </Button>
                )}
              </>
            ) : (
              <Button ref={ticks} onClick={() => decide(false)}>
                Send back with this change
              </Button>
            )}
            <span className="quiet">Until {moment(approval.until, "en")}</span>
          </div>
        </section>
      )}
    </div>
  );
}
