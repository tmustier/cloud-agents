import { Chip, Composer, Menu } from "@earendil-works/elanor-react";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import type { ComposerActions } from "@earendil-works/elanor-react";
import { AddCommentIcon } from "@earendil-works/elanor-icons-react/add-comment";
import { AttachFileIcon } from "@earendil-works/elanor-icons-react/attach-file";
import { CheckCircleIcon } from "@earendil-works/elanor-icons-react/check-circle";
import { ReplyIcon } from "@earendil-works/elanor-icons-react/reply";
import { ScheduleSendIcon } from "@earendil-works/elanor-icons-react/schedule-send";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import {
  before,
  copiesOf,
  watchCopies,
  holdDraft,
  keepWhileSent,
  newerDraft,
  recoverDraft,
  offerRetry,
  retryDraft,
  needsAudioModel,
  storeDraft,
  storedDraft,
  takeReturned,
  toSend,
  fileChipsOf,
} from "./draft.ts";
import type { FileChip, Message, MessageChip } from "./draft.ts";
import { FileChipView } from "./file-chip.tsx";
import { useFileDrop } from "./file-drop.ts";
import { ticks } from "./haptics.ts";
import { useAction } from "./hooks.ts";

import { KeysView } from "./keys.tsx";
import type { LiveAnswers } from "./live-answers.ts";
import { Notice } from "./notice.tsx";
import { wasTakenBack } from "./outbox.ts";
import { isReading, whileReading } from "./reading.ts";
import { useRoomy } from "./roomy.ts";
import { keyNames } from "./shortcuts.ts";
import { Suggestions } from "./suggestions.tsx";
import type { Command } from "./suggestions.tsx";
import type { SpokenTask } from "./live-call.ts";
import { useVoice } from "./voice.tsx";
import { useMicrophoneOwner } from "./microphone-owner.ts";
import type { SpeechChat } from "./voice.tsx";
import type { TimelineFile } from "../src/timeline.ts";
import {
  arrivedIds,
  startUpload,
  stopUpload,
  restoreUploads,
  shownFile,
  useUploads,
  withArrived,
} from "./uploads.ts";

const touch = window.matchMedia("(pointer: coarse)");

const NO_COMMANDS: ReadonlyArray<Command> = [];

// agent-default (not a user rule): 2026-12-28 — how long Send is held before the queue menu opens, and how far a finger may drift.
const HOLD_MS = 380;
const HOLD_MOVE_PX = 10;
// agent-default (not a user rule): 2026-12-30 — how long after releasing a held Send press a trailing click is ignored before clearing itself.
const SUPPRESS_CLICK_MS = 400;
const QUEUE_SHORTCUT = { key: "Enter", alt: true } as const;

export type Sent = {
  text: string;
  key: string;
  /** What it brings, to show meanwhile, by the ids of the chips. */
  brings?: ReadonlyArray<TimelineFile>;
  /** The ids of its files, once they are all uploaded. */
  files?: () => Promise<Array<string>>;
  ready?: Promise<void>;
  /** What was in the box. Without it nothing keeps the message for when there is a connection. */
  written?: Message;
};

const chipsOf = (picked: ReadonlyArray<File>) =>
  picked.map((file) => ({
    chip: {
      kind: "file" as const,
      id: crypto.randomUUID(),
      label: file.name,
      type: file.type,
    },
    file,
  }));

const saidIn = (message: Message): string =>
  JSON.stringify([toSend(message).text, fileChipsOf(message).map(({ id }) => id)]);

/** Keeps what is written until `send` succeeded; a second try carries the same `key`. */
export function MessageBox({
  draft,
  received,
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
  isCovered = false,
  sendsAtOnce = false,
  files: listFiles,
  commands = NO_COMMANDS,
  uploadTo,
  answers,
}: {
  draft: string;
  /** The Worker’s receipts, null while a chat waits for an up-to-date timeline. */
  received?: ReadonlySet<string> | null | undefined;
  model: string | undefined;
  onTask: SpokenTask;
  speech?: SpeechChat;
  placeholder: string;
  send: (message: Sent) => Promise<void>;
  /** Sends after the running turn finishes instead of steering it; offered on press-and-hold, right-click and Alt+Enter. */
  queue?: ((message: Sent) => Promise<void>) | undefined;
  onStop?: (() => Promise<void>) | undefined;
  footer?: ReactNode;
  actionsRef: RefObject<ComposerActions<MessageChip> | null>;
  focused?: boolean;
  /** Something lies over it, which may have a box of its own for the same draft: what this one holds isn't kept meanwhile. */
  isCovered?: boolean;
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
  const [written, setMessage] = useState<Message>(() => storedDraft(draft));
  const uploads = useUploads();
  const message = useMemo(() => withArrived(written, uploads), [written, uploads]);
  const { pending, problem, run } = useAction();
  const [failed, setFailed] = useState<Problem>();
  useEffect(() => {
    if (!isCovered) {
      storeDraft(draft, message);
    }
  }, [draft, message, isCovered]);
  const isTouched = useRef(false);
  const copies = useSyncExternalStore(
    (notify) => watchCopies(draft, notify),
    () => copiesOf(draft),
  );
  const switchDraft = async () => {
    const selected = await newerDraft(draft, () => isOpen.current, true);
    if (selected !== undefined && isOpen.current) {
      isTouched.current = false;
      setMessage(selected);
    }
  };
  const latest = useRef(received);
  useEffect(() => {
    latest.current = received;
    if (!received) {
      return undefined;
    }
    let current = true;
    queueMicrotask(() => {
      if (!current || !isReading(true)) {
        return;
      }
      const recovered = recoverDraft(draft, received);
      if (recovered) {
        setMessage(recovered.message);
        setFailed((failure) => (failure?.isConnection ? undefined : failure));
      }
    });
    return () => {
      current = false;
    };
  }, [draft, received]);
  const newestReceipt = useMemo(() => received && Array.from(received).at(-1), [received]);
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
    if (newestReceipt === null) {
      return undefined;
    }
    return whileReading((signal) => {
      let asking = false;
      const untouched = () => !signal.aborted && !isTouched.current;
      const refresh = () => {
        if (asking) {
          return;
        }
        asking = true;
        void newerDraft(draft, untouched, false, signal)
          .catch(() => undefined)
          .then((newer) => {
            asking = false;
            if (newer !== undefined && untouched()) {
              setMessage(newer);
            }
          });
      };
      refresh();
      window.addEventListener("focus", refresh, { signal });
    });
  }, [draft, newestReceipt]);
  const field = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prompt = field.current?.querySelector('[role="textbox"]');
    // One that a press focused has its caret where that was, and `focus` would put it at the end.
    if (focused && prompt !== document.activeElement) {
      actionsRef.current?.focus();
    }
  }, [focused, actionsRef]);

  const attach = ({ chip, file }: ReturnType<typeof chipsOf>[number]) =>
    startUpload(chip, file, { draft, to: uploadTo });
  const withoutChip = (chip: FileChip) => {
    stopUpload(chip);
    isTouched.current = true;
    setMessage((now) => now.filter((part) => typeof part === "string" || part.id !== chip.id));
  };

  const { text } = toSend(message);
  const chips = fileChipsOf(message);
  const unsent = chips.filter(({ file }) => file === undefined);
  const isUploading = unsent.some(({ id }) => uploads.get(id)?.state === "going");
  const broken = unsent.filter(({ id }) => uploads.get(id)?.state !== "going");
  const [whyBroken] = broken.map(({ id, label }): Problem => {
    const upload = uploads.get(id);
    return upload?.state === "failed"
      ? upload.problem
      : { text: `${label} didn’t upload. Remove it, or add it again.`, signedOut: false };
  });
  const own = useMicrophoneOwner(field);
  const voice = useVoice({
    own,
    takesLeft: draft === "new",
    model,
    pending: pending || isUploading,
    task: onTask,
    speech,
    report: setFailed,
    insert: (result) => {
      const chip =
        typeof result === "string"
          ? result
          : {
              kind: "file" as const,
              voice: true,
              id: crypto.randomUUID(),
              label: result.name,
              type: result.type,
            };
      if (!actionsRef.current?.insert(chip, { space: true })) {
        throw new Error("Couldn’t insert recording.");
      }
      if (typeof chip !== "string" && typeof result !== "string") {
        attach({ chip, file: result }).catch((error: unknown) => {
          if (isOpen.current) {
            voice.recover(result);
            setFailed(problemOf(error));
            withoutChip(chip);
          }
        });
      }
      actionsRef.current?.focus();
    },
  });
  const mismatch = needsAudioModel(message, model);
  const waiting =
    broken.length > 0 || unsent.some((chip) => chip.voice === true) || voice.recording || mismatch;
  const sendDisabled = pending || text === "" || waiting;
  const canQueue = queue !== undefined && !sendDisabled;
  const dropIn = useFileDrop(field, (files) => actionsRef.current?.attach(files));
  useRoomy(field, message, onStop !== undefined, Boolean(voice.buttons));
  const [menuOpen, setMenuOpen] = useState(false);
  const [holding, setHolding] = useState(false);
  const hold = useRef<{
    timer: ReturnType<typeof setTimeout> | undefined;
    stop: AbortController;
    opened: boolean;
  }>(undefined);
  const suppressClick = useRef<{
    timer: ReturnType<typeof setTimeout>;
    stop: AbortController;
  }>(undefined);
  const isMenuOpen = menuOpen && canQueue;

  const clearHold = () => {
    const current = hold.current;
    if (current !== undefined) {
      if (current.timer !== undefined) {
        clearTimeout(current.timer);
      }
      current.stop.abort();
      hold.current = undefined;
    }
    setHolding(false);
  };
  const clearSuppress = () => {
    const current = suppressClick.current;
    if (current !== undefined) {
      clearTimeout(current.timer);
      current.stop.abort();
      suppressClick.current = undefined;
    }
  };
  const armSuppress = () => {
    clearSuppress();
    const stop = new AbortController();
    window.addEventListener("pointerdown", clearSuppress, {
      capture: true,
      once: true,
      signal: stop.signal,
    });
    suppressClick.current = {
      timer: setTimeout(clearSuppress, SUPPRESS_CLICK_MS),
      stop,
    };
  };
  useEffect(
    () => () => {
      clearHold();
      clearSuppress();
    },
    [canQueue],
  );

  const submit = async (deliver: (sent: Sent) => Promise<void> = send) => {
    if (text === "" || waiting) {
      return;
    }
    setMenuOpen(false);
    clearHold();
    clearSuppress();
    const written = message;
    const said = saidIn(written);
    const files = () => arrivedIds(written);
    const brings = fileChipsOf(written).map(shownFile);
    const retry = retryDraft(draft);
    const key = retry && saidIn(retry.message) === said ? retry.key : crypto.randomUUID();
    isTouched.current = true;
    if (!sendsAtOnce) {
      await run(async () => {
        const settle = keepWhileSent(draft, written, key);
        storeDraft(draft, []);
        setFailed(undefined);
        const release = await holdDraft(draft);
        try {
          await deliver({ text, files, brings, key });
          settle();
          setMessage([]);
        } catch (error) {
          settle();
          if (latest.current?.has(key)) {
            setMessage([]);
            return;
          }
          offerRetry(draft, withArrived(written), key, isOpen.current);
          setFailed(problemOf(error));
        } finally {
          release();
        }
      });
      return;
    }
    const settle = keepWhileSent(draft, written, key);
    answers?.sent(written);
    setMessage([]);
    setFailed(undefined);
    const held = holdDraft(draft);
    storeDraft(draft, []);
    try {
      await deliver({ text, files, brings, key, written, ready: held.then(() => {}) });
      settle();
    } catch (error) {
      if (latest.current?.has(key)) {
        settle();
        return;
      }
      settle();
      offerRetry(draft, withArrived(written), key, false);
      setFailed(wasTakenBack(error) ? undefined : problemOf(error));
    } finally {
      const release = await held;
      release();
    }
  };
  const latestHold = useRef({ queue, submit });
  useLayoutEffect(() => {
    latestHold.current = { queue, submit };
  });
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
          if (chip.kind === "file") {
            stopUpload(chip);
          }
        }
        restoreUploads(next);
        setMessage(next);
      }}
      toText={(value) => toSend(value).text}
      renderChip={(chip) =>
        chip.kind === "file" ? (
          <FileChipView chip={chip} to={uploadTo} onRemove={() => withoutChip(chip)} />
        ) : (
          <MessageChipView chip={chip} />
        )
      }
      chipDeletion="select"
      submitShortcut={touch.matches ? "mod-enter" : "enter"}
      readOnly={pending}
      actionsRef={actionsRef}
      onSubmit={(_, details) => {
        const event = details.event;
        if (
          event !== undefined &&
          "key" in event &&
          commands.length > 0 &&
          /^\/[\w-]+$/.test(text)
        ) {
          setFailed({
            text: "No command selected. Press Send to send this as text.",
            signedOut: false,
          });
          return;
        }
        const isQueue =
          queue !== undefined &&
          event !== undefined &&
          "key" in event &&
          "altKey" in event &&
          event.altKey === true;
        void submit(isQueue ? queue : send);
      }}
      onAttach={(picked, details) => {
        const chips = chipsOf(picked);
        if (details.insert(chips.map(({ chip }) => chip))) {
          for (const one of chips) {
            attach(one).catch(() => {});
          }
        }
      }}
    >
      <Composer.Panel className="box">
        <Composer.Header>
          <Notice problem={problem ?? failed ?? whyBroken} />
          {copies > (message.length === 0 ? 0 : 1) && (
            <div className="draft-copies quiet">
              <span>
                {copies} {copies === 1 ? "draft" : "drafts"} saved
              </span>
              <button
                type="button"
                className="link"
                disabled={waiting || isUploading || pending}
                onClick={() => void run(switchDraft)}
              >
                {message.length === 0 ? "Open draft" : "Switch drafts"}
              </button>
            </div>
          )}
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
        <Composer.InputGroup ref={field} className="field" data-pictures="">
          <Suggestions listFiles={listFiles} commands={commands} actionsRef={actionsRef} />
          <Composer.Attach multiple />
          <Composer.Prompt aria-label={placeholder} placeholder={placeholder} maxRows={12} />
          {onStop !== undefined && (
            <Composer.Stop
              ref={ticks}
              className="stop"
              disabled={pending}
              onClick={() => void run(onStop)}
            />
          )}
          {voice.buttons}
          <Composer.Submit
            key="send"
            ref={ticks}
            className="send"
            data-queue={canQueue ? "" : undefined}
            data-holding={holding ? "" : undefined}
            disabled={sendDisabled}
            title={canQueue ? queueHint : undefined}
            onPointerDown={(event) => {
              clearSuppress();
              clearHold();
              if (!canQueue || event.button !== 0 || isMenuOpen) {
                return;
              }
              const { pointerId, pointerType, clientX: fromX, clientY: fromY } = event;
              const button = event.currentTarget;
              const fromTop = button.getBoundingClientRect().top;
              const stop = new AbortController();
              const { signal } = stop;
              const entry: NonNullable<typeof hold.current> = {
                timer: undefined,
                stop,
                opened: false,
              };
              const onMove = (moved: PointerEvent) => {
                if (moved.pointerId !== pointerId || entry.opened) {
                  return;
                }
                if (Math.hypot(moved.clientX - fromX, moved.clientY - fromY) > HOLD_MOVE_PX) {
                  clearHold();
                }
              };
              const onUp = (up: PointerEvent) => {
                if (up.pointerId !== pointerId) {
                  return;
                }
                const wasOpened = entry.opened;
                clearHold();
                if (!wasOpened) {
                  return;
                }
                const under = document.elementFromPoint(up.clientX, up.clientY);
                const { queue: currentQueue, submit: currentSubmit } = latestHold.current;
                if (
                  under?.closest('[data-send-action="queue"]') !== null &&
                  currentQueue !== undefined
                ) {
                  setMenuOpen(false);
                  void currentSubmit(currentQueue);
                }
                armSuppress();
              };
              const onCancel = (cancelled: PointerEvent) => {
                if (cancelled.pointerId === pointerId) {
                  clearHold();
                }
              };
              window.addEventListener("pointermove", onMove, { capture: true, signal });
              window.addEventListener("pointerup", onUp, { capture: true, signal });
              window.addEventListener("pointercancel", onCancel, { capture: true, signal });
              window.addEventListener("blur", clearHold, { signal });
              document.addEventListener("visibilitychange", clearHold, { signal });
              if (pointerType === "touch") {
                const onTouchEnd = (ended: TouchEvent) => {
                  if (ended.touches.length === 0 && !entry.opened) {
                    clearHold();
                  }
                };
                window.addEventListener("touchend", onTouchEnd, { capture: true, signal });
                window.addEventListener("touchcancel", onTouchEnd, { capture: true, signal });
              }
              window.visualViewport?.addEventListener(
                "resize",
                () => {
                  if (
                    !entry.opened &&
                    Math.abs(button.getBoundingClientRect().top - fromTop) > HOLD_MOVE_PX
                  ) {
                    clearHold();
                  }
                },
                { signal },
              );
              entry.timer = setTimeout(() => {
                entry.timer = undefined;
                entry.opened = true;
                setHolding(false);
                navigator.vibrate?.(10);
                setMenuOpen(true);
              }, HOLD_MS);
              hold.current = entry;
              setHolding(true);
            }}
            onContextMenu={(event) => {
              if (!canQueue) {
                return;
              }
              event.preventDefault();
              clearHold();
              clearSuppress();
              setMenuOpen(true);
            }}
            onClick={(event) => {
              if (suppressClick.current !== undefined) {
                event.preventDefault();
                queueMicrotask(clearSuppress);
                return;
              }
              if (hold.current !== undefined) {
                clearHold();
                setMenuOpen(false);
              }
            }}
          />
          <Menu.Root
            open={isMenuOpen}
            modal={false}
            onOpenChange={(open, details) => {
              if (
                !open &&
                (hold.current?.opened === true || suppressClick.current !== undefined) &&
                details.reason === "outside-press"
              ) {
                return;
              }
              if (!open) {
                clearSuppress();
              }
              setMenuOpen(open);
            }}
          >
            <Menu.Portal>
              <Menu.Positioner anchor={field} side="top" align="end" sideOffset={8}>
                <Menu.Popup className="send-menu" finalFocus={!touch.matches}>
                  <Menu.Item
                    data-send-action="queue"
                    icon={<ScheduleSendIcon />}
                    onPointerDown={clearSuppress}
                    onClick={() => {
                      if (suppressClick.current !== undefined) {
                        clearSuppress();
                        return;
                      }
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
        {dropIn !== null &&
          createPortal(
            <div className="drop-files" aria-hidden="true">
              Drop to attach
            </div>,
            dropIn,
          )}
        <Composer.Footer className="footer">{footer}</Composer.Footer>
      </Composer.Panel>
    </Composer.Root>
  );
}

const CHIP_ICONS = {
  path: <AttachFileIcon />,
  comment: <AddCommentIcon />,
  answer: <CheckCircleIcon />,
  reply: <ReplyIcon />,
};

function MessageChipView({ chip }: { chip: Exclude<MessageChip, { kind: "file" }> }) {
  if (chip.kind === "quote") {
    return (
      <Chip.Root variant="soft" density="compact">
        <Chip.Label render={<q />}>{chip.label}</Chip.Label>
      </Chip.Root>
    );
  }
  const fullText = chip.kind === "answer" ? chip.text : undefined;
  const isTruncated =
    fullText !== undefined && fullText.replaceAll(/\s+/g, " ").trim().length > chip.label.length;
  return (
    <Chip.Root variant="soft" density="compact" title={fullText}>
      <Chip.Icon>{CHIP_ICONS[chip.kind]}</Chip.Icon>
      <Chip.Label>{isTruncated ? `${chip.label}…` : chip.label}</Chip.Label>
    </Chip.Root>
  );
}
