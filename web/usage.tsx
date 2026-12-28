import { SegmentedControl } from "@earendil-works/elanor-react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { modelName } from "../clients/pi-roam/model-name.ts";
import type { CloudflareCosts, CloudflareProduct } from "../src/cloudflare-costs.ts";
import { NO_USAGE, sumOf } from "../src/usage.ts";
import type { ModelUsage, UsageReport } from "../src/usage.ts";
import { Loading } from "./cloud.tsx";
import { ago } from "./agent-list.tsx";
import { api } from "./api.ts";
import { PlansLeft } from "./plan-limits.tsx";
import { costText, countText, dayText, percentText } from "./figure-text.ts";
import { back, go, useRead } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import {
  ACCOUNT,
  amountOf,
  cachedShare,
  NO_PROJECT,
  placesOf,
  pressed,
  sharesOf,
  spendsOf,
  tokensOf,
} from "./usage-model.ts";
import type { Measure, Spend } from "./usage-model.ts";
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

const PRODUCTS: Record<CloudflareProduct, string> = {
  sandboxes: "Agents' sandboxes",
  durableObjects: "Durable Objects",
  workers: "Workers",
  jobs: "Jobs' containers",
  containers: "Other containers",
  r2: "R2 storage",
  d1: "D1 databases",
  builds: "Workers Builds",
};

type Span = { from: string; to: string };

const spanText = ({ from, to }: Span): string =>
  from === to ? `on ${dayText(from)}` : `from ${dayText(from)} to ${dayText(to)}`;

const amountText = (usage: ModelUsage, measure: Measure): string =>
  measure === "cost" ? costText(usage.cost) : `${countText(tokensOf(usage))} tokens`;

/** What all agents used, by day, model and agent. */
export function Usage({ agents }: { agents: ReadonlyArray<AgentRow> }) {
  const [range, setRange] = useState("7");
  const [measure, setMeasure] = useState<Measure>("cost");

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
        <h1 className="shown">Usage</h1>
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
          <RangeReport key={range} days={Number(range)} agents={agents} measure={measure} />
        </div>
      </div>
    </section>
  );
}

function RangeReport({
  days,
  agents,
  measure,
}: {
  days: number;
  agents: ReadonlyArray<AgentRow>;
  measure: Measure;
}) {
  const { value: report, problem, refresh } = useRead(useCallback(() => api.usage(days), [days]));
  return (
    <>
      <Notice problem={problem} />
      {problem !== undefined && (
        <button type="button" className="plain" onClick={() => void refresh()}>
          Try again
        </button>
      )}
      {report === undefined && problem === undefined && <Loading />}
      {report !== undefined && <Report report={report} measure={measure} agents={agents} />}
    </>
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
  const [span, setSpan] = useState<Span>();
  const [project, setProject] = useState<string>();
  const [isWhole, setWhole] = useState(false);
  const places = useMemo(() => placesOf(agents), [agents]);
  const all = useMemo(() => spendsOf(report), [report]);
  const inProject = useMemo(
    () => (project === undefined ? all : all.filter((row) => places.projectOf(row) === project)),
    [all, places, project],
  );
  const rows = useMemo(
    () =>
      span === undefined
        ? inProject
        : inProject.filter(({ day }) => day >= span.from && day <= span.to),
    [inProject, span],
  );
  const total = sumOf(rows);
  const models = rows.filter((row) => row.model !== undefined);
  const cloudflare = rows.filter((row) => row.product !== undefined);
  const spentOnModels = sumOf(models).cost;
  const byAgent = sharesOf(
    rows.filter((row) => row.agentId !== undefined),
    ({ agentId = "" }) => places.topOf(agentId),
    measure,
  );
  const started = useMemo(
    () => Map.groupBy(agents, ({ id }) => places.topOf(id)),
    [agents, places],
  );
  const names = new Map(agents.map(({ id, name }) => [id, name]));
  const period = span === undefined ? `in the last ${report.days.length} days` : spanText(span);
  return (
    <>
      <p className="total">
        <strong>{amountText(total, measure)}</strong> {period}
        {project !== undefined && ` in ${projectName(project, places.nameOf)}`}
        <span className="quiet">
          {report.cloudflare !== undefined && (
            <>
              {costText(spentOnModels)} on models,{" "}
              {measure === "cost" && <span className="swatch" />}
              {costText(total.cost - spentOnModels)} on Cloudflare.{" "}
            </>
          )}
          {measure === "cost" ? `${countText(tokensOf(total))} tokens` : costText(total.cost)}
          {tokensOf(total) > 0 && `, ${percentText(cachedShare(total))} read from cache`}
        </span>
      </p>
      <Days
        days={report.days}
        rows={inProject}
        measure={measure}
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
          {project === undefined && (
            <UsageTable
              title="Project"
              rows={sharesOf(rows, (row) => places.projectOf(row), measure)}
              nameOf={(key) => (
                <button type="button" className="link" onClick={() => setProject(key)}>
                  {projectName(key, places.nameOf)}
                </button>
              )}
            />
          )}
          {models.length > 0 && (
            <UsageTable
              title="Model"
              rows={sharesOf(models, ({ model = "" }) => model, measure)}
              nameOf={modelName}
            />
          )}
          {cloudflare.length > 0 && <CloudflareTable rows={cloudflare} />}
          <UsageTable
            title="Agent"
            rows={isWhole ? byAgent : byAgent.slice(0, DEAREST)}
            nameOf={(id) => (
              <>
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
                {startedText((started.get(id)?.length ?? 1) - 1)}
              </>
            )}
          />
          {!isWhole && byAgent.length > DEAREST && (
            <button type="button" className="plain" onClick={() => setWhole(true)}>
              Show all {byAgent.length} agents
            </button>
          )}
        </>
      )}
      <PlansLeft />
      <p className="quiet">
        Recorded since {date.format(report.since)}. An agent’s figures include those of the agents
        it started. Costs are at list price, which a subscription doesn’t charge.
      </p>
      <CloudflareNote costs={report.cloudflare} />
    </>
  );
}

function projectName(key: string, nameOf: (project: string) => string | undefined): string {
  if (key === ACCOUNT) {
    return "Account-wide";
  }
  return key === NO_PROJECT ? "No project" : (nameOf(key) ?? key);
}

function startedText(count: number) {
  return count === 0 ? null : (
    <span className="quiet">
      {" "}
      and {count} {count === 1 ? "agent" : "agents"} it started
    </span>
  );
}

function CloudflareTable({ rows }: { rows: ReadonlyArray<Spend> }) {
  const products = sharesOf(rows, ({ product = "containers" }) => product, "cost");
  return (
    <table className="used">
      <thead>
        <tr>
          <th scope="col">Cloudflare</th>
          <th scope="col">Cost</th>
        </tr>
      </thead>
      <tbody>
        {products.map(({ key, cost }) => (
          <tr key={key}>
            <th scope="row">{PRODUCTS[isProduct(key) ? key : "containers"]}</th>
            <td>{costText(cost)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function isProduct(key: string): key is CloudflareProduct {
  return Object.hasOwn(PRODUCTS, key);
}

/** Where Cloudflare's figures come from, and what it will charge, as far as Control knows. */
function CloudflareNote({ costs }: { costs: CloudflareCosts | undefined }) {
  if (costs === undefined) {
    return (
      <p className="quiet">
        Cloudflare costs are not included. In Settings → Platform keys → Add key, choose Cloudflare
        costs and enter an Account Analytics Read token. A cost jump can start an agent to
        investigate and fix waste.
      </p>
    );
  }
  return (
    <>
      <p className="quiet">
        Cloudflare’s costs are for the whole account, as its analytics count them, in days of UTC.
        {costs.readAt !== undefined &&
          ` Last checked: ${ago(costs.readAt) === "now" ? "now" : `${ago(costs.readAt)} ago`}.`}
        {costs.problem === undefined
          ? ` This month so far: about ${costText(costs.month.charge)}, including the $5 plan and usage beyond its allowances.`
          : " Costs may be incomplete or out of date."}{" "}
        A cost jump can start an agent to investigate and fix waste.
      </p>
      {costs.problem !== undefined && (
        <p className="quiet">Some figures could not be read: {costs.problem}</p>
      )}
    </>
  );
}

/** A column for each day, Cloudflare's part apart. Pressing one shows that day; another, the days between; again, all. */
function Days({
  days,
  rows,
  measure,
  span,
  onPress,
}: {
  days: ReadonlyArray<string>;
  rows: ReadonlyArray<Spend>;
  measure: Measure;
  span: Span | undefined;
  onPress: (day: string) => void;
}) {
  const [inspecting, inspect] = useState<string>();
  const dragged = useRef(false);
  const used = new Map(sharesOf(rows, ({ day }) => day, measure).map((one) => [one.key, one]));
  const onCloudflare = new Map(
    sharesOf(
      rows.filter((row) => row.product !== undefined),
      ({ day }) => day,
      measure,
    ).map((one) => [one.key, one.cost]),
  );
  const most = Math.max(...[...used.values()].map((one) => amountOf(one, measure)), 0);
  const heightOf = (amount: number) => `${most === 0 ? 0 : (amount / most) * 100}%`;
  return (
    <div className="daily">
      {inspecting !== undefined && <div className="day-detail">{inspecting}</div>}
      <div
        className="days"
        role="group"
        aria-label="By day"
        data-base-ui-swipe-ignore=""
        onPointerDown={(event) => {
          dragged.current = false;
          if (event.pointerType === "touch") {
            inspect(
              document.elementFromPoint(event.clientX, event.clientY)?.closest("button")?.title,
            );
          }
        }}
        onPointerMove={(event) => {
          if (inspecting === undefined || event.pointerType !== "touch") {
            return;
          }
          const button = document.elementFromPoint(event.clientX, event.clientY)?.closest("button");
          if (button && event.currentTarget.contains(button) && button.title !== inspecting) {
            dragged.current = true;
            inspect(button.title);
          }
        }}
        onPointerCancel={() => inspect(undefined)}
        onPointerUp={() => inspect(undefined)}
      >
        {days.map((day) => {
          const usage = used.get(day) ?? NO_USAGE;
          const cloudflare = measure === "cost" ? (onCloudflare.get(day) ?? 0) : 0;
          const label = `${dayText(day)}: ${amountText(usage, measure)}${cloudflare > 0 ? `, ${costText(cloudflare)} of it Cloudflare` : ""}`;
          return (
            <button
              key={day}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={span !== undefined && day >= span.from && day <= span.to}
              data-inspecting={inspecting === label ? "" : undefined}
              onClick={(event) => {
                if (event.detail === 0 || !dragged.current) {
                  onPress(day);
                }
              }}
            >
              <span className="column" style={{ blockSize: heightOf(amountOf(usage, measure)) }}>
                <span
                  className="cloudflare"
                  style={{
                    blockSize: `${usage.cost === 0 ? 0 : (cloudflare / usage.cost) * 100}%`,
                  }}
                />
              </span>
            </button>
          );
        })}
      </div>
      <div className="ends quiet">
        <span>{dayText(days[0] ?? "")}</span>
        <span>Today</span>
      </div>
    </div>
  );
}
