import { Chip, Composer, Menu } from "@earendil-works/elanor-react";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import type { ComposerActions } from "@earendil-works/elanor-react";
import { AddCommentIcon } from "@earendil-works/elanor-icons-react/add-comment";
import { AttachFileIcon } from "@earendil-works/elanor-icons-react/attach-file";
import { CheckCircleIcon } from "@earendil-works/elanor-icons-react/check-circle";
import { ReplyIcon } from "@earendil-works/elanor-icons-react/reply";
import { ScheduleSendIcon } from "@earendil-works/elanor-icons-react/schedule-send";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import {
  before,
  copiesOf,
  draftRevision,
  flushDraft,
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
import { useAction, useKnownRemoteDraft } from "./hooks.ts";
import { knownRemoteDraft } from "./kept.ts";

import { KeysView } from "./keys.tsx";
import type { LiveAnswers } from "./live-answers.ts";
import { Notice } from "./notice.tsx";
import type { HearWaits } from "./connection.ts";
import { outboxRead, wasTakenBack } from "./outbox.ts";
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
  resumeUploads,
  shownFile,
  unknownFiles,
  useUploads,
  withArrived,
} from "./uploads.ts";
import { followPress } from "./press.ts";
import type { Press } from "./press.ts";

const touch = window.matchMedia("(pointer: coarse)");

const NO_COMMANDS: ReadonlyArray<Command> = [];

// agent-default (not a user rule): 2026-12-28 — how long Send is held before the queue menu opens, and how far a finger may drift.
const HOLD_MS = 380;
const HOLD_MOVE_PX = 10;
// agent-default (not a user rule): 2026-12-30 — how long after releasing a held Send press a trailing click is ignored before clearing itself.
const SUPPRESS_CLICK_MS = 400;
// agent-default (not a user rule): 2026-12-31 — how long after a message went another tap where Send was is still meant for Send.
const AGAIN_MS = 500;
// agent-default (not a user rule): 2027-01-01 — coalesce back-to-back visibilitychange and window focus draft checks.
const FOCUS_COALESCE_MS = 300;
const QUEUE_SHORTCUT = { key: "Enter", alt: true } as const;

export type SendMenuPhase =
  | { readonly state: "idle" }
  | { readonly state: "holding"; readonly press: Press }
  | { readonly state: "menuOpen"; readonly press?: Press }
  | {
      readonly state: "clickSpent";
      readonly menuOpen: boolean;
      readonly timer: ReturnType<typeof setTimeout>;
      readonly stop: AbortController;
    };

export type Sent = {
  text: string;
  key: string;
  /** What it brings, to show meanwhile, by the ids of the chips. */
  brings?: ReadonlyArray<TimelineFile>;
  /** The ids of its files, once they are all uploaded. */
  files?: (waits?: HearWaits) => Promise<Array<string>>;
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

const toText = (value: Message) => toSend(value).text;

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
  talkRef,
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
  /** Set when it opens to dictate. */
  talkRef?: RefObject<boolean>;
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
      storeDraft(draft, message, true);
    }
  }, [draft, message, isCovered]);
  const [lookedFor, setLookedFor] = useState<ReadonlySet<string>>(() => new Set());
  const isLooking = unknownFiles(message).some((id) => !lookedFor.has(id));
  useEffect(() => {
    if (isLooking) {
      const ids = unknownFiles(message);
      void resumeUploads(message, draft).then(() =>
        setLookedFor((before) => new Set([...before, ...ids])),
      );
    }
  }, [isLooking, message, draft]);
  useEffect(() => {
    if (isCovered) {
      flushDraft(draft);
    }
  }, [draft, isCovered]);
  const isTouched = useRef(false);
  const subscribeCopies = useCallback((notify: () => void) => watchCopies(draft, notify), [draft]);
  const getCopies = useCallback(() => copiesOf(draft), [draft]);
  const copies = useSyncExternalStore(subscribeCopies, getCopies);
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
    void outboxRead().then(() => {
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
  const isReady = received !== null;
  const remoteDraft = useKnownRemoteDraft(draft);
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
  const refreshDraftRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!isReady) {
      return undefined;
    }
    return whileReading((signal) => {
      let asking = false;
      let refreshedAt = 0;
      const untouched = () => !signal.aborted && !isTouched.current;
      const refresh = () => {
        const now = Date.now();
        if (asking || now - refreshedAt < FOCUS_COALESCE_MS) {
          return;
        }
        asking = true;
        refreshedAt = now;
        void newerDraft(draft, untouched, false, signal)
          .catch(() => undefined)
          .then((newer) => {
            asking = false;
            if (newer !== undefined && untouched()) {
              setMessage(newer);
            }
          });
      };
      refreshDraftRef.current = refresh;
      if (knownRemoteDraft(draft) !== null) {
        refresh();
      }
      window.addEventListener("focus", refresh, { signal });
      return () => {
        if (refreshDraftRef.current === refresh) {
          refreshDraftRef.current = undefined;
        }
      };
    });
  }, [draft, isReady]);
  const previousRemoteDraft = useRef({ draft, value: remoteDraft });
  useEffect(() => {
    const previous = previousRemoteDraft.current;
    previousRemoteDraft.current = { draft, value: remoteDraft };
    if (
      previous.draft === draft &&
      typeof remoteDraft === "string" &&
      remoteDraft !== previous.value &&
      remoteDraft !== draftRevision(draft)
    ) {
      refreshDraftRef.current?.();
    }
  }, [draft, remoteDraft]);
  const field = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prompt = field.current?.querySelector('[role="textbox"]');
    // One that a press focused has its caret where that was, and `focus` would put it at the end.
    if (!focused || prompt === document.activeElement) {
      return undefined;
    }
    const over = document.querySelector('dialog:modal, [role="dialog"]');
    if (over === null || over.contains(field.current)) {
      actionsRef.current?.focus();
      return undefined;
    }
    // Turning an iPad makes the box anew behind Search, which is still written in.
    let soon = 0;
    const closing = new MutationObserver(() => {
      if (!over.isConnected) {
        closing.disconnect();
        soon = requestAnimationFrame(() => actionsRef.current?.focus());
      }
    });
    closing.observe(document.body, { childList: true, subtree: true });
    return () => {
      closing.disconnect();
      cancelAnimationFrame(soon);
    };
  }, [focused, actionsRef]);

  const attach = ({ chip, file }: ReturnType<typeof chipsOf>[number]) =>
    startUpload(chip, file, { draft, to: uploadTo });
  const withoutChip = useCallback((chip: FileChip) => {
    stopUpload(chip);
    isTouched.current = true;
    setMessage((now) => now.filter((part) => typeof part === "string" || part.id !== chip.id));
  }, []);
  const renderChip = useCallback(
    (chip: MessageChip) =>
      chip.kind === "file" ? (
        <FileChipView chip={chip} to={uploadTo} onRemove={() => withoutChip(chip)} />
      ) : (
        <MessageChipView chip={chip} />
      ),
    [uploadTo, withoutChip],
  );

  const { text } = toSend(message);
  const chips = fileChipsOf(message);
  const unsent = chips.filter(({ file }) => file === undefined);
  const isUploading = unsent.some(({ id }) => uploads.get(id)?.state === "going");
  const broken = isLooking ? [] : unsent.filter(({ id }) => uploads.get(id)?.state !== "going");
  const [whyBroken] = broken.map(({ id, label }): Problem => {
    const upload = uploads.get(id);
    return upload?.state === "failed"
      ? upload.problem
      : { text: `${label} didn’t upload. Remove it, or add it again.`, signedOut: false };
  });
  const own = useMicrophoneOwner(field);
  const sentAt = useRef(-Infinity);
  const voice = useVoice({
    own,
    takesLeft: draft === "new",
    model,
    pending: pending || isUploading,
    hasJustSent: () => performance.now() - sentAt.current < AGAIN_MS,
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
  const talk = useRef(voice.start);
  useEffect(() => {
    if (talkRef?.current === true) {
      talkRef.current = false;
      talk.current();
    }
  }, [talkRef]);
  const mismatch = needsAudioModel(message, model);
  const waiting =
    isLooking ||
    broken.length > 0 ||
    unsent.some((chip) => chip.voice === true) ||
    voice.recording ||
    mismatch;
  const sendDisabled = pending || text === "" || waiting;
  const canQueue = queue !== undefined && !sendDisabled;
  const dropIn = useFileDrop(field, (files) => actionsRef.current?.attach(files));
  useRoomy(field, message, onStop !== undefined, Boolean(voice.buttons));
  const [sendPhase, setSendPhase] = useState<SendMenuPhase>({ state: "idle" });
  const sendPhaseRef = useRef<SendMenuPhase>(sendPhase);
  const holding = sendPhase.state === "holding";
  const isMenuOpen =
    canQueue &&
    (sendPhase.state === "menuOpen" || (sendPhase.state === "clickSpent" && sendPhase.menuOpen));

  const transitionSendPhase = (next: SendMenuPhase) => {
    const previous = sendPhaseRef.current;
    if (previous.state === "clickSpent") {
      clearTimeout(previous.timer);
      previous.stop.abort();
    }
    if (
      (previous.state === "holding" || previous.state === "menuOpen") &&
      previous.press !== undefined &&
      (next.state === "idle" ||
        next.state === "clickSpent" ||
        (next.state === "holding" && next.press !== previous.press) ||
        (next.state === "menuOpen" && next.press !== previous.press))
    ) {
      previous.press.end();
    }
    sendPhaseRef.current = next;
    setSendPhase(next);
  };

  const clearClickSpent = () => {
    const current = sendPhaseRef.current;
    if (current.state === "clickSpent") {
      transitionSendPhase(current.menuOpen ? { state: "menuOpen" } : { state: "idle" });
    }
  };

  const armClickSpent = (menuOpen: boolean) => {
    const stop = new AbortController();
    window.addEventListener("pointerdown", clearClickSpent, {
      capture: true,
      once: true,
      signal: stop.signal,
    });
    const timer = setTimeout(clearClickSpent, SUPPRESS_CLICK_MS);
    transitionSendPhase({ state: "clickSpent", menuOpen, timer, stop });
  };

  useEffect(
    () => () => {
      transitionSendPhase({ state: "idle" });
    },
    [canQueue],
  );

  const submit = async (deliver: (sent: Sent) => Promise<void> = send) => {
    if (text === "" || waiting) {
      return;
    }
    transitionSendPhase({ state: "idle" });
    sentAt.current = performance.now();
    const written = message;
    const said = saidIn(written);
    const files = (waits?: HearWaits) => arrivedIds(written, waits);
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
      toText={toText}
      renderChip={renderChip}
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
            isHint: true,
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
                isHint: true,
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
              clearClickSpent();
              if (sendPhaseRef.current.state === "holding") {
                transitionSendPhase({ state: "idle" });
              }
              if (!canQueue || event.button !== 0 || sendPhaseRef.current.state === "menuOpen") {
                return;
              }
              const { clientX: fromX, clientY: fromY } = event;
              const button = event.currentTarget;
              const fromTop = button.getBoundingClientRect().top;
              const stopHold = () => {
                if (!pressed.isHeld()) {
                  pressed.noHold();
                  if (
                    sendPhaseRef.current.state === "holding" &&
                    sendPhaseRef.current.press === pressed
                  ) {
                    transitionSendPhase({ state: "idle" });
                  }
                }
              };
              const resized = () => {
                if (Math.abs(button.getBoundingClientRect().top - fromTop) > HOLD_MOVE_PX) {
                  stopHold();
                }
              };
              const pressed = followPress(event.nativeEvent, {
                holdMs: HOLD_MS,
                held: () => {
                  navigator.vibrate?.(10);
                  transitionSendPhase({ state: "menuOpen", press: pressed });
                },
                moved: ({ x, y }) => {
                  if (Math.hypot(x - fromX, y - fromY) > HOLD_MOVE_PX) {
                    stopHold();
                  }
                },
                lifted: ({ x, y, isHeld }) => {
                  if (!isHeld) {
                    // The click that follows sends.
                    transitionSendPhase({ state: "idle" });
                    return;
                  }
                  const under = document.elementFromPoint(x, y);
                  const { queue: currentQueue, submit: currentSubmit } = latestHold.current;
                  if (
                    under?.closest('[data-send-action="queue"]') !== null &&
                    currentQueue !== undefined
                  ) {
                    void currentSubmit(currentQueue);
                    armClickSpent(false);
                  } else {
                    armClickSpent(true);
                  }
                },
                dropped: () => {
                  if (
                    sendPhaseRef.current.state === "holding" &&
                    sendPhaseRef.current.press === pressed
                  ) {
                    transitionSendPhase({ state: "idle" });
                  }
                },
              });
              window.visualViewport?.addEventListener("resize", resized, {
                signal: pressed.signal,
              });
              transitionSendPhase({ state: "holding", press: pressed });
            }}
            onContextMenu={(event) => {
              if (!canQueue) {
                return;
              }
              event.preventDefault();
              transitionSendPhase({ state: "menuOpen" });
            }}
            onClick={(event) => {
              const current = sendPhaseRef.current;
              if (current.state === "clickSpent") {
                event.preventDefault();
                queueMicrotask(clearClickSpent);
                return;
              }
              if (
                (current.state === "holding" || current.state === "menuOpen") &&
                current.press?.takeClick() === true
              ) {
                transitionSendPhase({ state: "idle" });
              }
            }}
          />
          {canQueue && (
            <Menu.Root
              open={isMenuOpen}
              modal={false}
              onOpenChange={(open, details) => {
                const current = sendPhaseRef.current;
                if (
                  !open &&
                  ((current.state === "menuOpen" && current.press?.isHeld() === true) ||
                    current.state === "clickSpent") &&
                  details.reason === "outside-press"
                ) {
                  return;
                }
                transitionSendPhase(open ? { state: "menuOpen" } : { state: "idle" });
              }}
            >
              <Menu.Portal>
                <Menu.Positioner anchor={field} side="top" align="end" sideOffset={8}>
                  <Menu.Popup className="send-menu" finalFocus={!touch.matches}>
                    <Menu.Item
                      data-send-action="queue"
                      icon={<ScheduleSendIcon />}
                      onPointerDown={clearClickSpent}
                      onClick={() => {
                        if (sendPhaseRef.current.state === "clickSpent") {
                          clearClickSpent();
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
          )}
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
