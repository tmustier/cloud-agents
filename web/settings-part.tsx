import { Button, Input, Switch } from "@earendil-works/elanor-react";
import { createContext, use, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useAction } from "./hooks.ts";

import { ChevronIcon, NewIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });

export const dayOf = (at: number): string => day.format(at);

/** Rows that belong together, on one card. */
export function Group({
  title,
  label = title,
  note,
  children,
}: {
  title?: string;
  /** What it is called when no title shows. */
  label?: string | undefined;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="settings-group" aria-label={label}>
      {title !== undefined && <h3>{title}</h3>}
      <div className="settings-card">{children}</div>
      {note !== undefined && <p className="quiet">{note}</p>}
    </section>
  );
}

/** One row. Pressed, it shows below it what can be changed. */
export function Item({
  name,
  detail,
  value,
  isUsedUp = false,
  isToDo = false,
  icon,
  isAdd = false,
  isOpen,
  startsOpen = false,
  onToggle,
  below,
  children,
}: {
  name: string;
  detail?: ReactNode;
  /** How it stands, in a word or two at the end of the row. */
  value?: string | undefined;
  /** Whether `value` says when it can be used again. */
  isUsedUp?: boolean;
  /** Whether `value` is something to do yet, such as to sign in. */
  isToDo?: boolean;
  icon?: ReactNode;
  /** Adds one more of what the card lists. */
  isAdd?: boolean;
  /** Set by a parent that opens it itself. */
  isOpen?: boolean;
  /** Whether it is open when the page is. */
  startsOpen?: boolean;
  onToggle?: () => void;
  /** Shows whether it is open or not, and may show more once it is. */
  below?: ReactNode | ((isOpen: boolean) => ReactNode);
  children?: (close: () => void) => ReactNode;
}) {
  const [isOpened, setOpened] = useState(startsOpen);
  const shows = isOpen ?? isOpened;
  const toggle = onToggle ?? (() => setOpened(!shows));
  const shown = typeof below === "function" ? below(shows) : below;
  const inside = (
    <>
      {isAdd ? <NewIcon /> : icon}
      <span className="what">
        <span>{name}</span>
        {detail !== undefined && <span className="quiet">{detail}</span>}
      </span>
      {value !== undefined && (
        <span className={isToDo ? "value" : "value quiet"} data-low={isUsedUp ? "" : undefined}>
          {value}
        </span>
      )}
    </>
  );
  return (
    <div className="item" role="group" aria-label={name} data-add={isAdd ? "" : undefined}>
      {children === undefined ? (
        <div className="item-head">{inside}</div>
      ) : (
        <button type="button" className="item-head" aria-expanded={shows} onClick={toggle}>
          {inside}
          {!isAdd && <ChevronIcon />}
        </button>
      )}
      {shown !== undefined && shown !== false && <div className="item-body">{shown}</div>}
      {shows && children !== undefined && (
        <div className="item-body">{children(() => (shows ? toggle() : undefined))}</div>
      )}
    </div>
  );
}

export function SwitchLine({
  label,
  isOn,
  isPending = false,
  disabled = false,
  onChange,
}: {
  label: string;
  isOn: boolean;
  isPending?: boolean;
  disabled?: boolean;
  onChange: (isOn: boolean) => void;
}) {
  return (
    <label className="switch">
      <span>{label}</span>
      {isPending && (
        <span className="quiet" role="status">
          Saving…
        </span>
      )}
      <Switch.Root checked={isOn} disabled={disabled} onCheckedChange={(next) => onChange(next)}>
        <Switch.Thumb />
      </Switch.Root>
    </label>
  );
}

const FormWrite = createContext<ReturnType<typeof useAction> | undefined>(undefined);

/** A button that changes something at once and says so when it can't. */
export function Act({
  label,
  icon,
  run,
  isRisky = false,
  confirmLabel,
  warning,
}: {
  label: string;
  icon?: ReactNode;
  run: () => Promise<void>;
  /** Asks once more before it runs. */
  isRisky?: boolean;
  confirmLabel?: string;
  /** What to know before saying yes to a risky one. */
  warning?: ReactNode;
}) {
  const own = useAction();
  const action = use(FormWrite) ?? own;
  const [isAsking, setAsking] = useState(false);
  const buttons = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (!isAsking || action.pending) {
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
  }, [isAsking, action.pending]);
  if (isAsking) {
    return (
      <fieldset ref={buttons} className="does" disabled={action.pending}>
        {warning !== undefined && <div className="quiet">{warning}</div>}
        <Button
          hierarchy="secondary"
          disabled={action.pending}
          onClick={() => void action.run(run).then(() => setAsking(false))}
        >
          {confirmLabel ?? `${label}?`}
        </Button>
        <button type="button" className="plain" onClick={() => setAsking(false)}>
          Keep
        </button>
        <Notice problem={own.problem} />
      </fieldset>
    );
  }
  return (
    <>
      <button
        type="button"
        className="plain"
        data-risky={isRisky ? "" : undefined}
        disabled={action.pending}
        onClick={() => (isRisky ? setAsking(true) : void action.run(run))}
      >
        {icon}
        {label}
      </button>
      <Notice problem={own.problem} />
    </>
  );
}

/** Fields and the button that saves them, with whatever else can be done beside it. */
export function SaveForm({
  label = "Save",
  isReady,
  save,
  onSaved,
  beside,
  children,
}: {
  label?: string;
  isReady: boolean;
  save: () => Promise<void>;
  onSaved?: () => void;
  beside?: ReactNode;
  children: ReactNode;
}) {
  const action = useAction();
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(save).then((isSaved) => isSaved && onSaved?.());
      }}
    >
      {children}
      <Notice problem={action.problem} />
      <fieldset className="does" disabled={action.pending} aria-busy={action.pending || undefined}>
        <Button type="submit" disabled={action.pending || !isReady}>
          {label}
        </Button>
        <FormWrite value={action}>{beside}</FormWrite>
      </fieldset>
    </form>
  );
}

/** A field for a value that is stored and never shown again. */
export function ValueForm({
  label,
  placeholder,
  save,
  onSaved,
  beside,
}: {
  label: string;
  placeholder?: string;
  save: (value: string) => Promise<void>;
  onSaved: () => void;
  beside?: ReactNode;
}) {
  const [value, setValue] = useState("");
  return (
    <SaveForm
      isReady={value.trim() !== ""}
      save={() => save(value.trim())}
      onSaved={onSaved}
      beside={beside}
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
        />
      </label>
    </SaveForm>
  );
}
