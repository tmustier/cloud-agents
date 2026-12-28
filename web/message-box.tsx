import { Chip, Composer } from "@earendil-works/elanor-react";
import type { ComposerActions } from "@earendil-works/elanor-react";
import { AddCommentIcon } from "@earendil-works/elanor-icons-react/add-comment";
import { AttachFileIcon } from "@earendil-works/elanor-icons-react/attach-file";
import { CheckCircleIcon } from "@earendil-works/elanor-icons-react/check-circle";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import {
  before,
  dropDraft,
  holdDraft,
  keepWhileSent,
  newerDraft,
  needsAudioModel,
  storeDraft,
  storedDraft,
  toSend,
  uploading,
} from "./draft.ts";
import type { Message, MessageChip, Written } from "./draft.ts";
import { problemOf, useAction } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import type { LiveAnswers } from "./live-answers.ts";
import { Notice } from "./notice.tsx";
import { Suggestions } from "./suggestions.tsx";
import type { Command } from "./suggestions.tsx";
import type { VoiceTask } from "./voice-replies.ts";
import { useVoice } from "./voice.tsx";
import { upload } from "./uploads.ts";

const touch = window.matchMedia("(pointer: coarse)");

const NO_COMMANDS: ReadonlyArray<Command> = [];

// agent-default (not a user rule): 2026-12-26 — how long Send keeps its place after a press, so that a second press doesn't stop the agent.
const SWAP_MS = 700;

export type Sent = Written & { key: string };

/** Keeps what is written until `send` succeeded; a second try carries the same `key`. */
export function MessageBox({
  draft,
  model,
  onTask,
  placeholder,
  send,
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
  onTask?: VoiceTask;
  placeholder: string;
  send: (message: Sent) => Promise<void>;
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
  const submit = async () => {
    if (text === "" || waiting) {
      return;
    }
    const said = JSON.stringify({ text, files });
    const key = tried.current?.said === said ? tried.current.key : crypto.randomUUID();
    tried.current = undefined;
    if (!sendsAtOnce) {
      const sent = await run(async () => {
        const release = await holdDraft(draft);
        try {
          await send({ text, files, key });
          dropDraft(draft);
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
    const written = message;
    const settle = keepWhileSent(draft, written);
    answers?.sent(written);
    setMessage([]);
    setFailed(undefined);
    setJustSent(true);
    const release = await holdDraft(draft);
    try {
      await send({ text, files, key });
      settle();
    } catch (error) {
      tried.current = { said, key };
      settle();
      // The box may be gone by now: the draft it would have kept gets the message back all the same.
      storeDraft(draft, before(written, storedDraft(draft)));
      setFailed(problemOf(error));
      setMessage((now) => before(written, now));
    } finally {
      release();
    }
  };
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
      onSubmit={() => void submit()}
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
        <Composer.InputGroup className="field">
          <Suggestions listFiles={listFiles} commands={commands} actionsRef={actionsRef} />
          <Composer.Attach multiple />
          <Composer.Prompt aria-label={placeholder} placeholder={placeholder} maxRows={12} />
          {voice.buttons}
          {isStopShown ? (
            <Composer.Stop
              key="stop"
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
              className="send"
              data-swap={hasSwappedAction ? "" : undefined}
              disabled={pending || text === "" || waiting}
            />
          )}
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
