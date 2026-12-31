import { Drawer, Popover, SearchableDropdown } from "@earendil-works/elanor-react";
import { createContext, useContext, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useNarrow } from "./hooks.ts";
import { holdKeyboard } from "./keyboard.ts";

export type PickRow = {
  key: string;
  label: string;
  /** Whose it is, right after the label. */
  from?: string | undefined;
  note?: string;
  icon?: ReactNode;
};

export type PickGroup<Row extends PickRow> = {
  key?: string;
  label?: string;
  /** Stands before the label. */
  icon?: ReactNode;
  /** Stands beside the label. */
  aside?: ReactNode;
  /** Indents rows without icons to align with the text rail of icon rows and headers. */
  indented?: boolean;
  /** Renders as a compact sub-heading inside a provider view, without a divider above. */
  subheading?: boolean;
  rows: ReadonlyArray<Row>;
  /** Stands below the group's rows. */
  footer?: ReactNode;
};

const Close = createContext(() => {});

/** Closes the picker around what calls it. */
export const useClosePicker = () => useContext(Close);

/** A button that says what is picked and opens what else there is: in a sheet on a phone, beside the button elsewhere. */
export function Picker({
  label,
  title,
  className = "pick opener",
  opener,
  aside,
  onClose,
  children,
}: {
  label: string;
  title: string;
  className?: string | undefined;
  /** What the button shows. */
  opener: ReactNode;
  /** Stands beside the title. */
  aside?: ReactNode;
  onClose?: (() => void) | undefined;
  /** Mounted anew each time it opens. */
  children: ReactNode;
}) {
  const narrow = useNarrow();
  const [isOpen, setOpen] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  const writtenIn = useRef<HTMLElement>(undefined);
  const change = (next: boolean) => {
    if (!next && writtenIn.current !== undefined) {
      holdKeyboard();
    }
    setOpen(next);
    if (!next) {
      onClose?.();
    }
  };
  const button = {
    "aria-label": label,
    className,
    // A press moves the focus to the button before it opens anything.
    onPointerDown: () => {
      writtenIn.current =
        document.querySelector<HTMLElement>("[contenteditable]:focus") ?? undefined;
    },
    children: opener,
  };
  const finalFocus = () => writtenIn.current ?? true;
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
            // A focused search raises a phone's keyboard over the list.
            initialFocus={popup}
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

/** A search over `groups`, which already hold only what matches `query`. */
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
  empty,
}: {
  /** Names the search. */
  search: string;
  query: string;
  onQuery: (query: string) => void;
  groups: ReadonlyArray<PickGroup<Row>>;
  /** The key of what is picked, or a list of them when several can be. */
  value: string | ReadonlyArray<string> | undefined;
  disabled?: boolean;
  onPick: (row: Row) => void;
  above?: ReactNode;
  /** Stands below the list inside the scroll region. */
  below?: ReactNode;
  /** Changing this scrolls the list back to the top. */
  scrollKey?: string | undefined;
  /** Shown when nothing matches. */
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
      <div key={scrollKey ?? groups[0]?.label} className="picker-scroll">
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

/** Whether every word of `query` is in `text`. */
export function matches(query: string, text: string): boolean {
  const within = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => within.includes(word));
}
