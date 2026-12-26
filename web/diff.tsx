import { Button, TextArea } from "@earendil-works/elanor-react";
import { Fragment, memo, useMemo, useState } from "react";
import { parsePatch } from "../clients/pi-roam/patch-model.ts";
import type { PatchRow } from "../clients/pi-roam/patch-model.ts";

const SIGNS = { add: "+", remove: "−", same: "", hunk: "", note: "" };

export type LineComment = { row: PatchRow; text: string };

/** With `onComment`, a press on a line opens a field to comment on it. */
export const Diff = memo(function Diff({
  patch,
  onComment,
}: {
  patch: string;
  onComment?: (comment: LineComment) => void;
}) {
  const { rows } = useMemo(() => parsePatch(patch), [patch]);
  const [asked, setAsked] = useState<number>();
  const [made, setMade] = useState<ReadonlyArray<{ index: number; text: string }>>([]);
  return (
    <div className="diff">
      {rows.map((row, index) => {
        const line = row.new ?? row.old;
        const canComment = onComment !== undefined && line !== undefined;
        const ask = () => setAsked(asked === index ? undefined : index);
        return (
          <Fragment key={index}>
            <div
              data-kind={row.kind}
              data-asks={canComment ? "" : undefined}
              onClick={canComment && getSelection()?.isCollapsed !== false ? ask : undefined}
            >
              {canComment ? (
                <button type="button" className="number" aria-label={`Comment on line ${line}`}>
                  {row.kind === "remove" ? row.old : row.new}
                </button>
              ) : (
                <span className="number">{row.kind === "remove" ? row.old : row.new}</span>
              )}
              <span className="sign">{SIGNS[row.kind]}</span>
              <span className="line">{row.text}</span>
            </div>
            {made
              .filter((one) => one.index === index)
              .map(({ text }) => (
                <p key={text} className="comment">
                  <span className="quiet">Added to your message:</span> {text}
                </p>
              ))}
            {asked === index && (
              <CommentForm
                onCancel={() => setAsked(undefined)}
                onAdd={(text) => {
                  onComment?.({ row, text });
                  setMade([...made, { index, text }]);
                  setAsked(undefined);
                }}
              />
            )}
          </Fragment>
        );
      })}
    </div>
  );
});

function CommentForm({ onAdd, onCancel }: { onAdd: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState("");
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
      <TextArea
        aria-label="Comment on this line"
        placeholder="Comment on this line"
        autoFocus
        rows={2}
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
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
