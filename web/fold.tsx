import { useState } from "react";
import type { ReactNode } from "react";
import { ChevronIcon } from "./icons.tsx";
import { revealed } from "./reveal.ts";

/** A line that opens to what it stands for. */
export function Fold({
  title,
  sign,
  preview,
  note,
  target,
  children,
}: {
  title: ReactNode;
  sign?: ReactNode;
  /** The first words of what is in it, in sight while it is closed. */
  preview?: string;
  note?: ReactNode;
  /** The message in it that a link names. */
  target?: string | undefined;
  children: ReactNode;
}) {
  const [kept, setKept] = useState({ open: target !== undefined, target });
  const now = revealed(kept, target);
  if (now !== kept) {
    setKept(now);
  }
  const { open } = now;
  return (
    <details
      className="fold"
      open={open}
      onToggle={(event) => {
        if (event.target === event.currentTarget) {
          setKept({ open: event.currentTarget.open, target });
        }
      }}
    >
      <summary className="aside">
        {sign !== undefined && <span className="sign">{sign}</span>}
        <span className="gist">{title}</span>
        {note}
        <ChevronIcon />
        {preview !== undefined && preview !== "" && !open && (
          <span className="preview">{preview}</span>
        )}
      </summary>
      {open && <div className="inside">{children}</div>}
    </details>
  );
}
