import type { ComposerActions } from "@earendil-works/elanor-react";
import { problemOf } from "./problem.ts";
import { useEffect, useRef } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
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
import { hold, letGo, sendHeld, wasTakenBack } from "./outbox.ts";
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
  { id }: AgentRow,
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
        const ids = (await files?.()) ?? [];
        await ready;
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

/** The line at the foot of a card that opens its message box, with what was begun there. */
export function ReplyLine({ agent, onOpen }: { agent: AgentRow; onOpen: () => void }) {
  const begun = toSend(storedDraft(agent.id)).text;
  return (
    <button
      type="button"
      className="reply-line"
      aria-label={`Reply to ${agent.name}`}
      data-begun={begun === "" ? undefined : ""}
      onClick={onOpen}
    >
      {begun === "" ? "Reply…" : begun}
    </button>
  );
}

/** The message box of the agent's chat, on its card. */
export function ReplyBox({
  agent,
  answers,
  beginReply,
  dismiss,
  onShut,
}: {
  agent: AgentRow;
  answers: LiveAnswers;
  beginReply: BeginReply;
  /** Takes the card away as the message goes; without `isGone` it is back. */
  dismiss: (isGone?: boolean) => void;
  onShut: () => void;
}) {
  const actions = useRef<ComposerActions<MessageChip>>(null);
  const box = useRef<HTMLDivElement>(null);
  const { report } = useHeld();
  const latest = useRef(onShut);
  useEffect(() => {
    latest.current = onShut;
  }, [onShut]);
  useEffect(() => {
    let shutting: ReturnType<typeof setTimeout> | undefined;
    // A finger that scrolls the card to read it again makes no `pointerup`.
    const pressed = ({ target }: PointerEvent) => {
      const at = elementOf(target);
      const isBeside =
        at?.matches(".focus :not(.reply-box, .reply-box *)") === true &&
        at.closest(CONTROLS) === null;
      if (isBeside && box.current?.querySelector(".voice") === null) {
        clearTimeout(shutting);
        shutting = setTimeout(() => latest.current(), SHUT_MS);
      }
    };
    document.addEventListener("pointerup", pressed);
    return () => {
      clearTimeout(shutting);
      document.removeEventListener("pointerup", pressed);
    };
  }, []);
  const send = async (message: Sent) => {
    dismiss();
    try {
      await deliver(agent, message, beginReply);
    } catch (error) {
      dismiss(false);
      if (!wasTakenBack(error)) {
        const { text, signedOut } = problemOf(error);
        report({
          text: `Your reply to ${agent.name} wasn’t sent: ${text} It’s back on its card.`,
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
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          onShut();
        }
      }}
    >
      <MessageBox
        draft={agent.id}
        model={agent.model}
        placeholder={`Reply to ${agent.name}`}
        focused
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
