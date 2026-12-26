/** Whether a fold is open, and which message a link last asked it to show. */
export type Reveal = { open: boolean; target: string | undefined };

/** A link opens the fold that holds its message, also when an earlier one had opened it and it was closed since. */
export function revealed(now: Reveal, target: string | undefined): Reveal {
  return target === now.target ? now : { open: now.open || target !== undefined, target };
}
