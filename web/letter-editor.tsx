import { AttachFileIcon } from "@earendil-works/elanor-icons-react/attach-file";
import { FormatBoldIcon } from "@earendil-works/elanor-icons-react/format-bold";
import { FormatItalicIcon } from "@earendil-works/elanor-icons-react/format-italic";
import { FormatListBulletedIcon } from "@earendil-works/elanor-icons-react/format-list-bulleted";
import { FormatUnderlinedIcon } from "@earendil-works/elanor-icons-react/format-underlined";
import { LinkIcon } from "@earendil-works/elanor-icons-react/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { createPortal } from "react-dom";
import { splitPeople } from "../src/mail-edit.ts";
import type { EditableMail, MailEdit } from "../src/mail-edit.ts";
import { LetterHtml, pasted, tellLinks, wholeLink } from "./letter-html.ts";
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

/** An email on a small screen, to look over; it opens at a touch, to read all of it and to write in. */
export function LetterPreview({
  letter,
  from,
  attached,
  onOpen,
}: {
  letter: Letter;
  from: string | undefined;
  /** A line for each file. */
  attached: string | undefined;
  onOpen: () => void;
}) {
  const people = [["From", from ?? ""], ...HEAD.map(([key, label]) => [label, letter[key] ?? ""])];
  return (
    <button
      type="button"
      className="letter-preview"
      aria-label="Read all of it, or edit"
      onClick={onOpen}
    >
      {letter.subject !== undefined && <strong>{letter.subject || "No subject"}</strong>}
      <span className="letter-people">
        {people.map(([label, value]) =>
          value === "" || label === "Subject" ? null : (
            <span key={label}>
              <span className="quiet">{label}</span> {value}
            </span>
          ),
        )}
      </span>
      <Files names={attached} />
      <LetterBody key={JSON.stringify(letter.text)} text={letter.text} isCut />
      <span className="letter-more">Edit</span>
    </button>
  );
}

function Files({ names }: { names: string | undefined }) {
  return names === undefined ? null : (
    <span className="letter-files">
      <span className="sr-only">Attached</span>
      {names.split("\n").map((name, index) => (
        <span key={`${index}-${name}`}>
          <AttachFileIcon />
          {name}
        </span>
      ))}
    </span>
  );
}

/** The email itself, to read and to write in. */
export function LetterEditor({
  letter,
  title,
  from,
  attached,
  isCut,
  tools,
  onOpen,
  onChange,
}: {
  letter: Letter;
  title: string;
  from: string | undefined;
  /** A line for each file. */
  attached: string | undefined;
  /** Whether only the beginning of its text shows, which opens at a touch. */
  isCut: boolean;
  /** Where the formatting buttons go; without it they stay at the end of the text. */
  tools: Element | null;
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
      <Fixed label="From" text={from} />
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
      <Files names={attached} />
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
        <LetterBody
          text={letter.text}
          tools={tools}
          onChange={(text) => onChange({ ...latest.current, text })}
        />
      )}
    </div>
  );
}

function Fixed({ label, text }: { label: string; text: string | undefined }) {
  return text === undefined ? null : (
    <div className="letter-line">
      <div className="letter-fixed">
        <span className="quiet">{label}</span>
        <span>{text}</span>
      </div>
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

/** The selection stays where it is, and an iPhone's keyboard open. */
const KEEPS_FOCUS = {
  onPointerDown: (event: PointerEvent) => event.preventDefault(),
  onMouseDown: (event: MouseEvent) => event.preventDefault(),
};

const isOn = (name: string) => document.queryCommandState(name);

/** Shows which words get the address while the cursor is in its field, in browsers that can. */
const showChosen = (range?: Range) => {
  if (!("highlights" in CSS)) {
    return;
  }
  if (range === undefined || range.collapsed) {
    CSS.highlights.delete("linking");
  } else {
    CSS.highlights.set("linking", new Highlight(range));
  }
};

const showCursor = (scroller: Element | null | undefined) => {
  const selection = document.getSelection();
  if (!scroller || selection === null || selection.rangeCount === 0) {
    return;
  }
  const { anchorNode } = selection;
  const line = selection.getRangeAt(0).getBoundingClientRect();
  // An empty line has no box of its own.
  const at = line.height > 0 ? line : anchorNode?.parentElement?.getBoundingClientRect();
  const hidden = (at?.bottom ?? 0) - scroller.getBoundingClientRect().bottom;
  if (scroller.contains(anchorNode) && hidden > -SPARE_BELOW) {
    scroller.scrollBy({ top: hidden + SPARE_BELOW, behavior: "smooth" });
  }
};
// agent-default (not a user rule): 2026-12-30 — leaves about a line to see below the one that is written in.
const SPARE_BELOW = 28;

const linkAt = (node: Node | null, offset: number): HTMLAnchorElement | null => {
  const at = node?.childNodes[offset] ?? node;
  return (at?.nodeName === "A" ? at.firstChild : at)?.parentElement?.closest("a") ?? null;
};

/** The link that `range` is in, or that it ends in, as a browser can put its start before one. */
const linkIn = (range: Range): HTMLAnchorElement | null =>
  linkAt(range.startContainer, range.startOffset) ?? linkAt(range.endContainer, range.endOffset);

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
  tools = null,
  onChange,
}: {
  text: LetterText;
  isCut?: boolean;
  tools?: Element | null;
  onChange?: (text: LetterText) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  // What is written stays in the page's own nodes; it is only read from there.
  const [source] = useState(() => new LetterHtml(text));
  const untouched = useRef<string>(undefined);
  const range = useRef<Range>(undefined);
  const [isWriting, setWriting] = useState(false);
  const [on, setOn] = useState<ReadonlySet<string>>(new Set());
  /** The address as it is typed. */
  const [link, setLink] = useState<string>();
  /** Where the link leads that the cursor is in. */
  const [address, setAddress] = useState<string>();
  useLayoutEffect(() => {
    const { current } = root;
    if (current !== null) {
      current.replaceChildren(...source.show());
      tellLinks(current);
      current.toggleAttribute("data-long", current.scrollHeight > current.clientHeight + 1);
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
        const present = linkIn(selection.getRangeAt(0));
        const isLink = present !== null;
        setAddress(present?.getAttribute("href") ?? undefined);
        // A link is underlined by itself.
        const names = COMMANDS.flatMap(([name]) =>
          isOn(name) && !(isLink && name === "underline") ? [name] : [],
        );
        setOn(new Set(names));
      }
    };
    document.addEventListener("selectionchange", follow);
    // A phone's keyboard comes up over the line that was pressed.
    const scroller = root.current?.closest(".approval-rest");
    const resized = new ResizeObserver(() => showCursor(scroller));
    if (scroller) {
      resized.observe(scroller);
    }
    return () => {
      document.removeEventListener("selectionchange", follow);
      resized.disconnect();
    };
  }, [isWriting, remember]);
  const read = () => {
    if (root.current !== null) {
      tellLinks(root.current);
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
  /** Chooses the whole link that the cursor is in. */
  const chooseLink = () => {
    const present = range.current === undefined ? null : linkIn(range.current);
    if (present !== null && root.current !== null) {
      range.current = wholeLink(root.current, present);
    }
    return present;
  };
  const startLink = () => {
    remember();
    const present = chooseLink();
    showChosen(range.current);
    setLink(present?.getAttribute("href") ?? "");
  };
  const stopLink = () => {
    showChosen();
    setLink(undefined);
  };
  const unlink = () => {
    remember();
    chooseLink();
    goBack();
    command("unlink");
    setAddress(undefined);
    read();
  };
  const makeLink = () => {
    goBack();
    const wanted = (link ?? "").trim();
    if (wanted === "") {
      stopLink();
      return;
    }
    if (range.current?.collapsed === false) {
      command("createLink", addressOf(wanted));
    } else {
      const made = document.createElement("a");
      made.href = addressOf(wanted);
      made.textContent = wanted;
      command("insertHTML", made.outerHTML);
    }
    stopLink();
    setAddress(addressOf(wanted));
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
  const bar = (
    <>
      {isWriting && link === undefined && (
        <div className="letter-tools" role="toolbar" aria-label="Formatting">
          {address !== undefined && (
            <div className="letter-address">
              <span>{address}</span>
              <button type="button" className="plain" {...KEEPS_FOCUS} onClick={startLink}>
                Change
              </button>
              <button type="button" className="plain" {...KEEPS_FOCUS} onClick={unlink}>
                Remove
              </button>
            </div>
          )}
          {COMMANDS.map(([name, label, Icon]) => (
            <button
              key={name}
              type="button"
              aria-label={label}
              aria-pressed={on.has(name)}
              {...KEEPS_FOCUS}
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
            aria-pressed={address !== undefined}
            {...KEEPS_FOCUS}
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
            makeLink();
          }}
        >
          <input
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            aria-label="Link address"
            placeholder="Paste or type an address"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                stopLink();
                goBack();
              }
            }}
          />
          <button type="submit" className="plain" {...KEEPS_FOCUS}>
            {link.trim() === "" ? "Cancel" : "Set link"}
          </button>
        </form>
      )}
    </>
  );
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
      {tools === null ? bar : createPortal(bar, tools)}
    </div>
  );
}
