export type Reveal = { open: boolean; target: string | undefined };

export function revealed(now: Reveal, target: string | undefined): Reveal {
  return target === now.target ? now : { open: now.open || target !== undefined, target };
}
