import { useCallback, useMemo, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { modelName } from "../clients/pi-roam/model-name.ts";
import { sumOf } from "../src/usage.ts";
import type { UsageReport } from "../src/usage.ts";
import { api } from "./api.ts";
import { costText, countText, percentText } from "./figure-text.ts";
import { useRead } from "./hooks.ts";
import { FAMILIES, providerIn } from "./model-families.ts";
import { PlansLeft } from "./plan-limits.tsx";
import { Choices } from "./usage-choices.tsx";
import { Days, spanText } from "./usage-days.tsx";
import { cachedShare, isIn, placesOf, pressed, sharesOf, tokensOf } from "./usage-model.ts";
import type { Share, Span } from "./usage-model.ts";
import { ReadAgain } from "./usage-read.tsx";
import { AgentTable, UsageTable } from "./usage-table.tsx";

// agent-default (not a user rule): 2026-12-26 — the ranges Amp offers, beginning with its first.
const RANGES = ["7", "14", "30", "90"];

const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "long" });

/** What is left of each subscription, and what the agents used, weighed at the prices of the providers' APIs. */
export function UsageModels({ agents }: { agents: ReadonlyArray<AgentRow> }) {
  const [range, setRange] = useState("7");
  return (
    <>
      <PlansLeft />
      <Choices
        label="Days"
        options={RANGES.map((days) => ({ value: days, label: `${days}d` }))}
        value={range}
        onChange={setRange}
      />
      <RangeReport key={range} days={Number(range)} agents={agents} />
    </>
  );
}

function RangeReport({ days, agents }: { days: number; agents: ReadonlyArray<AgentRow> }) {
  const read = useRead(useCallback(() => api.usage(days), [days]));
  return (
    <>
      <ReadAgain of={read} />
      {read.value !== undefined && <Report report={read.value} agents={agents} />}
    </>
  );
}

const COLUMNS = [
  { name: "Tokens", className: "cached" },
  { name: "Cached", className: "cached" },
  { name: "Share" },
  { name: "API price" },
];

function Report({ report, agents }: { report: UsageReport; agents: ReadonlyArray<AgentRow> }) {
  const [span, setSpan] = useState<Span>();
  const [project, setProject] = useState<string>();
  const places = useMemo(() => placesOf(agents), [agents]);
  const inProject = useMemo(
    () =>
      project === undefined
        ? report.rows
        : report.rows.filter((row) => places.projectOf(row) === project),
    [report, places, project],
  );
  const rows = useMemo(() => inProject.filter(({ day }) => isIn(span, day)), [inProject, span]);
  const total = sumOf(rows);
  const providers = sharesOf(report.rows, ({ model }) => providerIn(model)).map(({ key }) => ({
    key,
    name: FAMILIES.get(key) ?? key,
  }));
  const isCovered = providers.every(({ key }) => !report.byKey.includes(key));
  const cells = (row: Share) => [
    countText(tokensOf(row)),
    percentText(cachedShare(row)),
    percentText(total.cost === 0 ? undefined : row.cost / total.cost),
    costText(row.cost),
  ];
  return (
    <>
      <p className="total">
        <strong>{countText(tokensOf(total))} tokens</strong>{" "}
        {span === undefined ? `in the last ${report.days.length} days` : spanText(span)}
        {project !== undefined && ` in ${places.projectName(project)}`}
        <span className="quiet">
          {costText(total.cost)} at API prices.
          {isCovered && total.cost > 0 && " Your subscriptions cover it."}
          {tokensOf(total) > 0 && ` ${percentText(cachedShare(total))} read from cache.`}
        </span>
      </p>
      <Days
        days={report.days}
        rows={inProject.map(({ day, model, cost }) => ({ day, cost, part: providerIn(model) }))}
        parts={providers}
        span={span}
        onPress={(day) => setSpan(pressed(span, day))}
      />
      {project !== undefined && (
        <button type="button" className="plain" onClick={() => setProject(undefined)}>
          Show every project
        </button>
      )}
      {rows.length > 0 && (
        <>
          <UsageTable
            title="Model"
            rows={sharesOf(rows, ({ model }) => model)}
            nameOf={modelName}
          />
          <AgentTable
            columns={COLUMNS}
            agents={agents}
            topOf={places.topOf}
            byTop={sharesOf(rows, ({ agentId }) => places.topOf(agentId))}
            byAgent={sharesOf(rows, ({ agentId }) => agentId)}
            cells={cells}
          />
          {project === undefined && (
            <UsageTable
              title="Project"
              rows={sharesOf(rows, places.projectOf)}
              nameOf={(key) => (
                <button type="button" className="link" onClick={() => setProject(key)}>
                  {places.projectName(key)}
                </button>
              )}
            />
          )}
        </>
      )}
      <p className="quiet">Recorded since {date.format(report.since)}.</p>
    </>
  );
}
