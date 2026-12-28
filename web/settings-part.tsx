import { Button, Input } from "@earendil-works/elanor-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });

export const dayOf = (at: number): string => day.format(at);

/** One part of the settings, under its heading. */
export function Part({
  title,
  about,
  children,
}: {
  title: string;
  about?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="part" aria-label={title}>
      <h2>{title}</h2>
      {about !== undefined && <p className="quiet">{about}</p>}
      {children}
    </section>
  );
}

/** A thing that is set or not, the buttons that change it, and below them the form one of them opened. */
export function Item({
  name,
  state,
  acts,
  children,
}: {
  name: ReactNode;
  state?: ReactNode;
  acts?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="item" role="group" aria-label={typeof name === "string" ? name : undefined}>
      <div className="what">
        <strong>{name}</strong>
        {state !== undefined && <span className="quiet">{state}</span>}
      </div>
      {acts !== undefined && <div className="does">{acts}</div>}
      {children}
    </div>
  );
}

/** A button that changes something at once and says so when it can't. */
export function Act({
  label,
  run,
  isRisky = false,
}: {
  label: string;
  run: () => Promise<void>;
  /** Asks once more before it runs. */
  isRisky?: boolean;
}) {
  const action = useAction();
  const [isAsking, setAsking] = useState(false);
  const buttons = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!isAsking) {
      return undefined;
    }
    const leave = (event: PointerEvent) => {
      if (buttons.current !== null && !event.composedPath().includes(buttons.current)) {
        setAsking(false);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAsking(false);
      }
    };
    document.addEventListener("pointerdown", leave);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", leave);
      document.removeEventListener("keydown", escape);
    };
  }, [isAsking]);
  if (isAsking) {
    return (
      <span ref={buttons} className="does">
        <Button
          hierarchy="secondary"

          disabled={action.pending}
          onClick={() => void action.run(run).then(() => setAsking(false))}
        >
          {label}?
        </Button>
        <button type="button" className="plain" onClick={() => setAsking(false)}>
          Keep
        </button>
        <Notice problem={action.problem} />
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        className="plain"
        disabled={action.pending}
        onClick={() => (isRisky ? setAsking(true) : void action.run(run))}
      >
        {label}
      </button>
      <Notice problem={action.problem} />
    </>
  );
}

/** A field for a value that is stored and never shown again. */
export function ValueForm({
  label,
  placeholder,
  save,
  onClose,
}: {
  label: string;
  placeholder?: string;
  save: (value: string) => Promise<void>;
  onClose: () => void;
}) {
  const action = useAction();
  const [value, setValue] = useState("");
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(() => save(value.trim())).then((saved) => saved && onClose());
      }}
    >
      <label>
        <span>{label}</span>
        <Input
          type="password"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoFocus
        />
      </label>
      <Notice problem={action.problem} />
      <div className="does">
        <Button type="submit" disabled={action.pending || value.trim() === ""}>
          Save
        </Button>
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
