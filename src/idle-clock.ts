/** Why a running sandbox was kept up between two looks at it. */
export type Hold = "work" | "turn" | "owner" | "quiet" | "programs" | "busy";

/** Time a sandbox was up with nothing running and no turn of its agent: held only by programs left running, waiting
 * ("programs") or using the CPU by themselves ("busy"). */
export type IdleClock = { at: number; hold: Hold; programs: number; busy: number };

export const idleMs = (clock: IdleClock | undefined): number =>
  clock === undefined ? 0 : clock.programs + clock.busy;

/** The clock after a look at `at` that found the sandbox held for `next`: the time since the last look goes to what
 * held it then. */
export function tick(clock: IdleClock | undefined, at: number, next: Hold): IdleClock {
  if (clock === undefined) {
    return { at, hold: next, programs: 0, busy: 0 };
  }
  const spent = Math.max(0, at - clock.at);
  return {
    at,
    hold: next,
    programs: clock.programs + (clock.hold === "programs" ? spent : 0),
    busy: clock.busy + (clock.hold === "busy" ? spent : 0),
  };
}

export function holdOf(heldBy: string | undefined, isTurn: boolean): Hold {
  if (isTurn) {
    return "turn";
  }
  switch (heldBy) {
    case "programs":
      return "programs";
    case "busy programs":
      return "busy";
    case "owner":
      return "owner";
    case "quiet":
      return "quiet";
    default:
      return "work";
  }
}
