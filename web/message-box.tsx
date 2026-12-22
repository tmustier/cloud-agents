import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { useAction, useDraft } from "./hooks.ts";
import { SendIcon, StopIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

const touch = window.matchMedia("(pointer: coarse)");
const growsItself = CSS.supports("field-sizing", "content");

/** Keeps what is written until `send` succeeded; a second try carries the same `key`. */
export function MessageBox({
  draft,
  placeholder,
  send,
  onStop,
  footer,
  focused = false,
}: {
  draft: string;
  placeholder: string;
  send: (text: string, key: string) => Promise<void>;
  /** Resolves to messages the stop dropped, to write in the box again. */
  onStop?: (() => Promise<string>) | undefined;
  footer: ReactNode;
  focused?: boolean;
}) {
  const [text, setText] = useDraft(draft);
  const { pending, problem, run } = useAction();
  const area = useRef<HTMLTextAreaElement>(null);
  const tried = useRef<{ text: string; key: string }>(undefined);
  useLayoutEffect(() => {
    const element = area.current;
    if (element !== null && !growsItself) {
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
    }
  }, [text]);
  const submit = async () => {
    const said = text.trim();
    if (said === "") {
      return;
    }
    if (tried.current?.text !== said) {
      tried.current = { text: said, key: crypto.randomUUID() };
    }
    const { key } = tried.current;
    if (await run(() => send(said, key))) {
      tried.current = undefined;
      setText("");
    }
  };
  const stopping = onStop !== undefined && text.trim() === "";
  return (
    <form
      className="box"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Notice problem={problem} />
      <div className="field">
        <textarea
          ref={area}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          autoFocus={focused}
          readOnly={pending}
          onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              !touch.matches
            ) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        {stopping ? (
          <button
            type="button"
            className="send"
            aria-label="Stop"
            disabled={pending}
            onClick={() => void run(async () => setText(await onStop()))}
          >
            <StopIcon />
          </button>
        ) : (
          <button
            type="submit"
            className="send"
            aria-label="Send"
            disabled={pending || text.trim() === ""}
          >
            <SendIcon />
          </button>
        )}
      </div>
      <div className="facts">{footer}</div>
    </form>
  );
}
