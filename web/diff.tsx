import { Button, TextArea } from "@earendil-works/elanor-react";
import { Fragment, memo, useMemo, useState } from "react";
import { parsePatch } from "../clients/pi-roam/patch-model.ts";
import type { PatchRow } from "../clients/pi-roam/patch-model.ts";
import { placeOf } from "./line-comment.ts";
import type { LineComment, Picked } from "./line-comment.ts";

const SIGNS = { add: "+", remove: "−", same: "", hunk: "", note: "" };

/** With `onComment`, a press on a line opens a field to comment on it. */
export const Diff = memo(function Diff({
  patch,
  onComment,
}: {
  patch: string;
  onComment?: (comment: LineComment) => void;
}) {
  const { rows } = useMemo(() => parsePatch(patch), [patch]);
  const [asked, setAsked] = useState<Picked>();
  const [made, setMade] = useState<ReadonlyArray<{ picked: Picked; text: string }>>([]);
  // The field moves with its line when the patch changes, which makes it anew.
  const [draft, setDraft] = useState("");
  const place = asked === undefined ? undefined : placeOf(rows, asked);
  const close = () => {
    setAsked(undefined);
    setDraft("");
  };
  const form = asked !== undefined && (
    <CommentForm
      on={place === undefined ? asked.row.text : undefined}
      text={draft}
      onText={setDraft}
      onCancel={close}
      onAdd={(text) => {
        const row = (place === undefined ? undefined : rows[place]) ?? asked.row;
        onComment?.({ row, text, isStale: place === undefined });
        setMade([...made, { picked: place === undefined ? asked : { row, among: rows }, text }]);
        close();
      }}
    />
  );
  return (
    <div className="diff">
      {place === undefined && form}
      {rows.map((row, index) => (
        <Fragment key={index}>
          <Line
            row={row}
            onAsk={
              onComment === undefined
                ? undefined
                : () => (place === index ? close() : setAsked({ row, among: rows }))
            }
          />
          {made
            .filter((one) => placeOf(rows, one.picked) === index)
            .map(({ text }) => (
              <p key={text} className="comment">
                <span className="quiet">Added to your message:</span> {text}
              </p>
            ))}
          {place === index && form}
        </Fragment>
      ))}
    </div>
  );
});

function Line({ row, onAsk }: { row: PatchRow; onAsk: (() => void) | undefined }) {
  const line = row.kind === "remove" ? row.old : row.new;
  const canAsk = onAsk !== undefined && line !== undefined;
  return (
    <div
      data-kind={row.kind}
      data-asks={canAsk ? "" : undefined}
      onClick={canAsk && getSelection()?.isCollapsed !== false ? onAsk : undefined}
    >
      {canAsk ? (
        <button type="button" className="number" aria-label={`Comment on line ${line}`}>
          {line}
        </button>
      ) : (
        <span className="number">{line}</span>
      )}
      <span className="sign">{SIGNS[row.kind]}</span>
      <span className="line">{row.text}</span>
    </div>
  );
}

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
