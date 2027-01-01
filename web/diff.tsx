import { Button, TextArea } from "@earendil-works/elanor-react";
import { memo, useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { MouseEvent } from "react";
import { parsePatch } from "../clients/pi-roam/shared/patch-model.ts";
import type { PatchRow } from "../clients/pi-roam/shared/patch-model.ts";
import { isFastRenderReady, renderDiffHtml, subscribeFastRender } from "./fast-render.ts";
import { placeOf } from "./line-comment.ts";
import type { LineComment, Picked } from "./line-comment.ts";

export type CommentDraft = { picked: Picked; text: string };

function isElement(target: EventTarget | null): target is Element {
  return target !== null && "closest" in target && typeof target.closest === "function";
}

function asElement(target: EventTarget | null): Element | undefined {
  return isElement(target) ? target : undefined;
}

const SIGNS = { add: "+", remove: "−", same: "", hunk: "", note: "" };

/** With `onComment`, a press on a line opens a field to comment on it. */
export const Diff = memo(function Diff({
  patch,
  draft,
  onDraft,
  onComment,
}: {
  patch: string;
  draft?: CommentDraft | undefined;
  onDraft?: (draft: CommentDraft | undefined) => void;
  onComment?: (comment: LineComment) => void;
}) {
  const ready = useSyncExternalStore(subscribeFastRender, isFastRenderReady, isFastRenderReady);
  const [writing, setWriting] = useState<CommentDraft | undefined>(draft);
  const asked = writing?.picked;
  const canAsk = onComment !== undefined;

  // Fast path: when no inline comment form is open, render the whole diff directly via Rust/Wasm
  // as direct children of `.diff` (1 React fiber instead of 6*N fibers).
  const fastHtml = useMemo(
    () => (ready && asked === undefined ? renderDiffHtml(patch, { canAsk }) : undefined),
    [ready, asked, patch, canAsk],
  );

  // Only parse patch rows in JS when a comment form is open or Wasm isn't ready yet.
  const rows = useMemo(
    () => (fastHtml === undefined ? parsePatch(patch).rows : undefined),
    [fastHtml, patch],
  );

  const place = asked === undefined || rows === undefined ? undefined : placeOf(rows, asked);

  const change = useCallback(
    (next: CommentDraft | undefined) => {
      setWriting(next);
      onDraft?.(next);
    },
    [onDraft],
  );

  const handleFastClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!canAsk) {
        return;
      }
      const target = asElement(event.target);
      if (target === undefined) {
        return;
      }
      const rowEl = target.closest<HTMLElement>("[data-asks]");
      if (rowEl === null) {
        return;
      }
      if (event.detail !== 0 && getSelection()?.isCollapsed === false) {
        return;
      }
      const index = Number(rowEl.dataset["rowIndex"]);
      if (!Number.isInteger(index)) {
        return;
      }
      const parsed = parsePatch(patch).rows;
      const row = parsed[index];
      if (row !== undefined) {
        change({ picked: { row, among: parsed }, text: "" });
      }
    },
    [canAsk, patch, change],
  );

  if (fastHtml !== undefined) {
    return (
      <div
        className="diff"
        onClick={canAsk ? handleFastClick : undefined}
        dangerouslySetInnerHTML={{ __html: fastHtml }}
      />
    );
  }

  const allRows = rows ?? [];
  const close = () => change(undefined);
  const form = onComment !== undefined && asked !== undefined && (
    <CommentForm
      on={place === undefined ? asked.row.text : undefined}
      text={writing?.text ?? ""}
      onText={(text) => change({ picked: asked, text })}
      onCancel={close}
      onAdd={(text) => {
        const row = (place === undefined ? undefined : allRows[place]) ?? asked.row;
        onComment({ row, text, isStale: place === undefined });
        close();
      }}
    />
  );

  return (
    <div
      className="diff"
      onClick={
        canAsk
          ? (event) => {
              const target = asElement(event.target);
              if (target === undefined) {
                return;
              }
              const rowEl = target.closest<HTMLElement>("[data-asks]");
              if (rowEl === null) {
                return;
              }
              if (event.detail !== 0 && getSelection()?.isCollapsed === false) {
                return;
              }
              const index = Number(rowEl.dataset["rowIndex"]);
              if (!Number.isInteger(index) || place === index) {
                return;
              }
              const row = allRows[index];
              if (row !== undefined) {
                change({ picked: { row, among: allRows }, text: writing?.text ?? "" });
              }
            }
          : undefined
      }
    >
      {place === undefined ? (
        <>
          {form}
          <DiffSlice rows={allRows} start={0} end={allRows.length} canAsk={canAsk} />
        </>
      ) : (
        <>
          <DiffSlice rows={allRows} start={0} end={place + 1} canAsk={canAsk} />
          {form}
          <DiffSlice rows={allRows} start={place + 1} end={allRows.length} canAsk={canAsk} />
        </>
      )}
    </div>
  );
});

/** Memoized row slice so typing inside `CommentForm` never re-renders the diff lines. */
const DiffSlice = memo(function DiffSlice({
  rows,
  start,
  end,
  canAsk,
}: {
  rows: ReadonlyArray<PatchRow>;
  start: number;
  end: number;
  canAsk: boolean;
}) {
  const items = [];
  for (let index = start; index < end; index += 1) {
    const row = rows[index];
    if (row !== undefined) {
      items.push(<Line key={index} row={row} index={index} canAsk={canAsk} />);
    }
  }
  return <>{items}</>;
});

const Line = memo(function Line({
  row,
  index,
  canAsk,
}: {
  row: PatchRow;
  index: number;
  canAsk: boolean;
}) {
  const line = row.kind === "remove" ? row.old : row.new;
  const askable = canAsk && line !== undefined;
  return (
    <div
      data-kind={row.kind}
      data-asks={askable ? "" : undefined}
      data-row-index={askable ? index : undefined}
    >
      {askable ? (
        <button
          type="button"
          className="number"
          aria-label={`Comment on ${row.kind === "remove" ? "removed " : ""}line ${line}`}
        >
          {line}
        </button>
      ) : (
        <span className="number">{line}</span>
      )}
      <span className="sign">{SIGNS[row.kind]}</span>
      <span className="line">{row.text}</span>
    </div>
  );
});

function CommentForm({
  on,
  text,
  onText,
  onAdd,
  onCancel,
}: {
  /** The line it is about, when that is not right above. */
  on: string | undefined;
  text: string;
  onText: (text: string) => void;
  onAdd: (text: string) => void;
  onCancel: () => void;
}) {
  const said = text.trim();
  return (
    <form
      className="comment"
      onSubmit={(event) => {
        event.preventDefault();
        if (said !== "") {
          onAdd(said);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          onCancel();
        } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && said !== "") {
          onAdd(said);
        }
      }}
    >
      {on !== undefined && (
        <p className="quiet">
          The file changed. Your comment is about: <code>{on}</code>
        </p>
      )}
      <TextArea
        aria-label="Comment on this line"
        placeholder="Comment on this line"
        autoFocus
        onFocus={({ currentTarget }) => currentTarget.setSelectionRange(text.length, text.length)}
        rows={2}
        value={text}
        onChange={(event) => onText(event.currentTarget.value)}
      />
      <div className="buttons">
        <Button type="submit" disabled={said === ""}>
          Add to message
        </Button>
        <Button hierarchy="tertiary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
