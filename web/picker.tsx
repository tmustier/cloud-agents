import { Drawer, Popover, SearchableDropdown } from "@earendil-works/elanor-react";
import { createContext, useContext, useRef, useState } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { useNarrow } from "./hooks.ts";
import { boxWrittenIn, holdKeyboard } from "./keyboard.ts";
import { LOW } from "./keyboard-room.ts";

export type PickRow = {
  key: string;
  label: string;
  from?: string | undefined;
  note?: string;
  icon?: ReactNode;
};

export type PickGroup<Row extends PickRow> = {
  key?: string;
  label?: string;
  icon?: ReactNode;
  aside?: ReactNode;
  indented?: boolean;
  subheading?: boolean;
  rows: ReadonlyArray<Row>;
  footer?: ReactNode;
};

const Close = createContext(() => {});

export const useClosePicker = () => useContext(Close);

export function Picker({
  label,
  title,
  className = "pick opener",
  opener,
  aside,
  keepsKeyboard = false,
  onClose,
  children,
}: {
  label: string;
  title: string;
  className?: string | undefined;
  opener: ReactNode;
  aside?: ReactNode;
  /** Opened while something is written, a sheet's search field takes over the keyboard that is up. */
  keepsKeyboard?: boolean;
  onClose?: (() => void) | undefined;
  children: ReactNode;
}) {
  const narrow = useNarrow();
  const [isOpen, setOpen] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const writtenIn = useRef<HTMLElement>(undefined);
  const focusedAtPress = useRef<HTMLElement>(undefined);
  // A phone on its side has no room for a list above its keyboard.
  const searchIfWriting = () =>
    keepsKeyboard && writtenIn.current !== undefined && document.documentElement.clientHeight >= LOW
      ? (popup.current?.querySelector("input") ?? undefined)
      : undefined;
  const change = (next: boolean) => {
    if (next) {
      // iOS gives a press that lands beside the button to it as a click alone, once the box has lost the focus.
      writtenIn.current = focusedAtPress.current ?? boxWrittenIn();
      focusedAtPress.current = undefined;
      if (narrow && keepsKeyboard && writtenIn.current !== undefined) {
        // An iPhone keeps its keyboard up only for a field that takes the focus during the press.
        flushSync(() => setOpen(true));
        searchIfWriting()?.focus({ preventScroll: true });
        return;
      }
    } else if (writtenIn.current !== undefined) {
      holdKeyboard();
    }
    setOpen(next);
    if (!next) {
      onClose?.();
    }
  };
  const button = {
    ref: trigger,
    "aria-label": label,
    className,
    // A press moves the focus to the button before the popup opens.
    onPointerDown: () => {
      focusedAtPress.current =
        document.querySelector<HTMLElement>("[contenteditable]:focus") ?? undefined;
    },
    children: opener,
  };
  // Base UI calls this once the popup has slid out, and would take the focus from wherever it went meanwhile.
  const finalFocus = () => {
    const { activeElement } = document;
    const hasMovedOn =
      activeElement !== null &&
      activeElement !== document.body &&
      activeElement !== trigger.current &&
      !activeElement.matches(".keyboard-hold") &&
      popup.current?.contains(activeElement) !== true;
    return hasMovedOn ? false : (writtenIn.current ?? true);
  };
  const head = (name: ReactNode) => (
    <div className="picker-head">
      {name}
      {aside}
    </div>
  );
  const picker = narrow ? (
    <Drawer.Root open={isOpen} onOpenChange={change}>
      <Drawer.Trigger {...button} />
      <Drawer.Portal>
        <Drawer.Backdrop className="scrim" forceRender />
        <Drawer.Viewport className="picker-view clear-of-edges">
          <Drawer.Popup
            ref={popup}
            className="sheet picker"
            inert={!isOpen}
            // A focused search field opens a phone's keyboard over the list.
            initialFocus={() => searchIfWriting() ?? popup.current ?? true}
            finalFocus={finalFocus}
          >
            <Drawer.Content className="picker-content">
              <div className="grab" aria-hidden="true" />
              {head(<Drawer.Title className="name">{title}</Drawer.Title>)}
              {children}
            </Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  ) : (
    <Popover.Root open={isOpen} onOpenChange={change}>
      <Popover.Trigger {...button} />
      <Popover.Portal>
        <Popover.Positioner side="top" align="start" sideOffset={6}>
          <Popover.Popup
            ref={popup}
            className="picker picker-content"
            initialFocus={() => popup.current?.querySelector("input") ?? true}
            finalFocus={finalFocus}
          >
            {head(<Popover.Title className="name">{title}</Popover.Title>)}
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
  return <Close value={() => change(false)}>{picker}</Close>;
}

export function PickList<Row extends PickRow>({
  search,
  query,
  onQuery,
  groups,
  value,
  disabled = false,
  onPick,
  above,
  below,
  scrollKey,
  notesBelow = false,
  empty,
}: {
  search: string;
  query: string;
  onQuery: (query: string) => void;
  groups: ReadonlyArray<PickGroup<Row>>;
  value: string | ReadonlyArray<string> | undefined;
  disabled?: boolean;
  onPick: (row: Row) => void;
  above?: ReactNode;
  below?: ReactNode;
  scrollKey?: string | undefined;
  /** On a phone, a row's note goes under its name. */
  notesBelow?: boolean;
  empty: ReactNode;
}) {
  const rows = groups.flatMap((group) => group.rows);
  const picked =
    typeof value === "object"
      ? { multiple: true, value: rows.filter((row) => value.includes(row.key)) }
      : { multiple: false, value: rows.find((row) => row.key === value) ?? null };
  const line = (row: Row) => (
    <SearchableDropdown.Item
      key={row.key}
      value={row}
      className="pick-row"
      onClick={() => onPick(row)}
    >
      {row.icon}
      <span className="gist">{row.label}</span>
      {row.from !== undefined && <span className="from">{row.from}</span>}
      {row.note !== undefined && <span className="quiet">{row.note}</span>}
      <SearchableDropdown.ItemIndicator />
    </SearchableDropdown.Item>
  );
  return (
    <SearchableDropdown.Root
      disabled={disabled}
      inline
      open
      items={rows}
      filteredItems={rows}
      {...picked}
      inputValue={query}
      onInputValueChange={(next, { reason }) => {
        if (reason === "input-change" || reason === "input-clear") {
          onQuery(next);
        }
      }}
      itemToStringLabel={(row: Row) => row.label}
      autoHighlight={query !== ""}
    >
      <SearchableDropdown.InputGroup className="picker-search">
        <SearchableDropdown.Input aria-label={search} placeholder={search} enterKeyHint="done" />
      </SearchableDropdown.InputGroup>
      {above}
      <div
        key={scrollKey ?? groups[0]?.label}
        className="picker-scroll"
        data-notes-below={notesBelow ? "" : undefined}
      >
        <SearchableDropdown.Empty>{empty}</SearchableDropdown.Empty>
        <SearchableDropdown.List aria-label={search} className="picker-list">
          {groups.map(({ key, label, icon, aside, indented, subheading, rows: own, footer }) =>
            label === undefined ? (
              own.map(line)
            ) : (
              <SearchableDropdown.Group
                key={key ?? label}
                data-indented={indented ? "" : undefined}
                data-subheading={subheading ? "" : undefined}
              >
                <SearchableDropdown.GroupLabel>
                  {icon}
                  {label}
                  {aside}
                </SearchableDropdown.GroupLabel>
                {own.map(line)}
                {footer}
              </SearchableDropdown.Group>
            ),
          )}
        </SearchableDropdown.List>
        {below}
      </div>
    </SearchableDropdown.Root>
  );
}

export function matches(query: string, text: string): boolean {
  const within = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => within.includes(word));
}
