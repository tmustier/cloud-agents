import { useCallback, useState } from "react";
import type { Bills } from "../src/bills.ts";
import { api } from "./api.ts";
import { useLasting, useRead } from "./hooks.ts";
import { storeBills, storedBills } from "./kept.ts";
import { isReadOnce } from "./usage-model.ts";

// agent-default (not a user rule): 2026-12-29 — a read that ends within this delay does not say that it is under way.
export const SOON_MS = 500;

/** A month's bills: as last seen here, then as the Worker has them, then with what Cloudflare and GitHub add by now. */
export function useBills() {
  const [picked, pick] = useState<string>();
  const [current, setCurrent] = useState(() => new Date().toISOString().slice(0, 7));
  const [known, setKnown] = useState(storedBills);
  const [reading, setReading] = useState<symbol>();
  const { problem, refresh } = useRead(
    useCallback(async () => {
      const note = (bills: Bills) => {
        storeBills(bills);
        setKnown(storedBills());
        if (picked === undefined) {
          setCurrent(bills.month);
        }
      };
      const mine = Symbol(picked);
      setReading(mine);
      try {
        const kept = await api.billsKept(picked);
        if (isReadOnce(kept) || kept.isOld !== true) {
          note(kept);
        }
        if (kept.isOld === true) {
          note(await api.bills(picked));
        }
      } finally {
        setReading((now) => (now === mine ? undefined : now));
      }
    }, [picked]),
  );
  const month = picked ?? current;
  const shown = known.get(month);
  const months = shown?.bills.months ?? [...known.values()].at(-1)?.bills.months ?? [];
  return {
    month,
    setMonth: pick,
    months,
    known: shown,
    isUpdating: useLasting(reading !== undefined && shown !== undefined, SOON_MS),
    problem,
    refresh,
  };
}

export type BillsRead = ReturnType<typeof useBills>;
