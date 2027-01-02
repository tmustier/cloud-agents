import type { SaidPage, SaidRow } from "../src/search-rank.ts";
import type { SaidAnswer, SaidAsk } from "./said-protocol.ts";
import { SaidStore } from "./said-store.ts";
import { buildSegment, mergeSegments, segmentBuffers } from "./said-texts.ts";

// agent-default (not a user rule): 2027-01-02 — compact stored binary segments once this many accumulate so queries stay O(1) segments.
const COMPACT_SEGMENTS = 6;

/** The page names its worker after the owner whose threads it is for. */
const store = SaidStore.open(self.name);

/** Decodes either legacy `SaidPage` (`said: SaidRow[]`) or compact dictionary-encoded `SaidPage` (`agents: string[]`, `rows`). */
function decodePage(raw: string) {
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- The text is what the Worker's typed handler just made.
  const parsed: SaidPage & {
    agents?: Array<string>;
    rows?: Array<readonly [number, number, number, number | null, number, string]>;
  } = JSON.parse(raw);
  if (parsed.agents !== undefined && parsed.rows !== undefined) {
    const { agents, rows: compact } = parsed;
    const rows: Array<SaidRow> = [];
    for (const r of compact) {
      rows.push([r[0], agents[r[1]] ?? "", r[2], r[3], r[4], r[5]]);
    }
    return { rows, more: parsed.more };
  }
  return { rows: parsed.said, more: parsed.more };
}

async function handle(ask: SaidAsk): Promise<{ answer: SaidAnswer; transfer: Array<ArrayBuffer> }> {
  const db = await store;
  switch (ask.kind) {
    case "boot": {
      const { segments, through } = await db.all();
      const transfer = segments.flatMap(segmentBuffers);
      return { answer: { kind: "snapshot", segments, through }, transfer };
    }
    case "through":
      return { answer: { kind: "through", through: await db.through() }, transfer: [] };
    case "add": {
      const { rows, more } = decodePage(ask.page);
      const through = rows.at(-1)?.[0];
      if (through === undefined) {
        return {
          answer: { kind: "delta", segment: undefined, through: ask.after, more: false },
          transfer: [],
        };
      }
      const segment = buildSegment(rows);
      const segmentCount = await db.add(ask.after, through, segment);
      if ((!more && segmentCount > 1) || segmentCount >= COMPACT_SEGMENTS) {
        const all = await db.all();
        if (all.through === through && all.segments.length > 1) {
          const compacted = mergeSegments(all.segments);
          if (await db.replace(through, compacted)) {
            return {
              answer: { kind: "delta", segment: undefined, compacted, through, more },
              transfer: segmentBuffers(compacted),
            };
          }
        }
      }
      return {
        answer: { kind: "delta", segment, through, more },
        transfer: segmentBuffers(segment),
      };
    }
  }
}

let before = Promise.resolve();
addEventListener("message", ({ data }: MessageEvent<SaidAsk>) => {
  before = before.then(async () => {
    try {
      const { answer, transfer } = await handle(data);
      postMessage(answer, { transfer });
    } catch (error) {
      postMessage({ kind: "failed", why: String(error) } satisfies SaidAnswer);
    }
  });
});
