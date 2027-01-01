import { MISS_CAUSES, sumOfMisses } from "../src/cache-misses.ts";
import type { MissCause, MissReport, MissRow } from "../src/cache-misses.ts";
import { sumOf } from "../src/usage.ts";
import type { UsageRow } from "../src/usage.ts";
import { MissAlerts } from "./cost-settings.tsx";
import { costText, countText, percentText } from "./figure-text.ts";
import { FAMILIES, providerIn } from "./model-families.ts";
import { Figures } from "./usage-table.tsx";

const CAUSES: Record<MissCause, string> = {
  expired: "Cache expired in a pause",
  compaction: "Chat compacted",
  pictures: "Old pictures left out",
  instructions: "Instructions changed",
  tools: "Tools changed",
  model: "Model or thinking changed",
  other: "Unexplained",
};

const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "long" });
const calendarDay = new Intl.DateTimeFormat("en-CA", { dateStyle: "short" });

const fine = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });

/** Mostly a few percent, so with a decimal. */
const sentShare = (part: number, whole: number): string =>
  whole === 0 ? "–" : fine.format(part / whole);

const shareOf = (part: number, whole: number): string =>
  percentText(whole === 0 ? undefined : part / whole);

/** What the providers read again at the full price, as their caches no longer had it, and why. */
export function Misses({
  report: { since, alerts },
  missed,
  used,
}: {
  report: MissReport;
  missed: ReadonlyArray<MissRow>;
  /** What the same agents used on the same days. */
  used: ReadonlyArray<UsageRow>;
}) {
  const first = calendarDay.format(since);
  const sent = Map.groupBy(
    used.filter(({ day }) => day >= first),
    ({ model }) => providerIn(model),
  );
  const sentTo = (provider: string): number => {
    const { input, cacheRead, cacheWrite } = sumOf(sent.get(provider) ?? []);
    return input + cacheRead + cacheWrite;
  };
  const total = sumOfMisses(missed);
  const causes = MISS_CAUSES.map((cause) => ({
    cause,
    ...sumOfMisses(missed.filter((row) => row.cause === cause)),
  }))
    .filter(({ times }) => times > 0)
    .toSorted((a, b) => b.cost - a.cost);
  const providers = [...Map.groupBy(missed, ({ model }) => providerIn(model))]
    .map(([provider, own]) => ({ provider, ...sumOfMisses(own) }))
    .toSorted((a, b) => b.cost - a.cost);
  return (
    <>
      <h2>Cache misses</h2>
      <p className="total">
        <strong>{countText(total.tokens)} tokens</strong> read again at full price
        <span className="quiet">
          {costText(total.cost)} at API prices. Recorded since {date.format(since)}.
        </span>
      </p>
      {causes.length > 0 && (
        <>
          <Figures>
            <thead>
              <tr>
                <th scope="col">Cause</th>
                <th scope="col" className="cached">
                  Times
                </th>
                <th scope="col" className="cached">
                  Tokens
                </th>
                <th scope="col">Share</th>
                <th scope="col">API price</th>
              </tr>
            </thead>
            <tbody>
              {causes.map(({ cause, times, tokens, cost }) => (
                <tr key={cause}>
                  <th scope="row">{CAUSES[cause]}</th>
                  <td className="cached">{countText(times)}</td>
                  <td className="cached">{countText(tokens)}</td>
                  <td>{shareOf(cost, total.cost)}</td>
                  <td>{costText(cost)}</td>
                </tr>
              ))}
            </tbody>
          </Figures>
          <Figures>
            <thead>
              <tr>
                <th scope="col">Provider</th>
                <th scope="col" className="cached">
                  Tokens
                </th>
                <th scope="col">Of all sent</th>
                <th scope="col">API price</th>
              </tr>
            </thead>
            <tbody>
              {providers.map(({ provider, tokens, cost }) => (
                <tr key={provider}>
                  <th scope="row">{FAMILIES.get(provider) ?? provider}</th>
                  <td className="cached">{countText(tokens)}</td>
                  <td>{sentShare(tokens, sentTo(provider))}</td>
                  <td>{costText(cost)}</td>
                </tr>
              ))}
            </tbody>
          </Figures>
        </>
      )}
      <MissAlerts kept={alerts} />
    </>
  );
}
