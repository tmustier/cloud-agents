import { MISS_CAUSES, sentIn, sumOfMisses } from "../src/cache-misses.ts";
import type { MissCause, MissReport, MissRow, WarmRow } from "../src/cache-misses.ts";
import type { UsageRow } from "../src/usage.ts";
import { HitAlerts, WarmthSetting } from "./cost-settings.tsx";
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

/** With a decimal, as a percent more or less matters here. */
const fineShare = (part: number, whole: number): string =>
  whole === 0 ? "–" : fine.format(part / whole);

/** How much of what providers were sent came from their caches, and what they read again and why. */
export function CacheUse({
  report: { since, alerts, warm },
  missed,
  used,
  warmth,
  projectOf,
}: {
  report: MissReport;
  missed: ReadonlyArray<MissRow>;
  /** What the same agents used on the same days. */
  used: ReadonlyArray<UsageRow>;
  warmth: ReadonlyArray<WarmRow>;
  /** What the project of an agent is called; undefined until it is known which agent used what. */
  projectOf: ((row: WarmRow) => string) | undefined;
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
      // Antigravity's client sends many requests for one answer, so its misses can't be told.
      const counted = provider === "antigravity" ? [] : own.filter(({ day }) => day >= first);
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
          {countText(total.tokens)} tokens were sent before and read again, {costText(total.cost)}{" "}
          at API prices. Such misses are recorded since {date.format(since)}.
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
      {warm !== undefined && <Warmth warm={warm} rows={warmth} projectOf={projectOf} />}
      {/* A report that the device kept from the release before has an amount of dollars in place of the rate. */}
      {Number.isFinite(alerts.below) && <HitAlerts kept={alerts} />}
    </>
  );
}

const warmthOf = (rows: ReadonlyArray<WarmRow>) => ({
  renewed: sumOfMisses(rows.filter(({ kind }) => kind === "renewed")),
  saved: sumOfMisses(rows.filter(({ kind }) => kind === "saved")),
});

/** What renewing the cache of resting agents cost, and what it saved once they went on. */
function Warmth({
  warm,
  rows,
  projectOf,
}: {
  warm: NonNullable<MissReport["warm"]>;
  rows: ReadonlyArray<WarmRow>;
  projectOf: ((row: WarmRow) => string) | undefined;
}) {
  const { renewed, saved } = warmthOf(rows);
  const projects =
    projectOf === undefined
      ? []
      : [...Map.groupBy(rows, projectOf)]
          .map(([name, own]) => ({ name, ...warmthOf(own) }))
          .toSorted((a, b) => b.renewed.cost - a.renewed.cost);
  return (
    <>
      <h3>Kept warm</h3>
      <p>
        {renewed.times === 0
          ? "No cache was renewed in this time."
          : `Renewing Claude’s cache ${countText(renewed.times)} times cost ${costText(renewed.cost)} at API prices. Agents that went on saved ${costText(saved.cost)}.`}
      </p>
      {projects.length > 0 && (
        <Figures>
          <thead>
            <tr>
              <th scope="col">Project</th>
              <th scope="col" className="cached">
                Renewals
              </th>
              <th scope="col" className="cached">
                Went on
              </th>
              <th scope="col">Cost</th>
              <th scope="col">Saved</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((one) => (
              <tr key={one.name}>
                <th scope="row">{one.name}</th>
                <td className="cached">{countText(one.renewed.times)}</td>
                <td className="cached">{countText(one.saved.times)}</td>
                <td>{costText(one.renewed.cost)}</td>
                <td>{costText(one.saved.cost)}</td>
              </tr>
            ))}
          </tbody>
        </Figures>
      )}
      <WarmthSetting isOn={warm.isOn} rules={warm.rules} />
    </>
  );
}
