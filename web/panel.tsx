import { createContext, useContext } from "react";
import type { ReactNode } from "react";
import { back } from "./hooks.ts";
import { BackIcon, CloseIcon } from "./icons.tsx";
import { placePath } from "./places.ts";

/** One way to see an agent: its chat, its files, its desktop, or an app it runs. */
export type PanelTab = { key: string; label: ReactNode; isOpen: boolean; open: () => void };

/** `close` is set where the panel stands beside the chat, instead of in its place. */
export const PanelContext = createContext<{
  tabs: ReadonlyArray<PanelTab>;
  close: (() => void) | undefined;
}>({ tabs: [], close: undefined });

/** The ways to see an agent, each one press away; nothing where there is only one. */
export function Views({ tabs }: { tabs: ReadonlyArray<PanelTab> }) {
  return tabs.length < 2 ? null : (
    <nav className="tabs" aria-label="Views">
      {tabs.map(({ key, label, isOpen, open }) => (
        <button key={key} type="button" aria-current={isOpen ? "page" : undefined} onClick={open}>
          {label}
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
