import { useMemo, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { modelName } from "../clients/pi-roam/shared/model-name.ts";
import { sumOf } from "../src/usage.ts";
import type { UsageReport } from "../src/usage.ts";
import { answers, FIRST_DAYS } from "./answers.ts";
import { costText, countText, percentText } from "./figure-text.ts";
import { useAnswer, useLasting } from "./hooks.ts";
import { FAMILIES, providerIn } from "./model-families.ts";
import { Choices } from "./usage-choices.tsx";
import { CacheUse } from "./usage-misses.tsx";
import { TableCover, UsageCover } from "./usage-cover.tsx";
import { Days, spanText } from "./usage-days.tsx";
import {
  cachedShare,
  isIn,
  NO_PROJECT,
  placesOf,
  pressed,
  sharesOf,
  tokensOf,
} from "./usage-model.ts";
import type { Share, Span } from "./usage-model.ts";
import { ReadAgain } from "./usage-read.tsx";
import { AgentTable, UsageTable } from "./usage-table.tsx";
import { SOON_MS } from "./use-bills.ts";

// agent-default (not a user rule): 2026-12-26 — the ranges Amp offers, beginning with its first.
const RANGES = [FIRST_DAYS, 14, 30, 90].map(String);

const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "long" });

/** What the agents used in as many days as are picked. */
export function useModelUse() {
  const [days, setDays] = useState(FIRST_DAYS);
  const read = useAnswer(answers.usage(days));
  const isUpdating = useLasting(read.isAsked && read.value !== undefined, SOON_MS);
  return { days, setDays, read, isUpdating };
}

/** What the agents used of models, weighed at the prices of the providers' APIs. */
export function ModelUse({
  agents,
  read: { days, setDays, read },
}: {
  agents: ReadonlyArray<AgentRow>;
  read: ReturnType<typeof useModelUse>;
}) {
  return (
    <>
      <h2>Used by your agents</h2>
      <Choices
        label="Days"
        options={RANGES.map((range) => ({ value: range, label: `${range}d` }))}
        value={String(days)}
        onChange={(range) => setDays(Number(range))}
      />
      <ReadAgain of={read} cover={<UsageCover key={days} count={days} />} />
      {read.value !== undefined && (
        <Report
          key={days}
          report={read.value}
          isWhole={read.isWhole}
          agents={agents}
          isFailed={read.problem !== undefined}
        />
      )}
    </>
  );
}

const COLUMNS = [
  { name: "Tokens", className: "cached" },
  { name: "Cached", className: "cached" },
  { name: "Share" },
  { name: "API price" },
];

const COVERED = ["Share", "API price"];

function Report({
  report,
  isWhole,
  agents,
  isFailed,
}: {
  report: UsageReport;
  /** Whether it says which agent used what. */
  isWhole: boolean;
  agents: ReadonlyArray<AgentRow>;
  /** Whether what is missing could not be read. */
  isFailed: boolean;
}) {
  const [span, setSpan] = useState<Span>();
  const [project, setProject] = useState<string>();
  const places = useMemo(() => placesOf(agents, report.projects), [agents, report.projects]);
  const inProject = useMemo(
    () =>
      project === undefined
        ? report.rows
        : report.rows.filter((row) => places.projectOf(row) === project),
    [report, places, project],
  );
  const rows = useMemo(() => inProject.filter(({ day }) => isIn(span, day)), [inProject, span]);
  const [missed, warmth] = useMemo(() => {
    const isShown = (row: { day: string; agentId: string }) =>
      isIn(span, row.day) && (project === undefined || places.projectOf(row) === project);
    return [
      (report.misses?.rows ?? []).filter(isShown),
      (report.misses?.warm?.rows ?? []).filter(isShown),
    ];
  }, [report, places, project, span]);
  const total = sumOf(rows);
  const period = span === undefined ? `in the last ${report.days.length} days` : spanText(span);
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
        <strong>{countText(tokensOf(total))} tokens</strong> {period}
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
          {isWhole && (
            <AgentTable
              columns={COLUMNS}
              agents={agents}
              topOf={places.topOf}
              byTop={sharesOf(rows, ({ agentId }) => places.topOf(agentId))}
              byAgent={sharesOf(rows, ({ agentId }) => agentId)}
              cells={cells}
            />
          )}
          {!isWhole && !isFailed && (
            <>
              <TableCover title="Agent" columns={COVERED} />
              <TableCover title="Project" columns={COVERED} />
            </>
          )}
          {isWhole && project === undefined && (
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
      {report.misses !== undefined && (
        <CacheUse
          report={report.misses}
          missed={missed}
          used={rows}
          warmth={warmth}
          period={period}
          projects={
            isWhole
              ? {
                  nameOf: (row) => places.projectName(places.projectOf(row)),
                  nameOfNone: places.projectName(NO_PROJECT),
                  only: project === undefined ? undefined : places.projectName(project),
                }
              : undefined
          }
        />
      )}
    </>
  );
}
