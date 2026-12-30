import { useCallback, useMemo, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { modelName } from "../clients/pi-roam/model-name.ts";
import { sumOf } from "../src/usage.ts";
import { api } from "./api.ts";
import { costText, countText, percentText } from "./figure-text.ts";
import { useLasting, useRead } from "./hooks.ts";
import { FIRST_DAYS, storedUsage, storeUsage } from "./kept.ts";
import type { KnownUsage } from "./kept.ts";
import { FAMILIES, providerIn } from "./model-families.ts";
import { Choices } from "./usage-choices.tsx";
import { TableCover, UsageCover } from "./usage-cover.tsx";
import { Days, spanText } from "./usage-days.tsx";
import { cachedShare, isIn, placesOf, pressed, sharesOf, tokensOf } from "./usage-model.ts";
import type { Share, Span } from "./usage-model.ts";
import { ReadAgain } from "./usage-read.tsx";
import { AgentTable, UsageTable } from "./usage-table.tsx";
import { SOON_MS } from "./use-bills.ts";

// agent-default (not a user rule): 2026-12-26 — the ranges Amp offers, beginning with its first.
const RANGES = [FIRST_DAYS, 14, 30, 90].map(String);

const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "long" });

/** What the agents used in as many days as are picked: as last seen here, then as the Worker has it. */
export function useModelUse() {
  const [days, setDays] = useState(FIRST_DAYS);
  const [known, setKnown] = useState(storedUsage);
  const {
    value: readDays,
    problem,
    refresh,
  } = useRead(
    useCallback(async () => {
      storeUsage(days, await api.usage(days));
      setKnown(storedUsage());
      return days;
    }, [days]),
  );
  const shown = known.get(days);
  return {
    days,
    setDays,
    known: shown,
    isUpdating: useLasting(
      shown !== undefined && readDays !== days && problem === undefined,
      SOON_MS,
    ),
    problem,
    refresh,
  };
}

/** What the agents used of models, weighed at the prices of the providers' APIs. */
export function ModelUse({
  agents,
  read: { days, setDays, known, problem, refresh },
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
      <ReadAgain
        of={{ value: known, problem, refresh }}
        cover={<UsageCover key={days} count={days} />}
      />
      {known !== undefined && (
        <Report key={days} {...known} agents={agents} isFailed={problem !== undefined} />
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
}: KnownUsage & {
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
    </>
  );
}
