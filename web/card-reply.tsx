import type { ComposerActions } from "@earendil-works/elanor-react";
import { asSentence, problemOf } from "./problem.ts";
import { useCallback, useContext, useEffect, useRef } from "react";
import type { RefObject } from "react";
import { MicIcon } from "@earendil-works/elanor-icons-react/mic";
import { ticks } from "./haptics.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { api } from "./api.ts";
import { draftRevision, storedDraft, toSend, uploadedIn } from "./draft.ts";
import type { MessageChip } from "./draft.ts";
import { useHeld } from "./held.tsx";
import { go } from "./hooks.ts";
import { liveCall } from "./live-call.ts";
import type { ReplyHandle } from "./hooks.ts";
import type { LiveAnswers } from "./live-answers.ts";
import { MessageBox } from "./message-box.tsx";
import type { Sent } from "./message-box.tsx";
import { OffersContext } from "./offered.ts";
import { hold, letGo, sendHeld, wasTakenBack } from "./outbox.ts";
import { sendPicked } from "./picked.ts";
import { sendInOrder } from "./sending.ts";
import { elementOf } from "./swipe.ts";
import { withArrived } from "./uploads.ts";

// agent-default (not a user rule): 2026-12-29 — how long the box stays after a press beside it, so that the press lands where it was meant.
const SHUT_MS = 300;
const CONTROLS =
  ".hold-new, a, button, summary, label, input, textarea, select, [role='button'], [contenteditable]";

export type BeginReply = (id: string) => ReplyHandle;

/** Sends to `agent` what was written on its card, as its chat would, which shows it on its way. */
async function deliver(
  { id, asks = [] }: AgentRow,
  { text, files, brings, key, ready, written }: Sent,
  beginReply: BeginReply,
): Promise<void> {
  const reply = beginReply(id);
  const bodyWith = (ids: Array<string>) => ({
    text,
    files: ids,
    steer: true,
    id: key,
    sendsDraft: written !== undefined,
    ...(written !== undefined && { draftRevision: draftRevision(id) }),
  });
  const keep = (message: NonNullable<Sent["written"]>) =>
    hold({
      kind: "message",
      key,
      agent: id,
      written: message,
      body: bodyWith(uploadedIn(message)),
    });
  const signal = written === undefined ? undefined : keep(written);
  try {
    await sendInOrder(
      id,
      { key, text, brings },
      async (waits) => {
        const [uploadedIds] = await Promise.all([files?.(waits), ready, sendPicked(id, asks)]);
        const ids = uploadedIds ?? [];
        const body = bodyWith(ids);
        if (written === undefined) {
          await api.send(id, body);
        } else {
          signal?.throwIfAborted();
          keep(withArrived(written));
          await sendHeld(key, (attempt) => api.send(id, body, attempt), waits);
        }
      },
      signal,
    );
    reply.delivered();
  } catch (error) {
    letGo(key, signal?.reason ?? error);
    reply.failed();
    throw error;
  }
}

export const hasBegunReply = (id: string): boolean => toSend(storedDraft(id)).text !== "";

/** The line at the foot of a card that opens its message box. */
export function ReplyLine({
  agent,
  answersInWords = false,
  onOpen,
  onTalk,
}: {
  agent: AgentRow;
  /** Whether it is also where a question is answered in other words than its options. */
  answersInWords?: boolean;
  onOpen: () => void;
  /** Opens it to dictate. */
  onTalk: () => void;
}) {
  return (
    <div className="reply-ways">
      <button
        type="button"
        className="reply-line"
        aria-label={`Reply to ${agent.name}`}
        onClick={onOpen}
      >
        {answersInWords ? "Reply, or answer in your own words…" : "Reply…"}
      </button>
      {agent.model !== undefined && (
        <button
          ref={ticks}
          type="button"
          className="icon"
          aria-label={`Dictate a reply to ${agent.name}`}
          onClick={onTalk}
        >
          <MicIcon />
        </button>
      )}
    </div>
  );
}

/** The message box of the agent's chat, on its card. */
export function ReplyBox({
  agent,
  answers,
  beginReply,
  dismiss,
  isReplying,
  talkRef,
  onReply,
  onRest,
}: {
  agent: AgentRow;
  answers: LiveAnswers;
  beginReply: BeginReply;
  /** Takes the card away as the message goes; without `isGone` it is back. */
  dismiss: (isGone?: boolean) => void;
  /** Whether it is being written in, rather than only there for what was begun. */
  isReplying: boolean;
  /** Set when it opens to dictate. */
  talkRef: RefObject<boolean>;
  onReply: () => void;
  /** Told once nothing is written in it any more, and whether something else in it is in use, such as its `+`. */
  onRest: (isInUse: boolean) => void;
}) {
  const actions = useRef<ComposerActions<MessageChip>>(null);
  const box = useRef<HTMLDivElement>(null);
  const { report } = useHeld();
  const isShown = useContext(OffersContext);
  const latest = useRef(onRest);
  useEffect(() => {
    latest.current = onRest;
  }, [onRest]);
  const rest = useCallback(() => {
    box.current?.querySelector<HTMLElement>("[role='textbox']")?.blur();
    latest.current(false);
  }, []);
  useEffect(() => {
    const element = box.current;
    if (element === null) {
      return undefined;
    }
    let shutting: ReturnType<typeof setTimeout> | undefined;
    let isHeld = false;
    let usedAt = -Infinity;
    const isSpokenTo = () => element.querySelector(".voice") !== null;
    const soon = (shut: () => void) => {
      clearTimeout(shutting);
      shutting = setTimeout(shut, SHUT_MS);
    };
    const held = ({ target }: PointerEvent) => {
      isHeld = element.contains(elementOf(target));
    };
    // A finger that scrolls the card to read it again makes no `pointerup`.
    const pressed = ({ target }: PointerEvent) => {
      letGoOf();
      const at = elementOf(target);
      const isBeside =
        at?.matches(".focus :not(.reply-box, .reply-box *)") === true &&
        at.closest(CONTROLS) === null;
      if (isBeside && !isSpokenTo()) {
        soon(rest);
      }
    };
    const letGoOf = () => {
      usedAt = isHeld ? performance.now() : usedAt;
      isHeld = false;
    };
    // The tick above an iPhone's keyboard takes the focus away and tells the page of no press.
    const left = ({ target }: FocusEvent) => {
      const text = elementOf(target);
      if (text?.matches("[role='textbox']") !== true) {
        return;
      }
      const isForButton = isHeld || performance.now() - usedAt < SHUT_MS;
      soon(() => {
        // An app that is put away keeps what has its focus.
        if (document.activeElement !== text) {
          latest.current(isForButton || isSpokenTo());
        }
      });
    };
    document.addEventListener("pointerdown", held);
    document.addEventListener("pointerup", pressed);
    document.addEventListener("pointercancel", letGoOf);
    element.addEventListener("focusout", left);
    return () => {
      clearTimeout(shutting);
      document.removeEventListener("pointerdown", held);
      document.removeEventListener("pointerup", pressed);
      document.removeEventListener("pointercancel", letGoOf);
      element.removeEventListener("focusout", left);
    };
  }, [rest]);
  const send = async (message: Sent) => {
    dismiss();
    try {
      await deliver(agent, message, beginReply);
    } catch (error) {
      dismiss(false);
      if (!wasTakenBack(error)) {
        const { text, signedOut } = problemOf(error);
        report({
          text: `Your reply to ${agent.name} wasn’t sent: ${asSentence(text)} It’s back on its card.`,
          signedOut,
        });
      }
      throw error;
    }
  };
  return (
    <div
      ref={box}
      className="reply-box"
      onFocus={({ target }) => {
        if (target.matches("[role='textbox']")) {
          onReply();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          rest();
        }
      }}
    >
      <MessageBox
        draft={agent.id}
        model={agent.model}
        placeholder={`Reply to ${agent.name}`}
        focused={isReplying}
        talkRef={talkRef}
        isCovered={!isShown}
        sendsAtOnce
        actionsRef={actions}
        answers={answers}
        send={send}
        onTask={async (text, hear) => {
          const key = crypto.randomUUID();
          const forget = hear(key);
          const follow = liveCall.handoff();
          follow(agent.id);
          go(`/a/${agent.id}`);
          try {
            await deliver(agent, { text, key }, beginReply);
          } catch (error) {
            forget();
            throw error;
          }
        }}
      />
    </div>
  );
}
