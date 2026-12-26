import { useEffect, useSyncExternalStore } from "react";
import type { Command } from "./suggestions.tsx";

const NONE: ReadonlyArray<Command> = [];

let offered = NONE;
const listeners = new Set<() => void>();

function offer(commands: ReadonlyArray<Command>): void {
  offered = commands;
  for (const listener of listeners) {
    listener();
  }
}

export const offeredNow = (): ReadonlyArray<Command> => offered;

/** Lets the palette and the shortcuts run `commands` while the screen that offers them shows. */
export function useOffered(commands: ReadonlyArray<Command>): void {
  useEffect(() => offer(commands), [commands]);
  useEffect(() => () => offer(NONE), []);
}

export function useOffers(): ReadonlyArray<Command> {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, offeredNow);
}
