import { createContext, useContext } from "react";
import type { ReactNode } from "react";
import { backTo } from "./hooks.ts";
import { BackIcon, CloseIcon } from "./icons.tsx";

/** What an agent's work can be seen as beside its chat. */
export type PanelTab = { key: string; label: ReactNode; isOpen: boolean; open: () => void };

/** Set where the panel stands beside the chat, instead of over it. */
export const PanelContext = createContext<
  { tabs: ReadonlyArray<PanelTab>; close: () => void } | undefined
>(undefined);

/** The head of a panel: the way back to the chat it covers, or its tabs when it stands beside the chat. */
export function PanelHead({
  agent,
  title,
  children,
}: {
  agent: string;
  title: string;
  children?: ReactNode;
}) {
  const beside = useContext(PanelContext);
  return beside === undefined ? (
    <header className="bar">
      <button
        type="button"
        className="icon"
        aria-label="Back to the chat"
        onClick={() => backTo(`/a/${agent}`)}
      >
        <BackIcon />
      </button>
      <h1>{title}</h1>
      {children}
    </header>
  ) : (
    <header className="bar">
      <nav className="tabs" aria-label="Its work">
        {beside.tabs.map(({ key, label, isOpen, open }) => (
          <button key={key} type="button" aria-current={isOpen ? "page" : undefined} onClick={open}>
            {label}
          </button>
        ))}
      </nav>
      {children}
      <button
        type="button"
        className="icon"
        aria-label="Close"
        title="Close"
        onClick={beside.close}
      >
        <CloseIcon />
      </button>
    </header>
  );
}
