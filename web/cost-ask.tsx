import { Button } from "@earendil-works/elanor-react";
import { newerDraft, storedDraft, storeDraft } from "./draft.ts";
import { costText } from "./figure-text.ts";
import { go } from "./hooks.ts";

type Asked = {
  /** What is on screen, such as "D1 databases"; undefined for all of it. */
  what: string | undefined;
  /** When, such as "in December so far". */
  when: string;
  cost: number;
};

const ASKS: ReadonlyArray<{
  label: string;
  text: (of: Required<Asked> & { what: string }) => string;
}> = [
  {
    label: "Explain",
    text: ({ what, when, cost }) =>
      `Find out what made ${what} cost ${costText(cost)} ${when}. Break it down until you reach the agent, job, database or commit behind it. Tell me the cause, what it comes to in a month, and what would fix it.`,
  },
  {
    label: "Test ideas",
    text: ({ what, when, cost }) =>
      `Work out what we could change to pay less for ${what}, and test each idea on what already happened: ${costText(cost)} ${when}. Replay the recorded usage with the change, then show me what it would have cost and what would have got worse, such as a longer wait. Show me the comparison before you change anything.`,
  },
  {
    label: "Cut it",
    text: ({ what, when, cost }) =>
      `Cut what we pay for ${what}: ${costText(cost)} ${when}. Make the changes that only remove waste, and check afterwards that the cost fell. Bring me the ones with a trade-off, with what each would save in a month.`,
  },
];

const SOURCE = (): string =>
  `The figures are from my Cost page, ${location.origin}/cost. src/cloudflare-costs.ts and src/github-costs.ts in cloud-agents show where they come from.`;

/** Opens New agent with `text` in its box, after what is there already. */
export async function askInNew(text: string): Promise<void> {
  // What this tab holds may have been sent from another device since. Without a connection, it is all there is.
  await newerDraft("new").catch(() => undefined);
  const written = storedDraft("new");
  if (!written.some((part) => typeof part === "string" && part.includes(text))) {
    storeDraft("new", written.length === 0 ? [text] : [...written, `\n\n${text}`]);
  }
  go("/new");
}

/** Starts a thread about the cost on screen: the question is written, to change and send as any other. */
export function CostAsk({ what, when, cost }: Asked) {
  return (
    <section className="cost-ask" aria-label="Ask an agent">
      <p className="quiet">
        {what === undefined ? "Ask an agent about this" : `Ask an agent about ${what} ${when}`}
      </p>
      <div className="does">
        {ASKS.map(({ label, text }) => (
          <Button
            key={label}
            hierarchy="secondary"
            onClick={() =>
              void askInNew(
                `${text({ what: what ?? "our cloud and API use", when, cost })}\n\n${SOURCE()}`,
              )
            }
          >
            {label}
          </Button>
        ))}
      </div>
    </section>
  );
}
