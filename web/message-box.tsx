import { Chip, Composer, Menu } from "@earendil-works/elanor-react";
import type { ComposerActions } from "@earendil-works/elanor-react";
import { AddCommentIcon } from "@earendil-works/elanor-icons-react/add-comment";
import { AttachFileIcon } from "@earendil-works/elanor-icons-react/attach-file";
import { CheckCircleIcon } from "@earendil-works/elanor-icons-react/check-circle";
import { ScheduleSendIcon } from "@earendil-works/elanor-icons-react/schedule-send";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
  needsAudioModel,
  returnToDraft,
  storeDraft,
  storedDraft,
  takeReturned,
  toSend,
  fileChipsOf,
} from "./draft.ts";
import type { Message, MessageChip } from "./draft.ts";
import { FileChipView } from "./file-chip.tsx";
import { useFileDrop } from "./file-drop.ts";
import { handedOver, handOver } from "./handed.ts";
import { ticks } from "./haptics.ts";
import { problemOf, useAction } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { KeysView } from "./keys.tsx";
import type { LiveAnswers } from "./live-answers.ts";
import { Notice } from "./notice.tsx";
import { wasTakenBack } from "./outbox.ts";
import { useRoomy } from "./roomy.ts";
import { keyNames } from "./shortcuts.ts";
import { Suggestions } from "./suggestions.tsx";
import type { Command } from "./suggestions.tsx";
import type { SpokenTask } from "./live-call.ts";
import { useVoice } from "./voice.tsx";
import type { SpeechChat } from "./voice.tsx";
import type { TimelineFile } from "../src/timeline.ts";
import { arrivedIds, startUpload, stopUpload, sizeOf, useUploads, withArrived } from "./uploads.ts";

const touch = window.matchMedia("(pointer: coarse)");

const NO_COMMANDS: ReadonlyArray<Command> = [];

// agent-default (not a user rule): 2026-12-28 — how long Send is held before the queue menu opens, and how far a finger may drift.
const HOLD_MS = 380;
const HOLD_MOVE_PX = 10;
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

const shownOf = (message: Message): Array<TimelineFile> =>
  fileChipsOf(message).map(({ id, label, type, file }) => ({
    id: file?.id ?? id,
    name: label,
    contentType: file?.contentType ?? type ?? "",
    size: file?.size ?? sizeOf(id),
  }));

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
  sendsAtOnce = false,
  files: listFiles,
  commands = NO_COMMANDS,
  uploadTo,
  answers,
}: {
  draft: string;
  received?: ReadonlySet<string> | undefined;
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
  const [handed] = useState(() => chipsOf(draft === "new" ? handedOver() : []));
  const [written, setMessage] = useState<Message>(() => [
    ...storedDraft(draft),
    ...handed.map(({ chip }) => chip),
  ]);
  const uploads = useUploads();
  const message = useMemo(() => withArrived(written, uploads), [written, uploads]);
  const { pending, problem, run } = useAction();
  const [failed, setFailed] = useState<Problem>();
  const tried = useRef<{ said: string; key: string }>(undefined);
  useEffect(() => storeDraft(draft, message), [draft, message]);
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
      if (!current) {
        return;
      }
      const recovered = recoverDraft(draft, received);
      if (recovered) {
        setMessage(recovered.message);
        if (recovered.retry) {
          tried.current = { key: recovered.retry, said: saidIn(recovered.message) };
        }
      }
    });
    return () => {
      current = false;
    };
  }, [draft, received]);
  const newestReceipt = received === undefined ? undefined : Array.from(received).at(-1);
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
    const refresh = () =>
      void newerDraft(draft, () => isCurrent && !isTouched.current).then(
        (newer) => {
          if (isCurrent && newer !== undefined && !isTouched.current) {
            setMessage(newer);
          }
        },
        () => {},
      );
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      isCurrent = false;
      window.removeEventListener("focus", refresh);
    };
  }, [draft, newestReceipt]);
  useEffect(() => {
    if (focused) {
      actionsRef.current?.focus();
    }
  }, [focused, actionsRef]);

  const attach = ({ chip, file }: ReturnType<typeof chipsOf>[number]) =>
    startUpload(chip.id, file, { draft, to: uploadTo });
  const withoutChip = (id: string) => {
    isTouched.current = true;
    setMessage((now) => now.filter((part) => typeof part === "string" || part.id !== id));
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
  const voice = useVoice({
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
            withoutChip(chip.id);
          }
        });
      }
      actionsRef.current?.focus();
    },
  });
  const attachAll = (chips: ReturnType<typeof chipsOf>) => {
    for (const one of chips) {
      attach(one).catch(() => {});
    }
  };
  const takeFiles = useEffectEvent(() => {
    if (handed.length > 0 && handedOver().length > 0) {
      handOver([]);
      isTouched.current = true;
      queueMicrotask(() => attachAll(handed));
    }
  });
  useEffect(() => takeFiles(), []);
  const mismatch = needsAudioModel(message, model);
  const waiting =
    broken.length > 0 || unsent.some((chip) => chip.voice === true) || voice.recording || mismatch;
  const sendDisabled = pending || text === "" || waiting;
  const canQueue = queue !== undefined && !sendDisabled;
  const field = useRef<HTMLDivElement>(null);
  const dropIn = useFileDrop(field, (files) => actionsRef.current?.attach(files));
  useRoomy(field);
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
    const written = message;
    const said = saidIn(written);
    const files = () => arrivedIds(written);
    const brings = shownOf(written);
    const key = tried.current?.said === said ? tried.current.key : crypto.randomUUID();
    tried.current = undefined;
    isTouched.current = true;
    if (!sendsAtOnce) {
      const sent = await run(async () => {
        const settle = keepWhileSent(draft, written, key);
        storeDraft(draft, []);
        const release = await holdDraft(draft);
        try {
          await deliver({ text, files, brings, key });
          settle();
        } catch (error) {
          settle();
          if (isOpen.current) {
            storeDraft(draft, withArrived(written));
          } else {
            returnToDraft(draft, withArrived(written));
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
      tried.current = { said, key };
      settle();
      returnToDraft(draft, withArrived(written));
      setFailed(wasTakenBack(error) ? undefined : problemOf(error));
    } finally {
      const release = await held;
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
          stopUpload(chip.id);
        }
        setMessage(next);
      }}
      toText={(value) => toSend(value).text}
      renderChip={(chip) =>
        chip.kind === "file" ? (
          <FileChipView
            chip={chip}
            to={uploadTo}
            onRemove={() => {
              stopUpload(chip.id);
              withoutChip(chip.id);
            }}
          />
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
          attachAll(chips);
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
              if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > HOLD_MOVE_PX) {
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
};

function MessageChipView({ chip }: { chip: Exclude<MessageChip, { kind: "file" }> }) {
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
    </Chip.Root>
  );
}
