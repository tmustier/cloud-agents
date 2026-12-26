import { SegmentedControl } from "@earendil-works/elanor-react";
import { useCallback, useMemo, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { modelName } from "../clients/pi-roam/model-name.ts";
import { NO_USAGE, sumOf } from "../src/usage.ts";
import type { ModelUsage, UsageReport } from "../src/usage.ts";
import { api } from "./api.ts";
import { ClaudeLimit } from "./claude-limit.tsx";
import { costText, countText, dayText, percentText } from "./figure-text.ts";
import { back, go, useRead } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import { amountOf, cachedShare, sharesOf, tokensOf } from "./usage-model.ts";
import type { Measure } from "./usage-model.ts";
import { UsageTable } from "./usage-table.tsx";

// agent-default (not a user rule): 2026-12-26 — the ranges Amp offers, beginning with its first.
const RANGES = ["7", "14", "30", "90"];
const MEASURES: ReadonlyArray<{ measure: Measure; label: string }> = [
  { measure: "cost", label: "Cost" },
  { measure: "tokens", label: "Tokens" },
];
// agent-default (not a user rule): 2026-12-26 — agents listed before "Show all".
const DEAREST = 10;

const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "long" });

const amountText = (usage: ModelUsage, measure: Measure): string =>
  measure === "cost" ? costText(usage.cost) : `${countText(tokensOf(usage))} tokens`;

/** What all agents used, by day, model and agent. */
export function Usage({ agents }: { agents: ReadonlyArray<AgentRow> }) {
  const [range, setRange] = useState("7");
  const [measure, setMeasure] = useState<Measure>("cost");
  const { value: report, problem } = useRead(useCallback(() => api.usage(Number(range)), [range]));
  return (
    <section className="chat" aria-label="Usage">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="All agents"
          onClick={() => back("/")}
        >
          <BackIcon />
        </button>
        <h1>Usage</h1>
      </header>
      <div className="scroll">
        <div className="rows usage">
          <div className="choices">
            <Choices
              label="Shown"
              options={MEASURES.map((one) => ({ value: one.measure, label: one.label }))}
              value={measure}
              onChange={(next) => setMeasure(next === "tokens" ? "tokens" : "cost")}
            />
            <Choices
              label="Days"
              options={RANGES.map((days) => ({ value: days, label: `${days}d` }))}
              value={range}
              onChange={setRange}
            />
          </div>
          <Notice problem={problem} />
          {report === undefined && problem === undefined && <p className="quiet">Loading…</p>}
          {report !== undefined && (
            <Report key={report.days.length} report={report} measure={measure} agents={agents} />
          )}
        </div>
      </div>
    </section>
  );
}

function Choices({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <SegmentedControl.Root
      aria-label={label}
      value={[value]}
      onValueChange={([next]) => {
        if (next !== undefined) {
          onChange(next);
        }
      }}
    >
      {options.map((option) => (
        <SegmentedControl.Item key={option.value} value={option.value}>
          {option.label}
        </SegmentedControl.Item>
      ))}
    </SegmentedControl.Root>
  );
}

function Report({
  report,
  measure,
  agents,
}: {
  report: UsageReport;
  measure: Measure;
  agents: ReadonlyArray<AgentRow>;
}) {
  const [picked, setPicked] = useState<string>();
  const [isWhole, setWhole] = useState(false);
  const rows = useMemo(
    () => (picked === undefined ? report.rows : report.rows.filter(({ day }) => day === picked)),
    [report, picked],
  );
  const total = sumOf(rows);
  const byAgent = sharesOf(rows, ({ agentId }) => agentId, measure);
  const names = new Map(agents.map(({ id, name }) => [id, name]));
  return (
    <>
      <p className="total">
        <strong>{amountText(total, measure)}</strong>{" "}
        {picked === undefined ? `in the last ${report.days.length} days` : `on ${dayText(picked)}`}
        <span className="quiet">
          {measure === "cost" ? `${countText(tokensOf(total))} tokens` : costText(total.cost)}
          {tokensOf(total) > 0 && `, ${percentText(cachedShare(total))} read from cache`}
        </span>
      </p>
      <Days report={report} measure={measure} picked={picked} onPick={setPicked} />
      {rows.length > 0 && (
        <>
          <UsageTable
            title="Model"
            rows={sharesOf(rows, ({ model }) => model, measure)}
            nameOf={modelName}
          />
          <UsageTable
            title="Agent"
            rows={isWhole ? byAgent : byAgent.slice(0, DEAREST)}
            nameOf={(id) => (
              <a
                href={`/a/${id}`}
                onClick={(event) => {
                  if (!event.metaKey && !event.ctrlKey) {
                    event.preventDefault();
                    go(`/a/${id}`);
                  }
                }}
              >
                {names.get(id) ?? id}
              </a>
            )}
          />
          {!isWhole && byAgent.length > DEAREST && (
            <button type="button" className="plain" onClick={() => setWhole(true)}>
              Show all {byAgent.length} agents
            </button>
          )}
        </>
      )}
      <ClaudeLimit />
      <p className="quiet">
        Recorded since {date.format(report.since)}. Costs are at list price, which a subscription
        doesn’t charge.
      </p>
    </>
  );
}

/** A column for each day; pressing one shows that day alone, pressing it again all of them. */
function Days({
  report,
  measure,
  picked,
  onPick,
}: {
  report: UsageReport;
  measure: Measure;
  picked: string | undefined;
  onPick: (day: string | undefined) => void;
}) {
  const used = new Map(
    sharesOf(report.rows, ({ day }) => day, measure).map((one) => [one.key, one]),
  );
  const most = Math.max(...[...used.values()].map((one) => amountOf(one, measure)), 0);
  return (
    <div>
      <div className="days" role="group" aria-label="By day">
        {report.days.map((day) => {
          const usage = used.get(day) ?? NO_USAGE;
          const label = `${dayText(day)}: ${amountText(usage, measure)}`;
          return (
            <button
              key={day}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={day === picked}
              onClick={() => onPick(day === picked ? undefined : day)}
            >
              <span
                className="column"
                style={{
                  blockSize: `${most === 0 ? 0 : (amountOf(usage, measure) / most) * 100}%`,
                }}
              />
            </button>
          );
        })}
      </div>
      <div className="ends quiet">
        <span>{dayText(report.days[0] ?? "")}</span>
        <span>Today</span>
      </div>
    </div>
  );
}
