import { ArchiveIcon } from "@earendil-works/elanor-icons-react/archive";
import { useEffect, useRef, useState } from "react";

// agent-default (not a user rule): 2026-12-26 — how long a first press waits for the second that archives.
const ARMED_MS = 3000;
// agent-default (not a user rule): 2026-12-26 — a second press sooner than this is the same tap bouncing, not a choice.
const BOUNCE_MS = 250;

/** Archives in two presses on the same spot: the first turns the icon into an Archive button, which the second presses. */
export function ArchiveButton({
  disabled,
  onArchive,
}: {
  disabled: boolean;
  onArchive: () => void;
}) {
  const [armedAt, setArmedAt] = useState<number>();
  const button = useRef<HTMLButtonElement>(null);
  const isArmed = armedAt !== undefined;
  useEffect(() => {
    if (!isArmed) {
      return undefined;
    }
    const timer = setTimeout(() => setArmedAt(undefined), ARMED_MS);
    const elsewhere = (event: PointerEvent) => {
      if (button.current === null || !event.composedPath().includes(button.current)) {
        setArmedAt(undefined);
      }
    };
    document.addEventListener("pointerdown", elsewhere, { capture: true });
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", elsewhere, { capture: true });
    };
  }, [isArmed]);
  return (
    <button
      ref={button}
      type="button"
      className="archive"
      data-armed={isArmed ? "" : undefined}
      disabled={disabled}
      aria-label={isArmed ? "Press again to archive" : "Archive"}
      title="Archive"
      onClick={() => {
        if (armedAt === undefined) {
          setArmedAt(Date.now());
        } else if (Date.now() - armedAt >= BOUNCE_MS) {
          setArmedAt(undefined);
          onArchive();
        }
      }}
    >
      <ArchiveIcon />
      {isArmed && <span>Archive</span>}
    </button>
  );
}
