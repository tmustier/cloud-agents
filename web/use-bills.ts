import { useState } from "react";
import { answers, THIS_MONTH } from "./answers.ts";
import { useAnswer, useLasting } from "./hooks.ts";

// agent-default (not a user rule): 2026-12-29 — a read that ends within this delay does not say that it is under way.
export const SOON_MS = 500;

/** A month's bills, this month's unless another is picked. */
export function useBills() {
  const [picked, pick] = useState(THIS_MONTH);
  const [today] = useState(() => new Date().toISOString().slice(0, 7));
  const latest = useAnswer(answers.bills(THIS_MONTH));
  const read = useAnswer(answers.bills(picked));
  const now = latest.value?.month ?? today;
  return {
    month: picked === THIS_MONTH ? now : picked,
    setMonth: (month: string) => pick(month === now ? THIS_MONTH : month),
    months: latest.value?.months ?? [],
    read,
    isUpdating: useLasting(read.isAsked && read.value !== undefined, SOON_MS),
  };
}

export type BillsRead = ReturnType<typeof useBills>;
