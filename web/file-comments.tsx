import { AddCommentIcon } from "@earendil-works/elanor-icons-react/add-comment";
import { Button, TextArea } from "@earendil-works/elanor-react";
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { MouseEvent } from "react";
import type { CommentChip } from "./draft.ts";
import { kindText, sizeText } from "./file-text.ts";
import { useCoarsePointer } from "./hooks.ts";
import type { LiveAnswers } from "./live-answers.ts";
import { onDeparture } from "./owner.ts";
import { elementOf } from "./swipe.ts";
import { isAt } from "./text-place.ts";

/** What a comment is about: letters of the file's text, or of one page of it, or a spot on a page. */
export type FilePlace = Omit<NonNullable<CommentChip["place"]>, "file">;

/** A file as it is drawn, for comments to find their way in. */
export type Surface = {
  /** Its words are sent as a quote rather than as code. */
  isProse: boolean;
  /** Where the letters are that someone selected. */
  select: (range: Range) => FilePlace | undefined;
  /** What a press there is about, and how the page writes that. */
  press: (
    target: Element,
    at: { x: number; y: number },
  ) => { place: FilePlace; said: string } | undefined;
  /** Its pieces of text at a place; none while that part isn't drawn. */
  ranges: (place: FilePlace) => Array<Range>;
  rect: (place: FilePlace) => DOMRect | undefined;
  /** What a comment on it quotes, and where it is, in words for the agent. */
  about: (place: FilePlace, said: string) => { code: string; on: string };
};

/** Part of the file that a comment can be about. */
type Picked = {
  place: FilePlace;
  code: string;
  on: string;
  /** The phone or the browser shows it as selected. */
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

export type Made = CommentChip & { place: NonNullable<CommentChip["place"]> };

// agent-default (not a user rule): 2026-12-30 — how long a selection rests before the page counts its letters.
const SELECT_MS = 150;
// agent-default (not a user rule): 2026-12-30 — how much shows between what is commented on and what is below it.
const ROOM_PX = 24;

/** Comments begun and left, by file, for when it is opened again. */
const unfinished = new Map<string, Writing>();
onDeparture(() => unfinished.clear());

const NONE: ReadonlyArray<never> = [];
const NO_MESSAGE = { message: () => NONE, watch: () => () => {} };

/** The comments on file `id` that the message holds, and the one being written. */
export function useComments(id: string, surface: Surface, comments: FileComments | undefined) {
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
        selection === null || selection.isCollapsed
          ? undefined
          : surface.select(selection.getRangeAt(0));
      if (place === undefined || selection === null) {
        setPicked((now) => (now?.isSelected === true ? undefined : now));
      } else {
        const words = surface.about(place, selection.toString().trim());
        setPicked({ place, ...words, isSelected: true });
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
  }, [canPick, surface]);

  const marked = writing?.place ?? (picked?.isSelected === false ? picked.place : undefined);
  useLayoutEffect(() => {
    if (!("highlights" in CSS)) {
      return undefined;
    }
    const draw = (name: string, places: ReadonlyArray<FilePlace>) =>
      CSS.highlights.set(name, new Highlight(...places.flatMap(surface.ranges)));
    draw(
      "commented",
      made.map(({ place }) => place),
    );
    draw("picked", marked === undefined ? [] : [marked]);
    return () => {
      CSS.highlights.delete("commented");
      CSS.highlights.delete("picked");
    };
  }, [made, marked, surface]);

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
  /** Opens a comment that is in the message, to change it. */
  const open = ({ place, code, on, text, id: chip }: Made) => {
    if (canPick) {
      write({ place, code, on, text, id: chip });
      setPicked(undefined);
    }
  };
  const press = ({ target: pressed, clientX: x, clientY: y }: MouseEvent) => {
    const target = elementOf(pressed);
    if (
      !canPick ||
      target === null ||
      target.closest("a, button, summary, input") !== null ||
      getSelection()?.isCollapsed === false
    ) {
      return;
    }
    const own = made.find(({ place }) => surface.ranges(place).some((range) => isAt(range, x, y)));
    if (own !== undefined) {
      open(own);
      return;
    }
    const found = picked?.isSelected === true ? undefined : surface.press(target, { x, y });
    if (found === undefined || isSame(found.place, picked?.place)) {
      setPicked(undefined);
    } else {
      const { place, said } = found;
      setPicked({ place, ...surface.about(place, said), isSelected: false });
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
      place: { ...place, file: id },
      isProse: surface.isProse,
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
  return {
    made,
    marked,
    picked,
    writing,
    press,
    open,
    begin,
    write,
    finish,
    remove,
    toMessage: comments?.toMessage,
  };
}

/** Whether a second press is on what is picked already; a spot is picked anew. */
const isSame = (one: FilePlace, other: FilePlace | undefined): boolean =>
  one.spot === undefined &&
  other?.spot === undefined &&
  one.page === other?.page &&
  one.start === other?.start;

/** Scrolls so that what is at `place` shows while a comment on it is written, also once the keyboard is there. */
export function useKeptInSight(
  element: HTMLElement | null,
  surface: Surface,
  place: FilePlace | undefined,
): void {
  useEffect(() => {
    if (element === null || place === undefined) {
      return undefined;
    }
    const show = () => {
      const at = surface.rect(place);
      if (at === undefined) {
        return;
      }
      const view = element.getBoundingClientRect();
      const below = at.bottom + ROOM_PX - view.bottom;
      const above = at.top - ROOM_PX - view.top;
      if (below > 0 && above > 0) {
        element.scrollTop += Math.min(below, above);
      } else if (above < 0 && below < 0) {
        element.scrollTop += Math.max(above, below);
      }
    };
    const resized = new ResizeObserver(show);
    resized.observe(element);
    return () => resized.disconnect();
  }, [element, surface, place]);
}

/** What a file is and how to comment on it, in a line above it. */
export function FileAbout({
  file,
  pages,
  pressed,
}: {
  file: { name: string; size: number };
  pages?: number;
  /** What a press picks to comment on; undefined where nobody can. */
  pressed: string | undefined;
}) {
  const isTouch = useCoarsePointer();
  const counted = pages === undefined ? undefined : `${pages} ${pages === 1 ? "page" : "pages"}`;
  return (
    <p className="quiet file-about">
      {[kindText(file.name), counted, sizeText(file.size)].filter(Boolean).join(" · ")}
      {pressed !== undefined &&
        `. ${isTouch ? "Tap" : "Click"} ${pressed} or select words to comment.`}
    </p>
  );
}

/** What `picked` is about, in few words. */
const saidOf = ({ code, place }: Pick<Picked, "code" | "place">) =>
  code === "" ? <p>This spot on page {place.page}</p> : <q>{code}</q>;

/** What stands under a file: the comment being written, a way to write one, or how many there are. */
export function CommentDock({
  made,
  picked,
  writing,
  begin,
  write,
  finish,
  remove,
  toMessage,
}: ReturnType<typeof useComments>) {
  if (writing !== undefined) {
    return (
      <CommentForm
        key={writing.id ?? "new"}
        writing={writing}
        onText={(text) => write({ ...writing, text })}
        onDone={finish}
        onCancel={() => write(undefined)}
        onRemove={writing.id === undefined ? undefined : remove}
      />
    );
  }
  if (picked !== undefined) {
    return (
      <div className="file-dock">
        {saidOf(picked)}
        <Button onClick={begin}>
          <AddCommentIcon /> Comment
        </Button>
      </div>
    );
  }
  return made.length === 0 || toMessage === undefined ? null : (
    <div className="file-dock">
      <p>
        {made.length} {made.length === 1 ? "comment" : "comments"} added
      </p>
      <Button onClick={toMessage}>Go to message</Button>
    </div>
  );
}

function CommentForm({
  writing,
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
  const { text, id } = writing;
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
      {saidOf(writing)}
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
