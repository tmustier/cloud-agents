import { Fragment } from "react";
import type { ReactNode } from "react";
import { useLasting } from "./hooks.ts";
import { isSettled } from "./question.ts";

export type Part = {
  key: string;
  /** What it is drawn from. */
  needs: ReadonlyArray<Parameters<typeof isSettled>[0]>;
  /** Stands in for it, laid out as it will be, until then. */
  cover: ReactNode;
  content: ReactNode;
};

// agent-default (not a user rule): 2026-12-30 — how long parts wait for one above them, which may ask a server that hangs.
const LATE_MS = 2500;

/**
 * The parts of a screen from top to bottom, each drawn once all it and those above it need was answered: so nothing that
 * can be read already moves when an answer comes. One that takes too long no longer holds up those below it.
 */
export function InOrder({
  parts,
  says,
  wrap = (_, drawn) => drawn,
}: {
  parts: ReadonlyArray<Part>;
  /** What is told of the wait to who can't see the covers. */
  says: string;
  /** Goes around a part and its cover alike. */
  wrap?: (key: string, drawn: ReactNode) => ReactNode;
}) {
  const waiting = parts.findIndex(({ needs }) => !needs.every(isSettled));
  const isLate = useLasting(waiting !== -1, LATE_MS);
  return (
    <>
      {parts.map(({ key, needs, cover, content }, index) =>
        waiting === -1 || index < waiting || (isLate && needs.every(isSettled)) ? (
          <Fragment key={key}>{wrap(key, content)}</Fragment>
        ) : (
          <Fragment key={`${key}, covered`}>
            {wrap(
              key,
              <div className="part-cover" aria-hidden="true">
                {cover}
              </div>,
            )}
          </Fragment>
        ),
      )}
      {waiting !== -1 && (
        <p className="sr-only" role="status" data-late={isLate ? "" : undefined}>
          {says}
        </p>
      )}
    </>
  );
}

// agent-default (not a user rule): 2026-12-30 — the widths, in percent, of what stands in for names.
const WIDTHS = [34, 48, 28, 42, 22];

/** Stands in for rows on a card, below their title. */
export function RowsCover({ rows, hasTitle = false }: { rows: number; hasTitle?: boolean }) {
  return (
    <>
      {hasTitle && <span className="ghost title" />}
      <div className="settings-card">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="item-head">
            <span className="ghost" style={{ inlineSize: `${WIDTHS[index % WIDTHS.length]}%` }} />
          </div>
        ))}
      </div>
    </>
  );
}
