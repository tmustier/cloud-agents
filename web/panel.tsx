import { createContext, useContext, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { back } from "./hooks.ts";
import { BackIcon, CloseIcon } from "./icons.tsx";
import { placePath } from "./places.ts";

export type PanelTab = {
  key: string;
  label: string;
  icon?: ReactNode;
  isOpen: boolean;
  open: () => void;
};

export const PanelContext = createContext<{
  tabs: ReadonlyArray<PanelTab>;
  close: (() => void) | undefined;
}>({ tabs: [], close: undefined });

export function Views({ tabs }: { tabs: ReadonlyArray<PanelTab> }) {
  const row = useRef<HTMLElement>(null);
  const open = tabs.find(({ isOpen }) => isOpen)?.key;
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
