import { AttachFileIcon } from "@earendil-works/elanor-icons-react/attach-file";
import { FormatBoldIcon } from "@earendil-works/elanor-icons-react/format-bold";
import { FormatItalicIcon } from "@earendil-works/elanor-icons-react/format-italic";
import { FormatListBulletedIcon } from "@earendil-works/elanor-icons-react/format-list-bulleted";
import { FormatUnderlinedIcon } from "@earendil-works/elanor-icons-react/format-underlined";
import { CloseIcon } from "@earendil-works/elanor-icons-react/close";
import { LinkIcon } from "@earendil-works/elanor-icons-react/link";
import { Button } from "@earendil-works/elanor-react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ClipboardEvent, KeyboardEvent, MouseEvent, PointerEvent, RefObject } from "react";
import { createPortal } from "react-dom";
import { splitPeople } from "../src/mail-edit.ts";
import type { EditableMail, MailEdit } from "../src/mail-edit.ts";
import { LetterHtml, linkOf, pasted, tellLinks, wholeLink, wordAt } from "./letter-html.ts";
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
  settle,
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
  /** Tells at once what was written last, which else waits for a pause. */
  settle: RefObject<(() => void) | null>;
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
          settle={settle}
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

/** Brings the line that is written in, or that gets a link, between the head of the card and what is below the text. */
const showLine = (scroller: Element | null | undefined, range: Range | undefined) => {
  if (!scroller || range === undefined || !scroller.contains(range.startContainer)) {
    return;
  }
  const line = range.getBoundingClientRect();
  // An empty line has no box of its own.
  const at = line.height > 0 ? line : range.startContainer.parentElement?.getBoundingClientRect();
  const seen = scroller.getBoundingClientRect();
  const below = (at?.bottom ?? 0) + SPARE_BELOW - seen.bottom;
  const above = (at?.top ?? 0) - seen.top;
  if (below > 0 || above < 0) {
    scroller.scrollBy({ top: below > 0 ? Math.min(below, above) : above, behavior: "smooth" });
  }
};
// agent-default (not a user rule): 2026-12-30 — longer than between two letters of a word.
const PAUSE_MS = 400;
// agent-default (not a user rule): 2026-12-30 — leaves about a line to see below the one that is written in.
const SPARE_BELOW = 28;

const linkAt = (node: Node | null, offset: number): HTMLAnchorElement | null => {
  const at = node?.childNodes[offset] ?? node;
  return (at?.nodeName === "A" ? at.firstChild : at)?.parentElement?.closest("a") ?? null;
};

/** The link that `range` is in, or that it ends in, as a browser can put its start before one. */
const linkIn = (range: Range): HTMLAnchorElement | null =>
  linkAt(range.startContainer, range.startOffset) ?? linkAt(range.endContainer, range.endOffset);

/** A link while it is made. */
type Linking = {
  address: string;
  /** The words of the email that get it; undefined where `words` are to be put in. */
  over: string | undefined;
  words: string;
  isNew: boolean;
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
  settle,
  onChange,
}: {
  text: LetterText;
  isCut?: boolean;
  tools?: Element | null;
  settle?: RefObject<(() => void) | null>;
  onChange?: (text: LetterText) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  // What is written stays in the page's own nodes; it is only read from there.
  const [source] = useState(() => new LetterHtml(text));
  const untouched = useRef<string>(undefined);
  const hasChanged = useRef(false);
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined);
  const range = useRef<Range>(undefined);
  /** Where the cursor was before a word or a link around it was chosen. */
  const cursor = useRef<Range>(undefined);
  const [isWriting, setWriting] = useState(false);
  const [on, setOn] = useState<ReadonlySet<string>>(new Set());
  const [link, setLink] = useState<Linking>();
  /** Where the link leads that the cursor is in. */
  const [address, setAddress] = useState<string>();
  useLayoutEffect(() => {
    const { current } = root;
    if (current !== null) {
      current.replaceChildren(...source.show());
      tellLinks(current);
      if (isCut) {
        for (const link of current.querySelectorAll("a")) {
          link.removeAttribute("href");
        }
      }
      current.toggleAttribute("data-long", current.scrollHeight > current.clientHeight + 1);
      untouched.current = JSON.stringify(source.read(current));
    }
  }, [source, isCut]);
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
        setOn((before) =>
          names.length === before.size && names.every((name) => before.has(name))
            ? before
            : new Set(names),
        );
      }
    };
    document.addEventListener("selectionchange", follow);
    // A phone's keyboard comes up over the line that was pressed.
    const scroller = root.current?.closest(".approval-rest");
    const resized = new ResizeObserver(() => showLine(scroller, range.current));
    if (scroller) {
      resized.observe(scroller);
    }
    return () => {
      document.removeEventListener("selectionchange", follow);
      resized.disconnect();
    };
  }, [isWriting, remember]);
  const read = () => {
    clearTimeout(pause.current);
    pause.current = undefined;
    if (root.current !== null) {
      tellLinks(root.current);
      const now = source.read(root.current);
      hasChanged.current = JSON.stringify(now) !== untouched.current;
      onChange?.(hasChanged.current ? now : source.text);
    }
  };
  /** To read all of the email for each letter would hold up the next one. */
  const readSoon = () => {
    if (hasChanged.current) {
      clearTimeout(pause.current);
      pause.current = setTimeout(read, PAUSE_MS);
    } else {
      read();
    }
  };
  const readNow = () => {
    if (pause.current !== undefined) {
      read();
    }
  };
  useImperativeHandle(settle, () => readNow);
  const goBack = () => {
    root.current?.focus({ preventScroll: true });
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
    cursor.current = range.current;
    const present = chooseLink();
    if (range.current?.collapsed === true) {
      range.current = wordAt(range.current) ?? range.current;
    }
    showChosen(range.current);
    setLink({
      address: present?.getAttribute("href") ?? "",
      over: range.current?.toString() || undefined,
      words: "",
      isNew: present === null,
    });
  };
  const stopLink = () => {
    showChosen();
    setLink(undefined);
  };
  const leaveLink = () => {
    range.current = cursor.current;
    goBack();
    stopLink();
  };
  const unlink = () => {
    remember();
    chooseLink();
    goBack();
    command("unlink");
    setAddress(undefined);
    read();
  };
  const makeLink = (typed: string, words = "") => {
    const to = linkOf(typed);
    if (to === undefined) {
      return;
    }
    goBack();
    if (range.current?.collapsed === false) {
      command("createLink", to);
      document.getSelection()?.collapseToEnd();
    } else {
      const made = document.createElement("a");
      made.href = to;
      made.textContent = words.trim() || typed.trim();
      command("insertHTML", made.outerHTML);
    }
    stopLink();
    setAddress(to);
    read();
  };
  /** Takes the address that was copied elsewhere, and where the words are chosen already, that is all there is to do. */
  const pasteLink = async ({ over }: Linking) => {
    // Someone who doesn't let the page read it still has the keyboard's own paste.
    const copied = (await navigator.clipboard.readText().catch(() => "")).trim();
    if (over !== undefined && linkOf(copied) !== undefined) {
      makeLink(copied);
    } else if (copied !== "") {
      setLink((before) => before && { ...before, address: copied });
    }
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
        <LinkForm
          link={link}
          onChange={setLink}
          onPaste={() => void pasteLink(link)}
          onDone={() => makeLink(link.address, link.words)}
          onCancel={leaveLink}
        />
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
        readNow();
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
        onInput={readSoon}
        onPaste={paste}
        onKeyDown={press}
      />
      {tools === null ? bar : createPortal(bar, tools)}
    </div>
  );
}

/** Asks where a link leads, in place of the formatting buttons, so that its words stay in sight above. */
function LinkForm({
  link,
  onChange,
  onPaste,
  onDone,
  onCancel,
}: {
  link: Linking;
  onChange: (link: Linking) => void;
  onPaste: () => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { address, over, words, isNew } = link;
  const field = useRef<HTMLInputElement>(null);
  const [initial] = useState(address);
  useLayoutEffect(() => field.current?.focus({ preventScroll: true }), []);
  const isUntouched = address === "" || address === initial;
  return (
    <form
      className="letter-tools letter-link"
      aria-label="Link"
      onSubmit={(event) => {
        event.preventDefault();
        onDone();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div>
        {over === undefined ? (
          <input
            type="text"
            aria-label="Words to show"
            placeholder="Words to show, if not the link itself"
            enterKeyHint="next"
            value={words}
            onChange={(event) => onChange({ ...link, words: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                field.current?.focus({ preventScroll: true });
              }
            }}
          />
        ) : (
          <p>
            <span className="quiet">{isNew ? "Link" : "Change the link of"}</span> “{over}”
          </p>
        )}
        <button
          type="button"
          className="icon"
          aria-label="Cancel link"
          {...KEEPS_FOCUS}
          onClick={onCancel}
        >
          <CloseIcon />
        </button>
      </div>
      <div>
        <span className="letter-link-field">
          <input
            ref={field}
            type="text"
            inputMode="url"
            enterKeyHint="done"
            // An iPhone offers the owner's home for what is called an address.
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-label="Where it leads"
            placeholder="Paste or type a link"
            value={address}
            onChange={(event) => onChange({ ...link, address: event.target.value })}
          />
          {isUntouched && "clipboard" in navigator && (
            <button type="button" className="plain" {...KEEPS_FOCUS} onClick={onPaste}>
              Paste
            </button>
          )}
        </span>
        <Button type="submit" disabled={linkOf(address) === undefined} {...KEEPS_FOCUS}>
          {isNew ? "Add" : "Change"}
        </Button>
      </div>
    </form>
  );
}
