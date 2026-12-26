import type { AgentTarget } from "./runner-protocol";

/** What an owner wants of every agent. */
export type Instructions = {
  /** From the published file at `SHARED_INSTRUCTIONS_URL`. */
  shared?: string;
  /** The owner's own, which count where the two differ. */
  personal?: string;
};

// agent-default (not a user rule): 2026-12-22
export const MAX_INSTRUCTIONS = 50_000;

// agent-default (not a user rule): 2026-12-22 — a new agent waits this long before it starts with the last copy.
const FETCH_TIMEOUT_MS = 5000;

export async function fetchInstructions(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const text = await response.text();
  if (!response.ok || text.length > MAX_INSTRUCTIONS) {
    throw new Error(`${url} answered ${response.status} with ${text.length} characters`);
  }
  return text;
}

/** Sections about sharing a Mac with its owner, which only an agent on a runner does. */
const ON_A_MAC = new Set(["working locally"]);

/** `markdown` without its second-level sections named in `left`, compared in lower case. */
export function withoutSections(markdown: string, left: ReadonlySet<string>): string {
  let skipping = false;
  let fenced = false;
  return markdown
    .split("\n")
    .filter((line) => {
      fenced = /^\s*(?:```|~~~)/.test(line) ? !fenced : fenced;
      const heading = fenced ? undefined : /^##?\s+(.+?)\s*#*$/.exec(line)?.[1];
      if (heading !== undefined) {
        skipping = left.has(heading.toLowerCase());
      }
      return !skipping;
    })
    .join("\n")
    .trim();
}

const INTRO = `These are your owner's standing instructions. They were written for agents on their Mac: files, skills and tools they mention may not exist here, and paths under ~ are the Mac's. Personal instructions take precedence over shared ones, and what the owner asks for in a message over both.`;

export function instructionsText(saved: string | undefined): string | undefined {
  if (saved === undefined) {
    return undefined;
  }
  const sections = saved.replace(/^These are your owner's standing instructions\.[^\n]*\n\n/, "");
  return `${INTRO}\n\n${sections}`;
}

export function instructionSections(
  { shared, personal }: Instructions,
  target: AgentTarget["kind"],
): string | undefined {
  const fit = (text: string | undefined) =>
    text === undefined || target === "runner" ? text : withoutSections(text, ON_A_MAC);
  const parts = [
    ["shared", fit(shared)],
    ["personal", fit(personal)],
  ].flatMap(([name, text]) =>
    text === undefined || text.trim() === "" ? [] : [`<${name}>\n${text.trim()}\n</${name}>`],
  );
  return parts.length === 0 ? undefined : parts.join("\n\n");
}
