import type { Found } from "../src/said.ts";
import type { SaidPage } from "../src/search-rank.ts";
import type { SaidAnswer, SaidAsk, SaidThrough } from "./said-protocol.ts";
import { SaidStore } from "./said-store.ts";
import { lettersOf, SaidTexts } from "./said-texts.ts";

/** The page names its worker after the owner whose threads it is for. */
const store = SaidStore.open(self.name);
let loaded: { texts: SaidTexts; through: number | undefined } | undefined;

async function load() {
  if (loaded === undefined) {
    const texts = new SaidTexts();
    const { parts, through } = await (await store).all();
    for (const { rows, letters } of parts) {
      texts.add(rows, letters);
    }
    loaded = { texts, through };
  }
  return loaded;
}

async function add(after: number | undefined, page: string): Promise<SaidThrough> {
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- The text is what the Worker's typed handler just made.
  const { said, more }: SaidPage = JSON.parse(page);
  const rows = said.map(
    ([id, agentId, entry, part, at, text]) =>
      [id, agentId, entry, part, at, text.normalize("NFC")] as const,
  );
  const through = rows.at(-1)?.[0];
  if (through === undefined) {
    return { through: after, more: false };
  }
  const letters = rows.map(([, , , , , text]) => lettersOf(text));
  if (loaded?.through === after) {
    loaded?.texts.add(rows, letters);
    loaded &&= { ...loaded, through };
  }
  const chars = rows.reduce((sum, [, , , , , text]) => sum + text.length, 0);
  await (await store).add(after, through, { rows, letters, chars });
  return { through, more };
}

async function valueOf(ask: SaidAsk): Promise<SaidThrough | Array<Found> | undefined> {
  switch (ask.kind) {
    case "through":
      return { through: loaded ? loaded.through : await (await store).through(), more: true };
    case "load":
      await load();
      return undefined;
    case "add":
      return add(ask.after, ask.page);
    case "search":
      return (await load()).texts.search(ask.query);
  }
}

let before = Promise.resolve();
addEventListener("message", ({ data }: MessageEvent<SaidAsk>) => {
  before = before.then(async () => {
    let answer: SaidAnswer;
    try {
      answer = { kind: "done", value: await valueOf(data) };
    } catch (error) {
      answer = { kind: "failed", why: String(error) };
    }
    postMessage(answer);
  });
});
