import { KeyboardArrowDownIcon } from "@earendil-works/elanor-icons-react/keyboard-arrow-down";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { OpenInFullIcon } from "@earendil-works/elanor-icons-react/open-in-full";
import { Button } from "@earendil-works/elanor-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { flushSync } from "react-dom";
import { elementOf, SLOP } from "./swipe.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { moment } from "../clients/pi-roam/shared/schedule-label.ts";
import { askView, isRelinked, RELINKED } from "../src/ask-view.ts";
import { editableMail, losesFiles, mailChanges } from "../src/mail-edit.ts";
import type { MailEdit } from "../src/mail-edit.ts";
import { PromptLinks } from "./approval-details.tsx";
import { AgentLink } from "./agent-link.tsx";
import { api } from "./api.ts";
import type { Approval } from "./api.ts";
import { callOf } from "./call-key.ts";
import { ticks } from "./haptics.ts";
import { HABITS } from "./habits/enabled.ts";
import { HeldPress, prefersReducedMotion, useHeightMorph, useHeld } from "./held.tsx";
import { useNarrow } from "./hooks.ts";

import { KeyHint } from "./keys.tsx";
import { editOf, LetterEditor, letterOf, LetterPreview } from "./letter-editor.tsx";
import type { Letter } from "./letter-editor.tsx";
import { Notice } from "./notice.tsx";
import { useOffered } from "./offered.ts";
import { onDeparture } from "./owner.ts";

export type Approvals = {
  waiting: ReadonlyArray<Approval>;
  problem: Problem | undefined;
};

const HOLD_MS = { yes: HABITS.undoYesMs, no: HABITS.undoMs };
const EXIT_MS = 200;

// agent-default (not a user rule): 2026-12-27 — a longer text is cut in the card until it is opened.
const SHORT_BODY = 400;
const SHORT_LINES = 8;

/** What was to change, by call, when it could not be sent: its card comes back with the words in it. */
const unsentChanges = new Map<string, string>();
const unsentLetters = new Map<string, Letter>();

onDeparture(() => {
  unsentChanges.clear();
  unsentLetters.clear();
});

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
    const timer = setTimeout(() => setLeaving((now) => (now === leaving ? [] : now)), EXIT_MS);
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

// agent-default (not a user rule): 2026-12-30 — about as long as an iPhone's own sheets take.
const GROW = { duration: 340, easing: "cubic-bezier(0.32, 0.72, 0, 1)" };
// agent-default (not a user rule): 2027-01-01 — leaves a busy phone as long again to begin.
const GROWN_MS = 2 * GROW.duration;

const isKeyboardUp = () => document.documentElement.style.getPropertyValue("--page-height") !== "";

/** Waits for `motion`, but not past `ms` or the page going out of sight: a browser that draws nothing ends no motion. */
async function whileDrawn(motion: Promise<unknown>, ms: number): Promise<void> {
  const over = new AbortController();
  const undrawn = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    over.signal.addEventListener("abort", () => clearTimeout(timer));
    const look = () => {
      if (document.visibilityState === "hidden") {
        resolve();
      }
    };
    document.addEventListener("visibilitychange", look, { signal: over.signal });
    look();
  });
  await Promise.race([motion, undrawn]);
  over.abort();
}

// agent-default (not a user rule): 2026-12-30 — longer than a keyboard takes to leave.
const KEYBOARD_MS = 500;

/** The page takes its whole height back once a phone's keyboard has gone, and what is in it its place. */
async function keyboardGone(): Promise<void> {
  for (const until = Date.now() + KEYBOARD_MS; isKeyboardUp() && Date.now() < until;) {
    await new Promise((resolve) => {
      requestAnimationFrame(resolve);
    });
  }
}

const gap = (by: number) => `${Math.max(0, by)}px`;

/** Moves a card between its place among the others, `small`, and the whole screen, in which it lies already. */
function grow(card: HTMLElement, small: DOMRect, isOpening: boolean) {
  if (prefersReducedMotion()) {
    return;
  }
  const whole = card.getBoundingClientRect();
  const window = [
    small.top - whole.top,
    whole.right - small.right,
    whole.bottom - small.bottom,
    small.left - whole.left,
  ].map(gap);
  const { borderRadius } = getComputedStyle(card);
  const timing = { ...GROW, direction: isOpening ? "normal" : "reverse", fill: "both" } as const;
  const moves = [
    card.animate(
      [
        { clipPath: `inset(${window.join(" ")} round 18px)` },
        { clipPath: `inset(0px 0px 0px 0px round ${borderRadius})` },
      ],
      timing,
    ),
    ...Array.from(card.children, (part) =>
      part.animate(
        [
          {
            transform: `translateY(${gap(small.top - whole.top)})`,
            ...(part.matches(".approval-rest, .approval-foot") && { opacity: 0 }),
          },
          { transform: "none", opacity: 1 },
        ],
        timing,
      ),
    ),
    card.animate([{ backgroundColor: "var(--small-card)" }, {}], timing),
    card.animate([{ opacity: 0 }, { opacity: 1 }], { ...timing, pseudoElement: "::backdrop" }),
  ];
  const finished = Promise.allSettled(moves.map((move) => move.finished)).then(() => {
    moves.forEach((move) => move.cancel());
  });
  return {
    finished,
    reverse: () => moves.forEach((move) => move.reverse()),
    stop: () => moves.forEach((move) => move.cancel()),
  };
}

// agent-default (not a user rule): 2026-12-30 — within how long a second press belongs to the one before.
const DOUBLE_MS = 300;
// agent-default (not a user rule): 2026-12-30 — how long after a card has gone a tap may have begun before that.
const GONE_MS = 500;

/**
 * Has a tap press what it lands on while a card goes. iOS would give it to a field of the card, or to nothing when the
 * card goes under the finger. The second press of a double one, on a button that is going, presses nothing.
 */
function pressWhileGoing(): () => void {
  const from = performance.now();
  const over = new AbortController();
  const heard = { capture: true, signal: over.signal };
  const isDouble = (at: number) => at - from < DOUBLE_MS;
  /** Whether the press that the browser makes of what was pressed last is one too many. */
  let isSpent = false;
  let began: { at: number; x: number; y: number } | undefined;
  window.addEventListener(
    "touchstart",
    ({ timeStamp, touches }) => {
      const [touch] = touches;
      isSpent = false;
      began =
        touch !== undefined && touches.length === 1
          ? { at: timeStamp, x: touch.clientX, y: touch.clientY }
          : undefined;
    },
    { ...heard, passive: true },
  );
  window.addEventListener(
    "touchend",
    (event) => {
      const [touch] = event.changedTouches;
      if (began === undefined || touch === undefined) {
        return;
      }
      const { at, x, y } = began;
      const pressed = elementOf(event.target)?.closest<HTMLElement>("a, button, summary, label");
      if (Math.hypot(touch.clientX - x, touch.clientY - y) < SLOP && (isDouble(at) || pressed)) {
        // iOS may send its own click all the same, to where the tap before this one was.
        event.preventDefault();
        isSpent = true;
        if (!isDouble(at)) {
          pressed?.click();
        }
      }
    },
    { ...heard, passive: false },
  );
  window.addEventListener(
    "pointerdown",
    ({ timeStamp, pointerType }) => {
      isSpent = pointerType === "mouse" && isDouble(timeStamp);
    },
    heard,
  );
  for (const type of ["mousedown", "click"]) {
    window.addEventListener(
      type,
      (event) => {
        if (isSpent && event.isTrusted) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      heard,
    );
  }
  return () => setTimeout(() => over.abort(), GONE_MS);
}

/** Lets a card take the whole screen as it stands, with the cursor and what was written in it. */
function useFullScreen(shell: RefObject<HTMLElement | null>, beforeSmall: () => void) {
  const card = useRef<HTMLElement>(null);
  const opening = useRef<ReturnType<typeof grow>>(undefined);
  const [isFull, setFull] = useState(false);
  const fill = () => {
    const { current } = card;
    if (current === null || isFull) {
      return;
    }
    const small = current.getBoundingClientRect();
    // What is around the card stays where it is.
    shell.current?.style.setProperty("min-block-size", `${current.offsetHeight}px`);
    current.setAttribute("popover", "manual");
    current.showPopover();
    flushSync(() => setFull(true));
    if (!current.contains(document.activeElement)) {
      current.focus({ preventScroll: true });
    }
    const move = grow(current, small, true);
    opening.current = move;
    void move?.finished.then(() => {
      if (opening.current === move) {
        opening.current = undefined;
      }
    });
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
  const shrink = async (then?: () => void) => {
    const { current } = card;
    if (current === null || current.inert) {
      return;
    }
    if (!isFull) {
      then?.();
      return;
    }
    beforeSmall();
    current.querySelector<HTMLElement>(":focus")?.blur();
    current.inert = true;
    const isGone = pressWhileGoing();
    document.documentElement.removeAttribute("data-covered");
    await whileDrawn(keyboardGone(), KEYBOARD_MS);
    const small = shell.current?.getBoundingClientRect();
    opening.current?.reverse();
    const closing = opening.current ?? (small && grow(current, small, false));
    if (closing !== undefined) {
      await whileDrawn(closing.finished, GROWN_MS);
      closing.stop();
    }
    isGone();
    if (card.current !== current) {
      return;
    }
    current.inert = false;
    current.hidePopover();
    current.removeAttribute("popover");
    shell.current?.style.removeProperty("min-block-size");
    flushSync(() => setFull(false));
    if (small !== undefined && !prefersReducedMotion()) {
      // An edit gives the card other buttons, and with them another height.
      const moved = small.top - current.getBoundingClientRect().top;
      const timing = { duration: 200, easing: GROW.easing, fill: "backwards" } as const;
      current.animate([{ transform: `translateY(${moved}px)` }, { transform: "none" }], timing);
      current.querySelector(".approval-rest")?.animate([{ opacity: 0 }, { opacity: 1 }], timing);
    }
    then?.();
  };
  useLayoutEffect(() => {
    if (!isFull) {
      return undefined;
    }
    document.documentElement.toggleAttribute("data-covered", true);
    return () => document.documentElement.removeAttribute("data-covered");
  }, [isFull]);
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
  const { title, why, fields, body, quoted, says, warning, url } = askView(
    approval.tool,
    approval.arguments,
    approval.draft,
  );
  const [isOpen, setOpen] = useState(asker === undefined);
  const isLong = (body ?? "").length > SHORT_BODY || (body ?? "").split("\n").length > SHORT_LINES;
  const key = callOf(approval);
  const { presses, press, sendAtOnce, undo } = useHeld();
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
  const [written, setWritten] = useState(() => unsentLetters.get(key));
  const latest = useRef(written);
  const write = (letter: Letter | undefined) => {
    if (letter === undefined) {
      unsentLetters.delete(key);
    } else {
      unsentLetters.set(key, letter);
    }
    latest.current = letter;
    setWritten(letter);
    setRefused(undefined);
  };
  const settle = useRef<() => void>(null);
  const [discards, setDiscards] = useState(0);
  const [refused, setRefused] = useState<Problem>();
  const narrow = useNarrow();
  const { card, isFull, fill, shrink } = useFullScreen(shell, () => settle.current?.());
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const originalLetter = useMemo(
    () => (editable === undefined ? undefined : letterOf(editable)),
    [editable],
  );
  const originalLetterJson = useMemo(
    () => (originalLetter === undefined ? undefined : JSON.stringify(originalLetter)),
    [originalLetter],
  );
  const originalTextJson = useMemo(
    () => (originalLetter === undefined ? undefined : JSON.stringify(originalLetter.text)),
    [originalLetter],
  );
  const isPreview = editable !== undefined && narrow && !isFull;
  const isCut = isLong && !isFull && (narrow || !isOpen);
  const isTextWritten =
    written !== undefined &&
    originalTextJson !== undefined &&
    JSON.stringify(written.text) !== originalTextJson;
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
    settle.current?.();
    if (allow && latest.current !== undefined) {
      try {
        edit = mailChanges(approval.arguments, approval.draft, editOf(latest.current));
      } catch (error) {
        setRefused(problemOf(error));
        return;
      }
    }
    setRefused(undefined);
    void shrink(() =>
      press(key, {
        said: !allow
          ? "Declined"
          : isOwnSend
            ? "Sending"
            : edit === undefined
              ? "Approved"
              : "Approved with your edits",
        ms: allow ? HOLD_MS.yes : HOLD_MS.no,
        ...(leaves && { about }),
        send: async () => {
          await api.decide(approval, allow, { edit });
          unsentLetters.delete(key);
        },
      }),
    );
  };
  const sendBack = () => {
    unsentChanges.set(key, change);
    void shrink(() => {
      void sendAtOnce(key, async () => {
        await api.decide(approval, false, { reason: wanted });
        unsentChanges.delete(key);
      });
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
            name !== "Connection" &&
            (name !== "Subject" || editable.subject === undefined) &&
            (name !== "Plain text alternative" || written === undefined),
        );
  const valueOf = (label: string) => fields.find(({ name }) => name === label)?.value;
  const about = (written ?? editable)?.subject || title.replace(/\?$/, "");
  const from = valueOf("From") ?? valueOf("Connection");
  const notice = <Notice problem={refused} />;
  const until = <span className="quiet">Until {moment(approval.until, "en")}</span>;
  const changeBox = (
    <textarea
      className="to-change"
      rows={1}
      aria-label={`What to change: ${title}`}
      placeholder="Or say what to change"
      value={change}
      onChange={(event) => setChange(event.target.value)}
    />
  );
  const otherwise =
    written !== undefined ? (
      <Button
        hierarchy="secondary"
        onClick={() => {
          write(undefined);
          setDiscards(discards + 1);
        }}
      >
        Discard edits
      </Button>
    ) : wanted === "" ? (
      <Button ref={ticks} hierarchy="secondary" onClick={() => decide(false)}>
        Decline {hasKeys && <KeyHint name="refuse" />}
      </Button>
    ) : (
      <Button ref={ticks} aria-label="Send back with this change" onClick={sendBack}>
        {isFull ? "Send back" : "Send back with this change"}
      </Button>
    );
  useOffered(
    hasKeys
      ? [
          { name: "approve", label: `${yes}: ${title}`, run: () => decide(true) },
          { name: "refuse", label: `Decline: ${title}`, run: () => decide(false) },
        ]
      : [],
  );
  return (
    <div ref={shell} className="card-morph" data-swapped={hasSwapped ? "" : undefined}>
      {held !== undefined ? (
        <HeldPress press={held} about={about} onUndo={() => undo(key)} />
      ) : (
        <section
          ref={card}
          className="approval"
          aria-label={title}
          role={isFull ? "dialog" : undefined}
          tabIndex={isFull ? -1 : undefined}
          data-full={isFull ? "" : undefined}
          onKeyDown={(event) => {
            if (isFull && event.key === "Escape") {
              event.stopPropagation();
              void shrink();
            }
          }}
          data-letter={editable === undefined ? undefined : ""}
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
                onClick={() => void shrink()}
              >
                <KeyboardArrowDownIcon />
              </button>
            )}
            <h3>{title}</h3>
            {isFull
              ? (written !== undefined || wanted === "") && (
                  <Button ref={ticks} onClick={() => decide(true)}>
                    {yes}
                  </Button>
                )
              : body !== undefined &&
                !isPreview && (
                  <button type="button" className="icon" aria-label="Full screen" onClick={fill}>
                    <OpenInFullIcon />
                  </button>
                )}
          </header>
          <div className="approval-rest">
            {why !== undefined && !isFull && <p className="approval-why">{why}</p>}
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
            {isPreview && (
              <LetterPreview
                letter={written ?? letterOf(editable)}
                from={from}
                attached={valueOf("Attached")}
                onOpen={fill}
              />
            )}
            {editable !== undefined && originalLetter !== undefined && !isPreview && (
              <LetterEditor
                key={discards}
                title={title}
                letter={written ?? originalLetter}
                from={from}
                attached={valueOf("Attached")}
                isCut={isCut}
                tools={tools}
                onOpen={() => setOpen(true)}
                settle={settle}
                onChange={(next) => {
                  const isAsBefore = JSON.stringify(next) === originalLetterJson;
                  write(isAsBefore ? undefined : next);
                }}
              />
            )}
            {editable !== undefined && quoted !== undefined && !isCut && !isPreview && (
              <div className="letter quoted" data-plain="">
                {quoted}
              </div>
            )}
            {editable !== undefined && says !== undefined && (
              <>
                <p className="quiet">
                  {approval.draft?.["mail"] === "gmail"
                    ? "Note from Gmail"
                    : "Note from your email service"}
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
                To change it, open the draft, as editing here would lose its files. {yes} then shows
                you the new version first.
              </p>
            )}
            {isLong && narrow && !isFull && editable === undefined && (
              <button type="button" className="plain read-all" onClick={fill}>
                Show all
              </button>
            )}
            {isLong && !narrow && asker !== undefined && written === undefined && (
              <button
                type="button"
                className="plain"
                aria-expanded={isOpen}
                onClick={() => setOpen(!isOpen)}
              >
                {isOpen ? "Show less" : "Show all"}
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
            {isFull && written === undefined && editable === undefined && until}
            {!isFull && written === undefined && changeBox}
            {!isFull && (
              <div className="buttons">
                {(written !== undefined || wanted === "") && (
                  <Button ref={ticks} onClick={() => decide(true)}>
                    {yes} {hasKeys && <KeyHint name="approve" />}
                  </Button>
                )}
                {otherwise}
                {until}
              </div>
            )}
          </div>
          {isFull && editable !== undefined && <div ref={setTools} className="letter-bar" />}
          {isFull && (
            <div className="approval-foot">
              {written === undefined && changeBox}
              {otherwise}
              {written !== undefined && until}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
