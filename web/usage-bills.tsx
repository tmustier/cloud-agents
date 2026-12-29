import { ButtonLink, Input } from "@earendil-works/elanor-react";
import { useMemo, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { Bills, PlanPrice } from "../src/bills.ts";
import { ago } from "./agent-list.tsx";
import { api } from "./api.ts";
import { CostAsk } from "./cost-ask.tsx";
import { CostControls } from "./cost-settings.tsx";
import { costText, countText } from "./figure-text.ts";
import { GITHUB_BILLING, NEW_BILLING_TOKEN } from "./settings-keys.tsx";
import { Act, Group, Item, SaveForm, ValueForm } from "./settings-part.tsx";
import { BillsCover, TableCover } from "./usage-cover.tsx";
import { Choices } from "./usage-choices.tsx";
import { Days, spanText } from "./usage-days.tsx";
import { chargedBy, chargesOf, isIn, placesOf, pressed, totalOf } from "./usage-model.ts";
import type { Charge, Charged, Span } from "./usage-model.ts";
import { ReadAgain } from "./usage-read.tsx";
import { AgentTable } from "./usage-table.tsx";
import type { BillsRead } from "./use-bills.ts";

// agent-default (not a user rule): 2026-12-28 — months offered, the latest.
const MONTHS = 4;

const monthName = new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" });
const shortMonth = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });
const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const firstOf = (month: string): number => Date.parse(`${month}-01`);

const SERVICES = new Map([
  ["cloudflare", "Cloudflare"],
  ["github", "GitHub"],
  ["anthropic", "Claude"],
  ["openai-codex", "ChatGPT"],
  ["antigravity", "Google AI"],
  ["openrouter", "OpenRouter"],
  ["opencode-go", "OpenCode Go"],
]);
const serviceName = (service: string): string => SERVICES.get(service) ?? service;

/** What the owner is charged for a month, by service, agent and project. */
export function UsageBills({
  agents,
  read: { month, setMonth, months: all, known, problem, refresh },
}: {
  agents: ReadonlyArray<AgentRow>;
  read: BillsRead;
}) {
  const months = all.slice(-MONTHS);
  return (
    <>
      {months.length > 1 && (
        <Choices
          label="Month"
          options={months.map((one) => ({ value: one, label: shortMonth.format(firstOf(one)) }))}
          value={month}
          onChange={setMonth}
        />
      )}
      <ReadAgain
        of={{ value: known, problem, refresh }}
        cover={
          <BillsCover
            month={month}
            name={monthName.format(firstOf(month))}
            hasMonths={months.length > 0}
          />
        }
      />
      {known !== undefined && (
        <Report
          key={month}
          bills={known.bills}
          agents={agents}
          refresh={refresh}
          byAgent={known.isWhole ? "read" : problem === undefined ? "loading" : "missing"}
        />
      )}
    </>
  );
}

const isSpent = ({ cost, minutes }: Charged): boolean => cost !== 0 || minutes > 0;

function Report({
  bills,
  agents,
  refresh,
  byAgent,
}: {
  bills: Bills;
  agents: ReadonlyArray<AgentRow>;
  refresh: () => Promise<void>;
  /** Whether `bills` says which agent each charge is of. */
  byAgent: "read" | "loading" | "missing";
}) {
  const [span, setSpan] = useState<Span>();
  const [project, setProject] = useState<string>();
  const [part, setPart] = useState<Part>();
  const [asksMore] = useState(
    () => bills.github === undefined || bills.plans.some(({ monthly }) => monthly === undefined),
  );
  const places = useMemo(() => placesOf(agents), [agents]);
  const all = useMemo(() => chargesOf(bills), [bills]);
  const inProject = useMemo(
    () => (project === undefined ? all : all.filter((row) => places.projectOf(row) === project)),
    [all, places, project],
  );
  const inPart = useMemo(
    () => (part === undefined ? inProject : inProject.filter((row) => isOf(part, row))),
    [inProject, part],
  );
  const charges = useMemo(() => inPart.filter(({ day }) => isIn(span, day)), [inPart, span]);
  const isMonth = span === undefined && project === undefined && part === undefined;
  const plans = bills.plans.reduce((sum, { monthly = 0 }) => sum + monthly, 0);
  const fixed = isMonth ? plans + (bills.cloudflare?.plan ?? 0) : 0;
  const total = totalOf(charges).cost + fixed;
  const isPast = bills.month !== bills.months.at(-1);
  const name = monthName.format(firstOf(bills.month));
  const period = span === undefined ? `in ${name}${isPast ? "" : " so far"}` : spanText(span);
  return (
    <>
      <p className="total">
        <strong>{costText(total)}</strong> {period}
        {project !== undefined && ` in ${places.projectName(project)}`}
        {part !== undefined && ` for ${part.part}`}
        <span className="quiet">
          Estimate, after what your plans include.
          {isMonth && plans > 0 && ` ${costText(plans)} of it is fixed.`}
        </span>
      </p>
      <Days
        days={bills.days}
        rows={inPart}
        span={span}
        onPress={(day) => setSpan(pressed(span, day))}
      />
      {project !== undefined && (
        <button type="button" className="plain" onClick={() => setProject(undefined)}>
          Show every project
        </button>
      )}
      {part !== undefined && (
        <button type="button" className="plain" onClick={() => setPart(undefined)}>
          Show every service
        </button>
      )}
      {total > 0 && (
        <CostAsk
          what={
            [part?.part, project === undefined ? undefined : places.projectName(project)]
              .filter((one) => one !== undefined)
              .join(" in ") || undefined
          }
          when={period}
          cost={isMonth ? total - plans : total}
        />
      )}
      <ServiceTable
        charges={charges}
        workersPlan={isMonth ? bills.cloudflare?.plan : undefined}
        plans={isMonth ? plans : 0}
        onPick={setPart}
      />
      {isMonth && <Allowance bills={bills} />}
      {isMonth && bills.settings !== undefined && (
        <CostControls
          settings={bills.settings}
          hasCloudflare={bills.cloudflare !== undefined}
          refresh={refresh}
        />
      )}
      {asksMore && isMonth && <Fixed bills={bills} refresh={refresh} />}
      {byAgent === "loading" && <TableCover title="Agent" />}
      {byAgent === "read" && <ByAgent charges={charges} agents={agents} />}
      {byAgent === "read" && project === undefined && charges.length > 0 && (
        <table className="used">
          <thead>
            <tr>
              <th scope="col">Project</th>
              <th scope="col">Billed</th>
            </tr>
          </thead>
          <tbody>
            {chargedBy(charges, places.projectOf)
              .filter(isSpent)
              .map(({ key, cost }) => (
                <tr key={key}>
                  <th scope="row">
                    <button type="button" className="link" onClick={() => setProject(key)}>
                      {places.projectName(key)}
                    </button>
                  </th>
                  <td>{costText(cost)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      )}
      {!asksMore && isMonth && <Fixed bills={bills} refresh={refresh} />}
      <Sources bills={bills} />
    </>
  );
}

type Part = { service: string; part: string };

const isOf = (one: Part, { service, part }: Charge): boolean =>
  service === one.service && part === one.part;

/** What each service charged, and for what. */
function ServiceTable({
  charges,
  workersPlan,
  plans,
  onPick,
}: {
  charges: ReadonlyArray<Charge>;
  workersPlan: number | undefined;
  plans: number;
  onPick: (part: Part) => void;
}) {
  const base = workersPlan ?? 0;
  const services = Map.groupBy(charges, ({ service }) => service);
  if (workersPlan !== undefined && !services.has("cloudflare")) {
    services.set("cloudflare", []);
  }
  const rows = Array.from(services, ([service, own]) => ({
    service,
    cost: totalOf(own).cost + (service === "cloudflare" ? base : 0),
    parts: chargedBy(own, ({ part }) => part).filter(isSpent),
  })).toSorted((a, b) => b.cost - a.cost);
  if (rows.length === 0 && plans === 0) {
    return null;
  }
  return (
    <table className="used">
      <thead>
        <tr>
          <th scope="col">Service</th>
          <th scope="col">Billed</th>
        </tr>
      </thead>
      {rows.map(({ service, cost, parts }) => (
        <tbody key={service}>
          <tr>
            <th scope="row">{serviceName(service)}</th>
            <td>{costText(cost)}</td>
          </tr>
          {parts.map((part) => (
            <tr key={part.key} className="within">
              <th scope="row">
                <button
                  type="button"
                  className="link"
                  onClick={() => onPick({ service, part: part.key })}
                >
                  {part.key}
                </button>
                {part.minutes > 0 && `, ${countText(Math.round(part.minutes))} minutes`}
              </th>
              <td>{costText(part.cost)}</td>
            </tr>
          ))}
          {service === "cloudflare" && base > 0 && (
            <tr className="within">
              <th scope="row">Workers plan</th>
              <td>{costText(base)}</td>
            </tr>
          )}
        </tbody>
      ))}
      {plans > 0 && (
        <tbody>
          <tr>
            <th scope="row">Fixed plans</th>
            <td>{costText(plans)}</td>
          </tr>
        </tbody>
      )}
    </table>
  );
}

/** How much is gone of the Actions that GitHub's plan includes, which stop when they run out. */
function Allowance({ bills: { month, months, github } }: { bills: Bills }) {
  const included = github?.included;
  if (github === undefined || included === undefined) {
    return null;
  }
  const used = github.rows.reduce((sum, { worth = 0 }) => sum + worth, 0);
  const isNow = month === months.at(-1);
  return used < included ? (
    <p className="quiet">
      GitHub Actions used {costText(used)} of the {costText(included)} your plan includes.
    </p>
  ) : (
    <p className="low">
      The {costText(included)} of GitHub Actions your plan includes {isNow ? "is" : "was"} used up.
      {isNow && " It starts again with your next billing month."}
    </p>
  );
}

const JOB = "job:";

function ByAgent({
  charges,
  agents,
}: {
  charges: ReadonlyArray<Charge>;
  agents: ReadonlyArray<AgentRow>;
}) {
  const places = useMemo(() => placesOf(agents), [agents]);
  const own = charges.filter(({ agentId }) => agentId !== undefined);
  const others = charges.filter(({ agentId }) => agentId === undefined);
  const hasMinutes = charges.some(({ minutes }) => minutes > 0);
  const rest = totalOf(others);
  if (charges.length === 0) {
    return null;
  }
  return (
    <>
      <AgentTable
        columns={[...(hasMinutes ? [{ name: "Actions" }] : []), { name: "Billed" }]}
        agents={agents}
        topOf={places.topOf}
        byTop={chargedBy(own, ({ agentId = "" }) => places.topOf(agentId)).filter(isSpent)}
        byAgent={chargedBy(own, ({ agentId = "" }) => agentId).filter(isSpent)}
        cells={({ cost, minutes }: Charged) => [
          ...(hasMinutes ? [minutes === 0 ? "–" : `${countText(Math.round(minutes))} min`] : []),
          costText(cost),
        ]}
        rest={{ name: "No agent", row: { key: "", ...rest } }}
      />
      <Jobs charges={others} />
    </>
  );
}

function Jobs({ charges }: { charges: ReadonlyArray<Charge> }) {
  const jobs = chargedBy(
    charges.filter(({ job }) => job !== undefined),
    ({ job = "" }) => `${JOB}${job}`,
  ).filter(isSpent);
  return jobs.length === 0 ? null : (
    <table className="used">
      <thead>
        <tr>
          <th scope="col">Scheduled job</th>
          <th scope="col">Billed</th>
        </tr>
      </thead>
      <tbody>
        {jobs.map(({ key, cost }) => (
          <tr key={key}>
            <th scope="row">{key.slice(JOB.length)}</th>
            <td>{costText(cost)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** What only the owner can add: a key to GitHub's charges, and the prices of subscriptions. */
function Fixed({ bills, refresh }: { bills: Bills; refresh: () => Promise<void> }) {
  return (
    <>
      {bills.github === undefined && (
        <Group label="GitHub">
          <Item name="GitHub Actions and storage" value="Add key" isToDo>
            {(close) => <GitHubKey refresh={refresh} onSaved={close} />}
          </Item>
        </Group>
      )}
      {bills.plans.length > 0 && (
        <Group title="Fixed plans">
          {bills.plans.map((plan) => (
            <Plan key={plan.provider} plan={plan} refresh={refresh} />
          ))}
        </Group>
      )}
    </>
  );
}

function GitHubKey({ refresh, onSaved }: { refresh: () => Promise<void>; onSaved: () => void }) {
  return (
    <>
      <p className="quiet">
        GitHub shows charges only to a key that may read your plan. The link has it filled in: press
        Generate token there, copy it and paste it here.
      </p>
      <ButtonLink href={NEW_BILLING_TOKEN} target="_blank" rel="noreferrer" hierarchy="secondary">
        Make a key on GitHub
      </ButtonLink>
      <ValueForm
        label="GitHub billing key"
        save={async (key) => {
          await api.setKey(GITHUB_BILLING, key);
          await refresh();
        }}
        onSaved={onSaved}
      />
    </>
  );
}

function Plan({
  plan: { provider, monthly },
  refresh,
}: {
  plan: PlanPrice;
  refresh: () => Promise<void>;
}) {
  const save = async (price: number | null) => {
    await api.setPlanPrice(provider, price);
    await refresh();
  };
  return (
    <Item
      name={`${serviceName(provider)} plan`}
      value={monthly === undefined ? "Add price" : `${costText(monthly)} a month`}
      isToDo={monthly === undefined}
    >
      {(close) => <PriceForm monthly={monthly} save={save} onSaved={close} />}
    </Item>
  );
}

function PriceForm({
  monthly,
  save,
  onSaved,
}: {
  monthly: number | undefined;
  save: (price: number | null) => Promise<void>;
  onSaved: () => void;
}) {
  const [typed, setTyped] = useState(monthly === undefined ? "" : String(monthly));
  const price = Number(typed.replace(/^\$/, "").replace(",", "."));
  return (
    <SaveForm
      isReady={typed.trim() !== "" && Number.isFinite(price) && price >= 0}
      save={() => save(price)}
      onSaved={onSaved}
      beside={monthly !== undefined && <Act label="Remove" run={() => save(null)} />}
    >
      <label>
        <span>US dollars a month</span>
        <Input
          inputMode="decimal"
          autoComplete="off"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </label>
    </SaveForm>
  );
}

const checked = (at: number | undefined): string =>
  at === undefined ? "" : ` Last checked ${ago(at) === "now" ? "now" : `${ago(at)} ago`}.`;

/** Where the figures come from, and what could not be read. */
function Sources({ bills: { cloudflare, github, since, pushesSince, month } }: { bills: Bills }) {
  const isPart = since !== undefined && since.startsWith(month) && !since.endsWith("-01");
  return (
    <>
      <p className="quiet">
        {cloudflare === undefined
          ? "Cloudflare is not included. In Settings → Platform keys → Add key, choose Cloudflare costs and enter an Account Analytics Read token."
          : `Cloudflare is the whole account, by day in UTC.${checked(cloudflare.readAt)}`}
        {isPart && ` Counted since ${date.format(Date.parse(since))}.`}
      </p>
      <p className="quiet">
        A push’s builds and GitHub Actions count for the agent that pushed
        {pushesSince === undefined ? "" : `, since ${date.format(pushesSince)}`}.
        {github !== undefined && checked(github.readAt)}
      </p>
      {[cloudflare?.problem, github?.problem].map(
        (problem) =>
          problem !== undefined && (
            <p key={problem} className="quiet">
              Some figures could not be read, so the total may be too low: {problem}
            </p>
          ),
      )}
    </>
  );
}
