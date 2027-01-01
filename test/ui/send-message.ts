import { openInChrome } from "../chrome.ts";
import { fc } from "../property.ts";

const message = fc.record({
  // agent-default (not a user rule): 2027-01-01 — a phone to an iPhone Duo, and from before the suggested replies have closed until after they are gone.
  width: fc.integer({ min: 360, max: 669 }),
  held: fc.integer({ min: 50, max: 450 }),
  words: fc.constantFrom(
    "café 🦦",
    "Thanks!\n\nAnd the legend?",
    "One more line to read. ".repeat(12),
  ),
});

/** Runs inside Chrome, in a chat at its end whose agent offers to be archived. */
async function send({ held, words }: typeof message extends fc.Arbitrary<infer T> ? T : never) {
  const next = requestAnimationFrame.bind(window);
  const frame = () => new Promise(next);
  const main = document;
  const find = (selector: string) => main.querySelector<HTMLElement>(`.agent ${selector}`);
  const until = async (what: string, test: () => boolean) => {
    // agent-default (not a user rule): 2027-01-01 — the preview answers after three seconds.
    for (const end = performance.now() + 8000; !test();) {
      if (performance.now() > end) {
        throw new Error(`Still waiting for ${what}`);
      }
      await frame();
    }
  };
  const isAtRest = () =>
    find(".rows")
      ?.getAnimations({ subtree: true })
      .every(({ effect }) => {
        return effect?.getComputedTiming().iterations === Infinity;
      }) === true;
  const offered = () => find(".next-wrap[data-open]")?.innerText.trim() ?? "";
  await until("Archive", () => offered() === "Archive" && isAtRest());

  const ask = window.fetch;
  window.fetch = async (input, init) => {
    const path = String(input);
    // The list hears of an answer after its chat does.
    if (path.startsWith("/api/list") || (init?.method === "POST" && path.endsWith("/messages"))) {
      await new Promise((resolve) => {
        setTimeout(resolve, held);
      });
    }
    return ask(input, init);
  };
  const box = find(".box [role=textbox]");
  box?.focus();
  document.execCommand("insertText", false, words);
  await frame();
  await until("the replies to close", () => find(".next-wrap")?.clientHeight === 0 && isAtRest());
  const answer = find("#m72-0");
  if (answer === null) {
    throw new Error("The last answer is missing");
  }
  find(".box .send")?.click();
  await until("the message", () => find(".said[data-leaving]") !== null);
  await frame();

  const falls: Array<string> = [];
  let top = Number.POSITIVE_INFINITY;
  const isAnswered = () => find("[id^=m74]") !== null;
  await until("the answer", () => {
    const now = answer.getBoundingClientRect().top;
    // What is scrolled to is whole pixels, and heights are not.
    if (!isAnswered() && now > top + 1.5) {
      falls.push(`${Math.round(top)} to ${Math.round(now)} px`);
    }
    top = now;
    return isAnswered();
  });
  const offers = new Set<string>();
  await until("the replies", () => {
    offers.add(offered());
    return offered().startsWith("Yes") && isAtRest();
  });
  return { falls, offers: [...offers].filter((one) => one !== "") };
}

/** A chat at its end only goes up as a message leaves, arrives and is worked on, and offers nothing it takes back. */
export async function sendMessage(url: string, seed: number): Promise<string> {
  const [sample] = await fc.sample(message, { seed, numRuns: 1 });
  if (sample === undefined) {
    throw new Error("No message to send");
  }
  const page = await openInChrome(
    `${url}/a/merged`,
    { width: sample.width, height: 874 },
    "",
    false,
  );
  try {
    // A finger has no hover, and the page then leaves out when a message was sent.
    await page.enableTouch();
    await page.reload();
    const { value } = await page.run(`(${send.toString()})(${JSON.stringify(sample)})`);
    const seen = JSON.stringify(value);
    if (!/^\{"falls":\[\],"offers":\["Yes[^"]*"\]\}$/.test(seen)) {
      throw new Error(`With ${JSON.stringify(sample)} the chat fell, or offered more: ${seen}`);
    }
    return `Sent a message at ${sample.width} px, held for ${sample.held} ms`;
  } finally {
    await page.close();
  }
}
