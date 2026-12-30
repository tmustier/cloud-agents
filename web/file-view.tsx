import { AddCommentIcon } from "@earendil-works/elanor-icons-react/add-comment";
import { DownloadIcon } from "@earendil-works/elanor-icons-react/download";
import { Markdown } from "@earendil-works/elanor-markdown/react";
import type { MarkdownComponents, MarkdownLinkProps } from "@earendil-works/elanor-markdown/react";
import { Button, CopyButton, TextArea } from "@earendil-works/elanor-react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { MouseEvent, RefObject } from "react";
import { AGENT_PATH } from "./agent-ids.ts";
import { answerComponents } from "./agent-mentions.tsx";
import { fileUrl, livePageUrl } from "./api.ts";
import { Loading } from "./cloud.tsx";
import type { CommentChip } from "./draft.ts";
import { kindText, linesAt, sizeText } from "./file-text.ts";
import type { FileLook } from "./file-text.ts";
import { isIPhoneOrIPad } from "./home-screen.tsx";
import { back, useCoarsePointer, useReadFor } from "./hooks.ts";
import { FilesIcon, ShareIcon } from "./icons.tsx";
import type { LiveAnswers } from "./live-answers.ts";
import { LivePage } from "./live-page.tsx";
import { Notice } from "./notice.tsx";
import { openedLast, openFile } from "./open-file.ts";
import type { OpenedFile } from "./open-file.ts";
import { PanelHead } from "./panel.tsx";
import { Recording } from "./recording.tsx";
import { fetchFile, useSaving } from "./save-file.ts";
import type { Saving } from "./save-file.ts";
import { elementOf } from "./swipe.ts";
import { isAt, placeIn, rangeOf, rangesOf } from "./text-place.ts";
import type { TextPlace } from "./text-place.ts";

type TextFile = Extract<OpenedFile, { kind: "text" }>;

/** Words of the file that a comment can be about. */
type Picked = {
  place: TextPlace;
  /** What a comment on them quotes. */
  code: string;
  /** Where they are, in words for the agent. */
  on: string;
  /** The phone or the browser shows them as selected. */
  isSelected: boolean;
};

/** A comment being written; `id` is that of its chip when it is in the message already. */
type Writing = Omit<Picked, "isSelected"> & { text: string; id?: string };

export type FileComments = {
  message: Pick<LiveAnswers, "message" | "watch" | "replace">;
  add: (chip: CommentChip) => void;
  /** Undefined where the message box shows beside the file. */
  toMessage: (() => void) | undefined;
};

// agent-default (not a user rule): 2026-12-30 — how long a selection rests before the page counts its letters.
const SELECT_MS = 150;
// agent-default (not a user rule): 2026-12-30 — how much shows between the words that are commented on and what is below them.
const ROOM_PX = 24;

const BLOCKS = "[data-line], tr, p, li, h1, h2, h3, h4, h5, h6, blockquote, pre";
const HEADINGS = "h1, h2, h3, h4, h5, h6";

/** Comments begun and left, by file, for when it is opened again. */
const unfinished = new Map<string, Writing>();

/** A file in the page, with a way back whatever it is; one with text can be commented on. */
export function FileView({
  agent,
  id,
  shared,
  comments,
}: {
  agent: string;
  id: string;
  /** Another member's agent, through whom its files are read. */
  shared: string | undefined;
  /** Undefined for a reader who can't write to the agent. */
  comments: FileComments | undefined;
}) {
  const { value: file, problem } = useReadFor(
    id,
    () => openFile(id, shared),
    { stored: () => openedLast(id), immutable: true },
  );
  const saving = useSaving(async () => {
    if (file?.kind === "text" && file.isExcerpt) {
      return new File([file.text], shortName(file.name), { type: "text/plain" });
    }
    return fetchFile(fileUrl(id, shared), file?.name ?? "File");
  });
  const name = file === undefined ? "File" : shortName(file.name);
  return (
    <section className="file-page" aria-label={name}>
      <PanelHead title={name} onBack={() => back(`/a/${agent}`)}>
        {file?.kind === "text" && !file.isCut && (
          <CopyButton value={file.text} aria-label="Copy all of it" hierarchy="tertiary" />
        )}
        {file !== undefined && (
          <button
            type="button"
            className="icon"
            aria-label={isIPhoneOrIPad ? "Share or save" : "Download"}
            title={isIPhoneOrIPad ? "Share or save" : "Download"}
            disabled={saving.state === "reads"}
            onClick={saving.save}
          >
            {isIPhoneOrIPad ? <ShareIcon /> : <DownloadIcon />}
          </button>
        )}
      </PanelHead>
      <Notice
        problem={
          saving.problem ??
          (file === undefined ? problem : undefined) ??
          (saving.state === "ready"
            ? { text: "The file is ready. Press Share once more.", signedOut: false }
            : undefined)
        }
      />
      {file === undefined ? (
        problem === undefined && (
          <div className="pad">
            <Loading what="file" />
          </div>
        )
      ) : file.kind === "text" ? (
        <TextView key={id} id={id} file={file} comments={comments} />
      ) : (
        <div className="scroll">
          <Drawn id={id} file={file} shared={shared} saving={saving} />
        </div>
      )}
    </section>
  );
}

const shortName = (path: string): string => path.split("/").at(-1) ?? path;

function Drawn({
  id,
  file,
  shared,
  saving,
}: {
  id: string;
  file: Exclude<OpenedFile, TextFile>;
  shared: string | undefined;
  saving: Saving;
}) {
  const src = fileUrl(id, shared);
  switch (file.kind) {
    case "picture":
      return <img className="file-picture" src={src} alt={file.name} />;
    case "recording":
      return (
        <div className="pad">
          <Recording src={src} label={file.name} weight={file.size} size={undefined} />
        </div>
      );
    case "sound":
      return (
        <div className="pad">
          <audio className="file-sound" src={src} controls aria-label={file.name} />
        </div>
      );
    case "page":
      return <LivePage id={id} src={livePageUrl(id, shared)} name={file.name} />;
    case "other":
      return (
        <div className="file-other">
          <FilesIcon />
          <p className="name">{file.name}</p>
          <p className="quiet">
            {[kindText(file.name), sizeText(file.size)].filter(Boolean).join(" · ")}
          </p>
          <Button disabled={saving.state === "reads"} onClick={saving.save}>
            {saving.state === "reads"
              ? "Getting it…"
              : isIPhoneOrIPad
                ? "Open or save…"
                : "Download"}
          </Button>
        </div>
      );
  }
}

function TextView({
  id,
  file,
  comments,
}: {
  id: string;
  file: TextFile;
  comments: FileComments | undefined;
}) {
  const body = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const isTouch = useCoarsePointer();
  const { made, picked, writing, press, begin, write, finish, remove } = useComments(
    id,
    file,
    comments,
    body,
  );
  useKeptInSight(scroller, body, writing?.place);
  return (
    <>
      <div ref={scroller} className="scroll">
        <p className="quiet file-about">
          {[kindText(file.name), sizeText(file.size)].filter(Boolean).join(" · ")}
          {file.text === ""
            ? ". It’s empty."
            : comments !== undefined &&
              `. ${isTouch ? "Tap" : "Click"} a ${file.look.kind === "lines" ? "line" : file.look.kind === "table" ? "row" : "paragraph"} or select words to comment.`}
        </p>
        <div
          ref={body}
          className="file-text"
          data-look={file.look.kind}
          data-asks={comments === undefined ? undefined : ""}
          onClick={press}
        >
          <Look look={file.look} first={file.first} />
        </div>
        {file.isCut && (
          <p className="quiet file-about">
            {file.isExcerpt
              ? "This is the part the agent showed."
              : "This is its beginning. Save the file to read the rest."}
          </p>
        )}
      </div>
      {writing !== undefined ? (
        <CommentForm
          key={writing.id ?? "new"}
          writing={writing}
          onText={(text) => write({ ...writing, text })}
          onDone={finish}
          onCancel={() => write(undefined)}
          onRemove={writing.id === undefined ? undefined : remove}
        />
      ) : picked !== undefined ? (
        <div className="file-dock">
          <q>{picked.code}</q>
          <Button onClick={begin}>
            <AddCommentIcon /> Comment
          </Button>
        </div>
      ) : (
        made.length > 0 &&
        comments?.toMessage !== undefined && (
          <div className="file-dock">
            <p>
              {made.length} {made.length === 1 ? "comment" : "comments"} added
            </p>
            <Button onClick={comments.toMessage}>Go to message</Button>
          </div>
        )
      )}
    </>
  );
}

const NO_MESSAGE = { message: () => NONE, watch: () => () => {} };
const NONE: ReadonlyArray<never> = [];

type Made = CommentChip & { place: NonNullable<CommentChip["place"]> };

/** The comments on file `id` that the message holds, and the one being written. */
function useComments(
  id: string,
  file: TextFile,
  comments: FileComments | undefined,
  body: RefObject<HTMLDivElement | null>,
) {
  const { message, watch } = comments?.message ?? NO_MESSAGE;
  const written = useSyncExternalStore(watch, message);
  const made = useMemo(
    () =>
      written.flatMap((part): Array<Made> => {
        if (typeof part === "string" || part.kind !== "comment" || part.place?.file !== id) {
          return [];
        }
        return [{ ...part, place: part.place }];
      }),
    [written, id],
  );
  const [picked, setPicked] = useState<Picked>();
  const [writing, setWriting] = useState(() =>
    comments === undefined ? undefined : unfinished.get(id),
  );
  const canPick = comments !== undefined && writing === undefined;

  useEffect(() => {
    if (!canPick) {
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const selection = getSelection();
      const place =
        body.current === null || selection === null || selection.isCollapsed
          ? undefined
          : placeIn(body.current, selection.getRangeAt(0));
      if (place === undefined || body.current === null || selection === null) {
        setPicked((now) => (now?.isSelected === true ? undefined : now));
      } else {
        const words = aboutPlace(file, body.current, place, selection.toString().trim());
        setPicked({ ...words, isSelected: true });
      }
    };
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(look, SELECT_MS);
    };
    document.addEventListener("selectionchange", changed);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", changed);
    };
  }, [canPick, body, file]);

  const marked = writing?.place ?? (picked?.isSelected === false ? picked.place : undefined);
  useLayoutEffect(() => {
    const element = body.current;
    if (element === null || !("highlights" in CSS)) {
      return undefined;
    }
    const draw = (name: string, places: ReadonlyArray<TextPlace>) => {
      const ranges = places.flatMap((place) => rangesOf(element, place));
      CSS.highlights.set(name, new Highlight(...ranges));
    };
    draw(
      "commented",
      made.map(({ place }) => place),
    );
    draw("picked", marked === undefined ? [] : [marked]);
    return () => {
      CSS.highlights.delete("commented");
      CSS.highlights.delete("picked");
    };
  }, [made, marked, body]);

  const write = (next: Writing | undefined) => {
    setWriting(next);
    if (next === undefined) {
      unfinished.delete(id);
    } else {
      unfinished.set(id, next);
    }
  };
  const begin = () => {
    if (picked !== undefined) {
      const { isSelected: _, ...about } = picked;
      write({ ...about, text: "" });
      setPicked(undefined);
    }
  };
  const press = ({ target: pressed, clientX, clientY }: MouseEvent<HTMLDivElement>) => {
    const element = body.current;
    const target = elementOf(pressed);
    if (
      element === null ||
      !canPick ||
      target === null ||
      target.closest("a, button, summary, input") !== null ||
      getSelection()?.isCollapsed === false
    ) {
      return;
    }
    const own = made.find(({ place }) => {
      const range = rangeOf(element, place);
      return range !== undefined && isAt(range, clientX, clientY);
    });
    if (own !== undefined) {
      const { place, code, on, text, id: chip } = own;
      write({ place, code, on, text, id: chip });
      setPicked(undefined);
      return;
    }
    const block = target.closest<HTMLElement>(BLOCKS);
    const place =
      block === null || !element.contains(block) ? undefined : placeIn(element, whole(block));
    if (block === null || place === undefined || picked?.isSelected === true) {
      setPicked(undefined);
    } else if (picked?.place.start === place.start) {
      setPicked(undefined);
    } else {
      setPicked({
        ...aboutPlace(file, element, place, block.innerText.trim()),
        isSelected: false,
      });
    }
  };
  const finish = () => {
    if (writing === undefined || comments === undefined) {
      return;
    }
    const { place, code, on, id: old } = writing;
    const text = writing.text.trim();
    const chip: CommentChip = {
      kind: "comment",
      // Also a new one when it is changed: the message box draws a chip once for its id.
      id: `comment:${crypto.randomUUID()}`,
      label: text.replaceAll(/\s+/g, " ").slice(0, 80),
      on,
      code,
      text,
      place: { file: id, start: place.start, end: place.end },
      isProse: file.look.kind !== "lines",
    };
    // One that was sent or taken out of the message meanwhile is a new one.
    if (old !== undefined && made.some((one) => one.id === old)) {
      comments.message.replace(old, chip);
    } else {
      comments.add(chip);
    }
    write(undefined);
  };
  const remove = () => {
    if (writing?.id !== undefined) {
      comments?.message.replace(writing.id, undefined);
    }
    write(undefined);
  };
  return { made, picked, writing, press, begin, write, finish, remove };
}

function whole(element: Element): Range {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range;
}

/** What a comment on `place` quotes, and where it is: `said` is how the page writes it. */
function aboutPlace(
  { name, look, first }: TextFile,
  body: Element,
  place: TextPlace,
  said: string,
): Omit<Picked, "isSelected"> {
  if (look.kind === "lines") {
    const { from, to } = linesAt(look.text, place, first);
    const start = look.text.lastIndexOf("\n", place.start - 1) + 1;
    const isFromStart = look.text.slice(start, place.start).trim() === "";
    const lines = from === to ? `line ${from}` : `lines ${from}–${to}`;
    return {
      place,
      code: look.text.slice(isFromStart ? start : place.start, place.end),
      on: look.isAsWritten ? `\`${name}\` ${lines}` : `\`${name}\``,
    };
  }
  const range = rangeOf(body, place);
  const heading = [...body.querySelectorAll<HTMLElement>(HEADINGS)].findLast(
    (one) => range !== undefined && range.comparePoint(one, 0) < 0,
  );
  const under = heading === undefined ? "" : `, under “${heading.innerText.trim()}”`;
  return { place, code: said, on: `\`${name}\`${under}` };
}

/** Scrolls so that the words at `place` show while a comment on them is written, also once the keyboard is there. */
function useKeptInSight(
  scroller: RefObject<HTMLDivElement | null>,
  body: RefObject<HTMLDivElement | null>,
  place: TextPlace | undefined,
): void {
  useEffect(() => {
    const element = scroller.current;
    if (element === null || body.current === null || place === undefined) {
      return undefined;
    }
    const range = rangeOf(body.current, place);
    const show = () => {
      if (range === undefined) {
        return;
      }
      const { top, bottom } = range.getBoundingClientRect();
      const view = element.getBoundingClientRect();
      const below = bottom + ROOM_PX - view.bottom;
      const above = top - ROOM_PX - view.top;
      if (below > 0 && above > 0) {
        element.scrollTop += Math.min(below, above);
      } else if (above < 0 && below < 0) {
        element.scrollTop += Math.max(above, below);
      }
    };
    const resized = new ResizeObserver(show);
    resized.observe(element);
    return () => resized.disconnect();
  }, [scroller, body, place]);
}

function CommentForm({
  writing: { code, text, id },
  onText,
  onDone,
  onCancel,
  onRemove,
}: {
  writing: Writing;
  onText: (text: string) => void;
  onDone: () => void;
  onCancel: () => void;
  onRemove: (() => void) | undefined;
}) {
  const isEmpty = text.trim() === "";
  return (
    <form
      className="file-dock"
      onSubmit={(event) => {
        event.preventDefault();
        if (!isEmpty) {
          onDone();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          onCancel();
        } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !isEmpty) {
          onDone();
        }
      }}
    >
      <q>{code}</q>
      <TextArea
        aria-label="Your comment"
        placeholder="Your comment"
        autoFocus
        onFocus={({ currentTarget }) => currentTarget.setSelectionRange(text.length, text.length)}
        rows={2}
        value={text}
        onChange={(event) => onText(event.currentTarget.value)}
      />
      <div className="buttons">
        <Button type="submit" disabled={isEmpty}>
          {id === undefined ? "Add to message" : "Save"}
        </Button>
        <Button hierarchy="tertiary" onClick={onCancel}>
          Cancel
        </Button>
        {onRemove !== undefined && (
          <Button hierarchy="tertiary" semantic="negative" onClick={onRemove}>
            Remove
          </Button>
        )}
      </div>
    </form>
  );
}

const AnswerLink = answerComponents.link;

/** A link to another file or a place in this one leads nowhere here. */
function Link(props: MarkdownLinkProps) {
  const { target, children } = props;
  const leadsNowhere = target.kind === "local" && !AGENT_PATH.test(target.raw);
  return leadsNowhere || AnswerLink === undefined ? (
    <span title={target.kind === "local" ? target.raw : undefined}>{children}</span>
  ) : (
    <AnswerLink {...props} />
  );
}

const COMPONENTS: Partial<MarkdownComponents> = { ...answerComponents, link: Link };

const Look = memo(function Look({ look, first }: { look: FileLook; first: number }) {
  if (look.kind === "markdown") {
    return (
      <div className="answer" data-text-context="prose">
        <Markdown text={look.text} writing={false} components={COMPONENTS} />
      </div>
    );
  }
  if (look.kind === "prose") {
    return look.text.split(/\n{2,}/).map((words, index) => <p key={index}>{words}</p>);
  }
  if (look.kind === "table") {
    const [head = [], ...rows] = look.rows;
    return (
      <div className="file-table">
        <table>
          <thead>
            <tr>
              {head.map((cell, index) => (
                <th key={index}>{cell}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                {row.map((cell, at) => (
                  <td key={at}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  const lines = look.text.replace(/\n$/, "").split("\n");
  return lines.map((line, index) => (
    <div key={index} data-line={first + index}>
      {`${line}\n`}
    </div>
  ));
});
