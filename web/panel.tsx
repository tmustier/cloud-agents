import { createContext, useContext, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { back } from "./hooks.ts";
import { BackIcon, CloseIcon } from "./icons.tsx";
import { placePath } from "./places.ts";

/** One way to see an agent: its chat, its files, its desktop, or an app it runs. */
export type PanelTab = {
  key: string;
  label: string;
  /** Stands for the name on a phone, where only the open one shows both. */
  icon?: ReactNode;
  isOpen: boolean;
  open: () => void;
};

/** `close` is set where the panel stands beside the chat, instead of in its place. */
export const PanelContext = createContext<{
  tabs: ReadonlyArray<PanelTab>;
  close: (() => void) | undefined;
}>({ tabs: [], close: undefined });

/** The ways to see an agent, each one press away; nothing where there is only one. */
export function Views({ tabs }: { tabs: ReadonlyArray<PanelTab> }) {
  const row = useRef<HTMLElement>(null);
  const open = tabs.find(({ isOpen }) => isOpen)?.key;
  // The row may have been pushed sideways to reach another.
  useLayoutEffect(() => {
    const around = row.current?.getBoundingClientRect();
    const tab = row.current?.querySelector("[aria-current]")?.getBoundingClientRect();
    if (around !== undefined && tab !== undefined) {
      const before = Math.min(0, tab.left - around.left);
      row.current?.scrollBy({ left: before || Math.max(0, tab.right - around.right) });
    }
  }, [open]);
  return tabs.length < 2 ? null : (
    <nav ref={row} className="tabs" aria-label="Views">
      {tabs.map(({ key, label, icon, isOpen, open: show }) => (
        <button
          key={key}
          type="button"
          aria-label={label}
          aria-current={isOpen ? "page" : undefined}
          onClick={show}
        >
          {icon}
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}

/** The head of a panel, with the other ways to see the agent. */
export function PanelHead({
  title,
  onBack = () => back(placePath()),
  children,
}: {
  title: string;
  onBack?: () => void;
  children?: ReactNode;
}) {
  const { tabs, close } = useContext(PanelContext);
  const isAmongTabs = tabs.length > 1 && tabs.some(({ isOpen }) => isOpen);
  return (
    <header className="bar">
      {close === undefined && (
        <button type="button" className="icon" aria-label="Back" onClick={onBack}>
          <BackIcon />
        </button>
      )}
      {isAmongTabs ? <Views tabs={tabs} /> : <h1>{title}</h1>}
      <div className="tools">
        {children}
        {close !== undefined && (
          <button type="button" className="icon" aria-label="Close" title="Close" onClick={close}>
            <CloseIcon />
          </button>
        )}
      </div>
    </header>
  );
}
