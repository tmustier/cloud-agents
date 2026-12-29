import { useState } from "react";

/** Retains the last defined `value` while `keep` stays true so an exiting view keeps its content. */
export function useRetained<T>(value: T | undefined, keep: boolean): T | undefined {
  const [kept, setKept] = useState(value);
  const next = value ?? (keep ? kept : undefined);
  if (next !== kept) {
    setKept(next);
  }
  return next;
}
