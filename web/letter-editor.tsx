import { FormatBoldIcon } from "@earendil-works/elanor-icons-react/format-bold";
import { FormatItalicIcon } from "@earendil-works/elanor-icons-react/format-italic";
import { FormatListBulletedIcon } from "@earendil-works/elanor-icons-react/format-list-bulleted";
import { FormatUnderlinedIcon } from "@earendil-works/elanor-icons-react/format-underlined";
import { LinkIcon } from "@earendil-works/elanor-icons-react/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import { splitPeople } from "../src/mail-edit.ts";
import type { EditableMail, MailEdit } from "../src/mail-edit.ts";
import { LetterHtml, pasted } from "./letter-html.ts";
import type { LetterText } from "./letter-html.ts";

/** An email as it stands in the fields of its card. */
export type Letter = { to: string; cc: string; bcc: string; subject?: string; text: LetterText };

const HEAD = [
  ["to", "To"],
  ["cc", "Cc"],
  ["bcc", "Bcc"],
  ["subject", "Subject"],
] as const;

export const letterOf = ({ to, cc, bcc, subject, body, html }: EditableMail): Letter => ({
  to: to.join(", "),
  cc: cc.join(", "),
  bcc: bcc.join(", "),
  ...(subject !== undefined && { subject }),
  text: html === undefined ? { body } : { html },
});

export const editOf = ({ to, cc, bcc, subject, text }: Letter): MailEdit => ({
  to: splitPeople(to),
  cc: splitPeople(cc),
  bcc: splitPeople(bcc),
  ...(subject !== undefined && { subject }),
  ...text,
});

// Browsers without `field-sizing` take the height from the number of rows; a phone fits about 28 letters in one.
const rowsOf = (text: string): number => Math.max(1, Math.ceil(text.length / 28));

/** The email itself, to read and to write in. */
export function LetterEditor({
  letter,
  title,
  isCut,
  onOpen,
  onChange,
}: {
  letter: Letter;
  title: string;
  /** Whether only the beginning of its text shows, which opens at a touch. */
  isCut: boolean;
  onOpen: () => void;
  onChange: (letter: Letter) => void;
}) {
  const [hasCopies, setCopies] = useState(letter.cc !== "" || letter.bcc !== "");
  const latest = useRef(letter);
  useEffect(() => {
    latest.current = letter;
  }, [letter]);
  return (
    <div className="letter-editor" role="group" aria-label={`Email: ${title}`}>
      {HEAD.map(([key, label]) =>
        letter[key] === undefined || ((key === "cc" || key === "bcc") && !hasCopies) ? null : (
          <div className="letter-line" key={key}>
            <label>
              <span className="quiet">{label}</span>
              <textarea
                rows={rowsOf(letter[key])}
                {...(key !== "subject" && {
                  inputMode: "email" as const,
                  autoCapitalize: "none",
                  autoCorrect: "off",
                  spellCheck: false,
                })}
                value={letter[key]}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                  }
                }}
                onChange={(event) =>
                  onChange({ ...letter, [key]: event.target.value.replaceAll("\n", " ") })
                }
              />
            </label>
            {key === "to" && !hasCopies && (
              <button
                type="button"
                className="plain"
                aria-label="Add Cc or Bcc"
                onClick={() => setCopies(true)}
              >
                Cc
              </button>
            )}
          </div>
        ),
      )}
      {isCut ? (
        <button
          type="button"
          className="letter-opener"
          aria-label="Read all of it"
          onClick={onOpen}
        >
          <LetterBody text={letter.text} isCut />
        </button>
      ) : (
        <LetterBody text={letter.text} onChange={(text) => onChange({ ...latest.current, text })} />
      )}
    </div>
  );
}

const COMMANDS = [
  ["bold", "Bold", FormatBoldIcon],
  ["italic", "Italic", FormatItalicIcon],
  ["underline", "Underline", FormatUnderlinedIcon],
  ["insertUnorderedList", "List", FormatListBulletedIcon],
] as const;

// Every browser has it, and nothing else formats a selection so that undo takes it back.
const command = (name: string, value?: string) => document.execCommand(name, false, value);

const isOn = (name: string) => document.queryCommandState(name);

const linkAt = (node: Node | null): HTMLAnchorElement | null =>
  (node?.nodeName === "A" ? node.firstChild : node)?.parentElement?.closest("a") ?? null;

/** `example.com` as the address it stands for. */
const addressOf = (text: string): string => {
  const typed = text.trim();
  return /^[a-z][a-z+.-]*:/i.test(typed)
    ? typed
    : /^[^\s@/]+@[^\s@/]+$/.test(typed)
      ? `mailto:${typed}`
      : `https://${typed}`;
};

const paste = (event: ClipboardEvent) => {
  event.preventDefault();
  const html = event.clipboardData.getData("text/html");
  const text = event.clipboardData.getData("text/plain");
  if (/^https?:\/\/\S+$/i.test(text.trim()) && document.getSelection()?.isCollapsed === false) {
    command("createLink", text.trim());
  } else if (html === "") {
    command("insertText", text);
  } else {
    command("insertHTML", pasted(html));
  }
};

/** Enter goes to the next line, not past the gap of a new paragraph; twice looks like one. */
const breakLine = (event: InputEvent) => {
  const node = document.getSelection()?.anchorNode ?? null;
  const block = node?.parentElement?.closest("li, blockquote, h1, h2, h3, h4, div, p");
  if (
    event.inputType === "insertParagraph" &&
    (node?.nodeName === "P" || block?.nodeName === "P") &&
    block?.closest("li, blockquote") === null
  ) {
    event.preventDefault();
    command("insertLineBreak");
  }
};

function LetterBody({
  text,
  isCut = false,
  onChange,
}: {
  text: LetterText;
  isCut?: boolean;
  onChange?: (text: LetterText) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  // What is written stays in the page's own nodes; it is only read from there.
  const [source] = useState(() => new LetterHtml(text));
  const untouched = useRef<string>(undefined);
  const range = useRef<Range>(undefined);
  const [isWriting, setWriting] = useState(false);
  const [on, setOn] = useState<ReadonlySet<string>>(new Set());
  const [link, setLink] = useState<string>();
  useLayoutEffect(() => {
    const { current } = root;
    if (current !== null) {
      current.replaceChildren(...source.show());
      untouched.current = JSON.stringify(source.read(current));
    }
  }, [source]);
  useEffect(() => {
    const { current } = root;
    current?.addEventListener("beforeinput", breakLine);
    return () => current?.removeEventListener("beforeinput", breakLine);
  }, [isCut]);
  /** Keeps what is chosen in the text for when a press takes the focus; undefined while nothing there is. */
  const remember = useCallback(() => {
    const selection = document.getSelection();
    if (
      selection === null ||
      selection.rangeCount === 0 ||
      root.current?.contains(selection.anchorNode) !== true
    ) {
      return undefined;
    }
    range.current = selection.getRangeAt(0).cloneRange();
    return selection;
  }, []);
  useEffect(() => {
    if (!isWriting) {
      return undefined;
    }
    const follow = () => {
      const selection = remember();
      if (selection !== undefined) {
        const isLink = linkAt(selection.anchorNode) !== null;
        // A link is underlined by itself.
        const names = COMMANDS.flatMap(([name]) =>
          isOn(name) && !(isLink && name === "underline") ? [name] : [],
        );
        setOn(new Set([...names, ...(isLink ? ["link"] : [])]));
      }
    };
    document.addEventListener("selectionchange", follow);
    return () => document.removeEventListener("selectionchange", follow);
  }, [isWriting, remember]);
  const read = () => {
    if (root.current !== null) {
      const now = source.read(root.current);
      onChange?.(JSON.stringify(now) === untouched.current ? source.text : now);
    }
  };
  const goBack = () => {
    root.current?.focus();
    const selection = document.getSelection();
    if (range.current !== undefined && selection !== null) {
      selection.removeAllRanges();
      selection.addRange(range.current);
    }
  };
  const startLink = () => {
    remember();
    const present = linkAt(range.current?.startContainer ?? null);
    if (present !== null && range.current !== undefined) {
      range.current.selectNodeContents(present);
    }
    setLink(present?.getAttribute("href") ?? "");
  };
  const setAddress = () => {
    goBack();
    const wanted = (link ?? "").trim();
    if (wanted === "") {
      if (on.has("link")) {
        command("unlink");
      }
    } else if (range.current?.collapsed === false) {
      command("createLink", addressOf(wanted));
    } else {
      const made = document.createElement("a");
      made.href = addressOf(wanted);
      made.textContent = wanted;
      command("insertHTML", made.outerHTML);
    }
    setLink(undefined);
    read();
  };
  const press = (event: KeyboardEvent) => {
    if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      startLink();
    }
  };
  if (isCut) {
    return (
      <div ref={root} className="letter" data-cut="" data-plain={source.isPlain ? "" : undefined} />
    );
  }
  return (
    <div
      className="letter-body"
      onFocus={() => {
        setWriting(true);
        command("styleWithCSS", "false");
        command("defaultParagraphSeparator", "div");
      }}
      onBlur={(event) => {
        // On an iPhone a press on a button takes the focus from the address and gives it to nothing.
        if (link === undefined && !event.currentTarget.contains(event.relatedTarget)) {
          setWriting(false);
        }
      }}
    >
      <div
        ref={root}
        className="letter"
        data-plain={source.isPlain ? "" : undefined}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        tabIndex={0}
        aria-multiline="true"
        aria-label="Text"
        onInput={read}
        onPaste={paste}
        onKeyDown={press}
      />
      {isWriting && link === undefined && (
        <div className="letter-tools" role="toolbar" aria-label="Formatting">
          {COMMANDS.map(([name, label, Icon]) => (
            <button
              key={name}
              type="button"
              aria-label={label}
              aria-pressed={on.has(name)}
              // The selection stays where it is.
              onPointerDown={(event) => event.preventDefault()}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                remember();
                goBack();
                command(name);
                read();
              }}
            >
              <Icon />
            </button>
          ))}
          <button
            type="button"
            aria-label="Link"
            aria-pressed={on.has("link")}
            onPointerDown={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={startLink}
          >
            <LinkIcon />
          </button>
        </div>
      )}
      {link !== undefined && (
        <form
          className="letter-tools"
          onSubmit={(event) => {
            event.preventDefault();
            setAddress();
          }}
        >
          <input
            type="text"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            aria-label="Link address"
            placeholder="https://"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setLink(undefined);
                goBack();
              }
            }}
          />
          <button
            type="submit"
            className="plain"
            // The keyboard stays.
            onPointerDown={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
          >
            {link.trim() !== "" ? "Set link" : on.has("link") ? "Remove link" : "Cancel"}
          </button>
        </form>
      )}
    </div>
  );
}
