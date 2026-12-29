import { createContext, useContext, useEffect, useId, useSyncExternalStore } from "react";
import type { Command } from "./suggestions.tsx";

const NONE: ReadonlyArray<Command> = [];

const offers = new Map<string, ReadonlyArray<Command>>();
let offered = NONE;
const listeners = new Set<() => void>();

function offer(by: string, commands: ReadonlyArray<Command>): void {
  if (commands.length === 0) {
    offers.delete(by);
  } else {
    offers.set(by, commands);
  }
  offered = [...offers.values()].flat();
  for (const listener of listeners) {
    listener();
  }
}

export const offeredNow = (): ReadonlyArray<Command> => offered;

/** Whether what a part of the page offers counts; not while something lies over that part. */
export const OffersContext = createContext(true);

/** Lets the palette and the shortcuts run `commands` while the part of the page that offers them shows. */
export function useOffered(commands: ReadonlyArray<Command>): void {
  const by = useId();
  const counts = useContext(OffersContext);
  useEffect(() => offer(by, counts ? commands : NONE), [by, commands, counts]);
  useEffect(() => () => offer(by, NONE), [by]);
}

export function useOffers(): ReadonlyArray<Command> {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, offeredNow);
}
