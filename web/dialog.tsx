import { Drawer } from "@earendil-works/elanor-react";
import { useCallback, useRef, useState } from "react";
import type { MouseEvent, PointerEvent, ReactNode } from "react";
import { useClosedByBack, useNarrow } from "./hooks.ts";
import { Sheet } from "./sheet.tsx";

function isOutside({ currentTarget, target, clientX, clientY }: MouseEvent<HTMLDialogElement>) {
  const { left, right, top, bottom } = currentTarget.getBoundingClientRect();
  return (
    target === currentTarget &&
    (clientX < left || clientX > right || clientY < top || clientY > bottom)
  );
}

/** A dialog in the middle of the page. Escape and a press outside close it. */
export function Dialog({
  label,
  className,
  onClose,
  children,
}: {
  label: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  // Text selected from inside to outside ends in a click on the dialog too.
  const beganOutside = useRef(false);
  return (
    <dialog
      ref={(element) => {
        if (element?.open === false) {
          element.showModal();
        }
      }}
      className={className}
      aria-label={label}
      onClose={onClose}
      onPointerDown={(event: PointerEvent<HTMLDialogElement>) => {
        beganOutside.current = isOutside(event);
      }}
      onClick={(event) => {
        if (beganOutside.current && isOutside(event)) {
          onClose();
        }
      }}
    >
      {children}
    </dialog>
  );
}

/** Choices over the page: a sheet on a phone, which a swipe or a tap beside it closes, and a dialog elsewhere. */
export function Panel({
  title,
  about,
  className = "",
  onClose,
  children,
}: {
  title: string;
  about?: string | undefined;
  className?: string;
  onClose: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const narrow = useNarrow();
  const [isOpen, setOpen] = useState(true);
  const close = useCallback(() => (narrow ? setOpen(false) : onClose()), [narrow, onClose]);
  useClosedByBack(close);
  const name = about !== undefined && <p className="quiet gist">{about}</p>;
  if (narrow) {
    return (
      <Drawer.Root
        open={isOpen}
        onOpenChange={setOpen}
        onOpenChangeComplete={(next) => {
          if (!next) {
            onClose();
          }
        }}
      >
        <Sheet title={title} about={name} className={`panel ${className}`}>
          {children(close)}
        </Sheet>
      </Drawer.Root>
    );
  }
  return (
    <Dialog label={title} className={`panel ${className}`} onClose={onClose}>
      <h2>{title}</h2>
      {name}
      {children(close)}
    </Dialog>
  );
}
