import { Chip, Composer } from "@earendil-works/elanor-react";
import type { ComposerActions } from "@earendil-works/elanor-react";
import { AddCommentIcon } from "@earendil-works/elanor-icons-react/add-comment";
import { AttachFileIcon } from "@earendil-works/elanor-icons-react/attach-file";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { storeDraft, storedDraft, toSend, uploading } from "./draft.ts";
import type { Message, MessageChip, Written } from "./draft.ts";
import { problemOf, useAction } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Suggestions } from "./suggestions.tsx";
import type { Command } from "./suggestions.tsx";
import { upload } from "./uploads.ts";

const touch = window.matchMedia("(pointer: coarse)");

const NO_COMMANDS: ReadonlyArray<Command> = [];

export type Sent = Written & { key: string };

/** Keeps what is written until `send` succeeded; a second try carries the same `key`. */
export function MessageBox({
  draft,
  placeholder,
  send,
  onStop,
  footer,
  actionsRef,
  focused = false,
  files: listFiles,
  commands = NO_COMMANDS,
}: {
  draft: string;
  placeholder: string;
  send: (message: Sent) => Promise<void>;
  /** Resolves to messages the stop dropped, to write in the box again. */
  onStop?: (() => Promise<string>) | undefined;
  footer: ReactNode;
  actionsRef: RefObject<ComposerActions<MessageChip> | null>;
  focused?: boolean;
  /** The agent's files, for `@`. */
  files?: () => Promise<Array<string>>;
  /** What `/` offers at the start of a message. */
  commands?: ReadonlyArray<Command>;
}) {
  const [message, setMessage] = useState<Message>(() => storedDraft(draft));
  const { pending, problem, run } = useAction();
  const [failed, setFailed] = useState<Problem>();
  const tried = useRef<{ said: string; key: string }>(undefined);
  const ways = useRef(new Map<string, AbortController>());
  useEffect(() => storeDraft(draft, message), [draft, message]);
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
      const kept = await upload(file, way.signal);
      setMessage((now) =>
        now.map((part) =>
          typeof part !== "string" && part.kind === "file" && part.id === chip.id
            ? { ...part, label: kept.name, file: kept }
            : part,
        ),
      );
    } catch (error) {
      if (!way.signal.aborted) {
        setFailed({ ...problemOf(error), text: `${file.name}: ${problemOf(error).text}` });
        setMessage((now) => now.filter((part) => typeof part === "string" || part.id !== chip.id));
      }
    } finally {
      ways.current.delete(chip.id);
    }
  };

  const { text, files } = toSend(message);
  const waiting = uploading(message);
  const submit = async () => {
    if (text === "" || waiting) {
      return;
    }
    const said = JSON.stringify({ text, files });
    if (tried.current?.said !== said) {
      tried.current = { said, key: crypto.randomUUID() };
    }
    const { key } = tried.current;
    if (await run(() => send({ text, files, key }))) {
      tried.current = undefined;
      setMessage([]);
    }
  };
  return (
    <Composer.Root
      value={message}
      onValueChange={(next, details) => {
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
        </Composer.Header>
        <Composer.InputGroup>
          <Suggestions listFiles={listFiles} commands={commands} actionsRef={actionsRef} />
          <Composer.Prompt aria-label={placeholder} placeholder={placeholder} maxRows={12} />
          <Composer.Controls className="controls">
            <Composer.Attach multiple />
            {onStop !== undefined && message.length === 0 ? (
              <Composer.Stop
                key="stop"
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    const dropped = await onStop();
                    setMessage(dropped === "" ? [] : [dropped]);
                  })
                }
              />
            ) : (
              <Composer.Submit key="send" disabled={pending || text === "" || waiting} />
            )}
          </Composer.Controls>
        </Composer.InputGroup>
        <Composer.Footer className="footer">{footer}</Composer.Footer>
      </Composer.Panel>
    </Composer.Root>
  );
}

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
      <Chip.Icon>{chip.kind === "comment" ? <AddCommentIcon /> : <AttachFileIcon />}</Chip.Icon>
      <Chip.Label>{chip.label}</Chip.Label>
      {chip.kind === "file" && chip.file === undefined && (
        <Chip.Progress value={null} aria-label={`Uploading ${chip.label}`} />
      )}
    </Chip.Root>
  );
}
