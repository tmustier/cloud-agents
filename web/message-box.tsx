import { Chip, Composer, Menu } from "@earendil-works/elanor-react";
import type { ComposerActions } from "@earendil-works/elanor-react";
import { AddCommentIcon } from "@earendil-works/elanor-icons-react/add-comment";
import { AttachFileIcon } from "@earendil-works/elanor-icons-react/attach-file";
import { CheckCircleIcon } from "@earendil-works/elanor-icons-react/check-circle";
import { ScheduleSendIcon } from "@earendil-works/elanor-icons-react/schedule-send";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import {
  before,
  holdDraft,
  keepWhileSent,
  newerDraft,
  needsAudioModel,
  returnToDraft,
  storeDraft,
  storedDraft,
  takeReturned,
  toSend,
  uploading,
} from "./draft.ts";
import type { Message, MessageChip, Written } from "./draft.ts";
import { ticks } from "./haptics.ts";
import { problemOf, useAction } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { KeysView } from "./keys.tsx";
import type { LiveAnswers } from "./live-answers.ts";
import { Notice } from "./notice.tsx";
import { keyNames } from "./shortcuts.ts";
import { Suggestions } from "./suggestions.tsx";
import type { Command } from "./suggestions.tsx";
import type { SpokenTask } from "./live-call.ts";
import { useVoice } from "./voice.tsx";
import type { SpeechChat } from "./voice.tsx";
import { upload } from "./uploads.ts";

const touch = window.matchMedia("(pointer: coarse)");

const NO_COMMANDS: ReadonlyArray<Command> = [];

// agent-default (not a user rule): 2026-12-26 — how long Send keeps its place after a press, so that a second press doesn't stop the agent.
const SWAP_MS = 700;
// agent-default (not a user rule): 2026-12-28 — how long Send is held before the queue menu opens, and how far a finger may drift.
const HOLD_MS = 380;
const HOLD_MOVE_PX = 10;
const QUEUE_SHORTCUT = { key: "Enter", alt: true } as const;

export type Sent = Written & { key: string };

/** Keeps what is written until `send` succeeded; a second try carries the same `key`. */
export function MessageBox({
  draft,
  model,
  onTask,
  speech,
  placeholder,
  send,
  queue,
  onStop,
  footer,
  actionsRef,
  focused = false,
  sendsAtOnce = false,
  files: listFiles,
  commands = NO_COMMANDS,
  uploadTo,
  answers,
}: {
  draft: string;
  model: string | undefined;
  onTask: SpokenTask;
  speech?: SpeechChat;
  placeholder: string;
  send: (message: Sent) => Promise<void>;
  /** Sends after the running turn finishes instead of steering it; offered on press-and-hold, right-click and Alt+Enter. */
  queue?: ((message: Sent) => Promise<void>) | undefined;
  /** Resolves to messages the stop dropped, to write in the box again. */
  onStop?: (() => Promise<string>) | undefined;
  footer?: ReactNode;
  actionsRef: RefObject<ComposerActions<MessageChip> | null>;
  focused?: boolean;
  /** Empties the box when a message is sent, and writes it back if `send` fails. */
  sendsAtOnce?: boolean;
  /** The agent's files, for `@`. */
  files?: () => Promise<Array<string>>;
  /** What `/` offers at the start of a message. */
  commands?: ReadonlyArray<Command>;
  /** Another member's agent, whose owner keeps what is attached. */
  uploadTo?: string | undefined;
  /** What is picked in the chat's live pages goes in the box. */
  answers?: LiveAnswers;
}) {
  const [message, setMessage] = useState<Message>(() => storedDraft(draft));
  const { pending, problem, run } = useAction();
  const [failed, setFailed] = useState<Problem>();
  const tried = useRef<{ said: string; key: string }>(undefined);
  const [hasJustSent, setJustSent] = useState(false);
  const isStopShown = onStop !== undefined && message.length === 0 && !hasJustSent;
  const [prevStop, setPrevStop] = useState(isStopShown);
  const [hasSwappedAction, setSwappedAction] = useState(false);
  if (prevStop !== isStopShown) {
    setPrevStop(isStopShown);
    setSwappedAction(true);
  }
  useEffect(() => {
    if (!hasJustSent) {
      return undefined;
    }
    const timer = setTimeout(() => setJustSent(false), SWAP_MS);
    return () => clearTimeout(timer);
  }, [hasJustSent]);
  const ways = useRef(new Map<string, AbortController>());
  useEffect(() => storeDraft(draft, message), [draft, message]);
  const isTouched = useRef(false);
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    const stop = takeReturned(draft, (returned) => {
      isTouched.current = true;
      setMessage((now) => before(returned, now));
    });
    return () => {
      isOpen.current = false;
      stop();
    };
  }, [draft]);
  useEffect(
    () =>
      answers?.attach((change) => {
        isTouched.current = true;
        setMessage(change);
      }),
    [answers],
  );
  useEffect(() => answers?.update(message), [answers, message]);
  useEffect(() => {
    let isCurrent = true;
    newerDraft(draft).then(
      (newer) => {
        if (isCurrent && newer !== undefined && !isTouched.current) {
          setMessage(newer);
        }
      },
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [draft]);
  useEffect(() => {
    if (focused) {
      actionsRef.current?.focus();
    }
    const going = ways.current;
    return () => {
      for (const way of going.values()) {
        way.abort();
      }
    };
  }, [focused, actionsRef]);

  const attach = async (chip: MessageChip, file: File) => {
    const way = new AbortController();
    ways.current.set(chip.id, way);
    try {
      const kept = await upload(file, way.signal, uploadTo);
      setMessage((now) =>
        now.map((part) =>
          typeof part !== "string" && part.kind === "file" && part.id === chip.id
            ? { ...part, label: kept.name, file: kept }
            : part,
        ),
      );
    } catch (error) {
      if (!way.signal.aborted) {
        if (chip.kind === "file" && chip.voice) {
          voice.recover(file);
        }
        setFailed({ ...problemOf(error), text: `${file.name}: ${problemOf(error).text}` });
        setMessage((now) => now.filter((part) => typeof part === "string" || part.id !== chip.id));
      }
    } finally {
      ways.current.delete(chip.id);
    }
  };

  const { text, files } = toSend(message);
  const voice = useVoice({
    model,
    pending: pending || uploading(message),
    task: onTask,
    speech,
    report: setFailed,
    insert: (result) => {
      const chip =
        typeof result === "string"
          ? result
          : { kind: "file" as const, voice: true, id: crypto.randomUUID(), label: result.name };
      if (!actionsRef.current?.insert(chip, { space: true })) {
        throw new Error("Couldn’t insert recording.");
      }
      if (typeof chip !== "string" && typeof result !== "string") {
        void attach(chip, result);
      }
      actionsRef.current?.focus();
    },
  });
  const mismatch = needsAudioModel(message, model);
  const waiting = uploading(message) || voice.recording || mismatch;
  const sendDisabled = pending || text === "" || waiting;
  const canQueue = queue !== undefined && !sendDisabled;
  const field = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [holding, setHolding] = useState(false);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number }>(undefined);
  const suppressClick = useRef(false);
  const isMenuOpen = menuOpen && canQueue;

  const clearHold = () => {
    if (hold.current !== undefined) {
      clearTimeout(hold.current.timer);
      hold.current = undefined;
    }
    setHolding(false);
  };
  useEffect(() => clearHold, [canQueue]);

  const submit = async (deliver: (sent: Sent) => Promise<void> = send) => {
    if (text === "" || waiting) {
      return;
    }
    setMenuOpen(false);
    clearHold();
    const said = JSON.stringify({ text, files });
    const key = tried.current?.said === said ? tried.current.key : crypto.randomUUID();
    tried.current = undefined;
    const written = message;
    if (!sendsAtOnce) {
      const sent = await run(async () => {
        const settle = keepWhileSent(draft, written);
        // The box may be left and opened again before the send has ended: it is empty then.
        storeDraft(draft, []);
        const release = await holdDraft(draft);
        try {
          await deliver({ text, files, key });
          settle();
        } catch (error) {
          settle();
          if (isOpen.current) {
            storeDraft(draft, written);
          } else {
            returnToDraft(draft, written);
          }
          throw error;
        } finally {
          release();
        }
      });
      if (sent) {
        setMessage([]);
      } else {
        tried.current = { said, key };
      }
      return;
    }
    const settle = keepWhileSent(draft, written);
    answers?.sent(written);
    setMessage([]);
    setFailed(undefined);
    setJustSent(true);
    const release = await holdDraft(draft);
    try {
      await deliver({ text, files, key });
      settle();
    } catch (error) {
      tried.current = { said, key };
      settle();
      returnToDraft(draft, written);
      setFailed(problemOf(error));
    } finally {
      release();
    }
  };
  const queueHint = touch.matches
    ? "Hold to queue"
    : `Send now (hold or ${keyNames(QUEUE_SHORTCUT).join("+")} to queue)`;
  return (
    <Composer.Root
      value={message}
      onValueChange={(next, details) => {
        isTouched.current = true;
        setFailed(undefined);
        for (const chip of details.removedChips) {
          ways.current.get(chip.id)?.abort();
        }
        setMessage(next);
      }}
      toText={(value) => toSend(value).text}
      renderChip={(chip) => <MessageChipView chip={chip} />}
      chipDeletion="select"
      submitShortcut={touch.matches ? "mod-enter" : "enter"}
      readOnly={pending}
      actionsRef={actionsRef}
      onSubmit={(_, details) => {
        const event = details.event;
        const isQueue =
          queue !== undefined &&
          event !== undefined &&
          "key" in event &&
          "altKey" in event &&
          event.altKey === true;
        void submit(isQueue ? queue : send);
      }}
      onAttach={(picked, details) => {
        const chips = picked.map((file) => ({
          chip: { kind: "file" as const, id: crypto.randomUUID(), label: file.name },
          file,
        }));
        if (details.insert(chips.map(({ chip }) => chip))) {
          for (const { chip, file } of chips) {
            void attach(chip, file);
          }
        }
      }}
    >
      <Composer.Panel className="box">
        <Composer.Header>
          <Notice problem={problem ?? failed} />
          {mismatch && (
            <Notice
              problem={{
                text: "Switch to GPT-6.3 Astra to send this recording, or remove it to send just the text.",
                signedOut: false,
              }}
            />
          )}
          {voice.header}
        </Composer.Header>
        <Composer.InputGroup ref={field} className="field">
          <Suggestions listFiles={listFiles} commands={commands} actionsRef={actionsRef} />
          <Composer.Attach multiple />
          <Composer.Prompt aria-label={placeholder} placeholder={placeholder} maxRows={12} />
          {voice.buttons}
          {isStopShown ? (
            <Composer.Stop
              key="stop"
              ref={ticks}
              className="stop"
              data-swap={hasSwappedAction ? "" : undefined}
              disabled={pending}
              onClick={() =>
                void run(async () => {
                  const dropped = await onStop();
                  setMessage(dropped === "" ? [] : [dropped]);
                })
              }
            />
          ) : (
            <Composer.Submit
              key="send"
              ref={ticks}
              className="send"
              data-swap={hasSwappedAction ? "" : undefined}
              data-holding={holding ? "" : undefined}
              disabled={sendDisabled}
              title={canQueue ? queueHint : undefined}
              onPointerDown={(event) => {
                suppressClick.current = false;
                if (!canQueue || event.button !== 0) {
                  return;
                }
                clearHold();
                const x = event.clientX;
                const y = event.clientY;
                const timer = setTimeout(() => {
                  hold.current = undefined;
                  setHolding(false);
                  suppressClick.current = true;
                  navigator.vibrate?.(10);
                  setMenuOpen(true);
                }, HOLD_MS);
                hold.current = { timer, x, y };
                setHolding(true);
              }}
              onPointerMove={(event) => {
                const current = hold.current;
                if (current === undefined) {
                  return;
                }
                if (
                  Math.hypot(event.clientX - current.x, event.clientY - current.y) > HOLD_MOVE_PX
                ) {
                  clearHold();
                }
              }}
              onPointerUp={(event) => {
                clearHold();
                if (!suppressClick.current) {
                  return;
                }
                const under = document.elementFromPoint(event.clientX, event.clientY);
                if (under?.closest('[data-send-action="queue"]') !== null && queue !== undefined) {
                  suppressClick.current = false;
                  setMenuOpen(false);
                  void submit(queue);
                }
              }}
              onPointerCancel={clearHold}
              onPointerLeave={clearHold}
              onContextMenu={(event) => {
                if (!canQueue) {
                  return;
                }
                event.preventDefault();
                clearHold();
                setMenuOpen(true);
              }}
              onClick={(event) => {
                if (suppressClick.current) {
                  event.preventDefault();
                  queueMicrotask(() => {
                    suppressClick.current = false;
                  });
                }
              }}
            />
          )}
          <Menu.Root
            open={isMenuOpen}
            modal={false}
            onOpenChange={(open, details) => {
              if (!open && suppressClick.current && details.reason === "outside-press") {
                return;
              }
              setMenuOpen(open);
            }}
          >
            <Menu.Portal>
              <Menu.Positioner anchor={field} side="top" align="end" sideOffset={8}>
                <Menu.Popup className="send-menu">
                  <Menu.Item
                    data-send-action="queue"
                    icon={<ScheduleSendIcon />}
                    onPointerUp={() => {
                      if (suppressClick.current && queue !== undefined) {
                        suppressClick.current = false;
                        setMenuOpen(false);
                        void submit(queue);
                      }
                    }}
                    onClick={() => {
                      if (queue !== undefined) {
                        void submit(queue);
                      }
                    }}
                  >
                    <span className="send-menu-item">
                      <span>Queue after this run</span>
                      <KeysView keys={QUEUE_SHORTCUT} />
                    </span>
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        </Composer.InputGroup>
        <Composer.Footer className="footer">{footer}</Composer.Footer>
      </Composer.Panel>
    </Composer.Root>
  );
}

const CHIP_ICONS = {
  file: <AttachFileIcon />,
  path: <AttachFileIcon />,
  comment: <AddCommentIcon />,
  answer: <CheckCircleIcon />,
};

function MessageChipView({ chip }: { chip: MessageChip }) {
  if (chip.kind === "quote") {
    return (
      <Chip.Root variant="soft" density="compact">
        <Chip.Label render={<q />}>{chip.label}</Chip.Label>
      </Chip.Root>
    );
  }
  return (
    <Chip.Root variant="soft" density="compact">
      <Chip.Icon>{CHIP_ICONS[chip.kind]}</Chip.Icon>
      <Chip.Label>{chip.label}</Chip.Label>
      {chip.kind === "file" && chip.file === undefined && (
        <Chip.Progress value={null} aria-label={`Uploading ${chip.label}`} />
      )}
    </Chip.Root>
  );
}
