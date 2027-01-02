import { ANTIGRAVITY_COUNTED_FROM, MISS_CAUSES, sentIn, sumOfMisses } from "../src/cache-misses.ts";
import type { MissCause, MissReport, MissRow, WarmRow } from "../src/cache-misses.ts";
import type { UsageRow } from "../src/usage.ts";
import { Warming } from "./cache-warming.tsx";
import type { WarmProjects } from "./cache-warming.tsx";
import { HitAlerts } from "./cost-settings.tsx";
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
  restarted: "Antigravity CLI restarted",
  other: "Unexplained",
};

const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "long" });
const calendarDay = new Intl.DateTimeFormat("en-CA", { dateStyle: "short" });
const fine = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });

/** With a decimal, as a percent more or less matters here. */
const fineShare = (part: number, whole: number): string =>
  whole === 0 ? "–" : fine.format(part / whole);

/** How much of what providers were sent came from their caches, and what they read again and why. */
export function CacheUse({
  report: { since, alerts, warm },
  missed,
  used,
  warmth,
  period,
  projects,
}: {
  report: MissReport;
  missed: ReadonlyArray<MissRow>;
  /** What the same agents used on the same days. */
  used: ReadonlyArray<UsageRow>;
  warmth: ReadonlyArray<WarmRow>;
  /** Such as "in the last 7 days". */
  period: string;
  projects: WarmProjects | undefined;
}) {
  const first = calendarDay.format(since);
  const renewed = warmth.filter(({ kind }) => kind === "renewed");
  const renewedAt = Map.groupBy(renewed, ({ model }) => providerIn(model));
  const all = sentIn(used, sumOfMisses(renewed).tokens);
  const total = sumOfMisses(missed);
  const causes = MISS_CAUSES.map((cause) => ({
    cause,
    ...sumOfMisses(missed.filter((row) => row.cause === cause)),
  }))
    .filter(({ times }) => times > 0)
    .toSorted((a, b) => b.tokens - a.tokens);
  const missedAt = Map.groupBy(missed, ({ model }) => providerIn(model));
  const providers = [...Map.groupBy(used, ({ model }) => providerIn(model))]
    .flatMap(([provider, own]) => {
      const sent = sentIn(own, sumOfMisses(renewedAt.get(provider) ?? []).tokens);
      const from =
        provider === "antigravity" && ANTIGRAVITY_COUNTED_FROM > first
          ? ANTIGRAVITY_COUNTED_FROM
          : first;
      const counted = own.filter(({ day }) => day >= from);
      const { tokens } = sumOfMisses(missedAt.get(provider) ?? []);
      return sent.tokens === 0
        ? []
        : [{ provider, sent, misses: fineShare(tokens, sentIn(counted).tokens) }];
    })
    .toSorted((a, b) => b.sent.tokens - a.sent.tokens);
  return (
    <>
      <h2>Cache</h2>
      <p className="total">
        <strong>{fineShare(all.cached, all.tokens)}</strong> read from cache
        <span className="quiet">
          {countText(total.tokens)} tokens were sent before but had to be read again,{" "}
          {costText(total.cost)} at API prices. Recorded since {date.format(since)}.
        </span>
      </p>
      {providers.length > 0 && (
        <Figures>
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col" className="cached">
                Sent
              </th>
              <th scope="col">Cache hits</th>
              <th scope="col">Misses</th>
            </tr>
          </thead>
          <tbody>
            {providers.map(({ provider, sent, misses }) => (
              <tr key={provider}>
                <th scope="row">{FAMILIES.get(provider) ?? provider}</th>
                <td className="cached">{countText(sent.tokens)}</td>
                <td>{fineShare(sent.cached, sent.tokens)}</td>
                <td>{misses}</td>
              </tr>
            ))}
          </tbody>
        </Figures>
      )}
      {causes.length > 0 && (
        <Figures>
          <thead>
            <tr>
              <th scope="col">Cause of misses</th>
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
                <td>{percentText(total.tokens === 0 ? undefined : tokens / total.tokens)}</td>
                <td>{costText(cost)}</td>
              </tr>
            ))}
          </tbody>
        </Figures>
      )}
      {/* A report that the device kept from the release before has an amount of dollars in place of the rate. */}
      {Number.isFinite(alerts.below) && <HitAlerts kept={alerts} />}
      {warm !== undefined && (
        <Warming warm={warm} rows={warmth} period={period} projects={projects} />
      )}
    </>
  );
}
