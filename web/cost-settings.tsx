import { Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { isMinutes } from "../src/cost-settings.ts";
import type {
  AfterJump,
  CacheAlerts,
  CostAlerts,
  CostSettings,
  SandboxSleep,
} from "../src/cost-settings.ts";
import { keepCostSettings } from "./answers.ts";
import { api } from "./api.ts";
import { askInNew } from "./ask-in-new.ts";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Group, Item, SaveForm, SwitchLine } from "./settings-part.tsx";

const AFTER: ReadonlyArray<{ value: AfterJump; label: string }> = [
  { value: "fix", label: "Have an agent fix it" },
  { value: "report", label: "Have an agent only report" },
  { value: "nothing", label: "Do nothing" },
];

// agent-default (not a user rule): 2026-12-29 — the multiples offered.
const TIMES = [2, 3, 5, 10];

const minutesText = (minutes: number): string =>
  minutes === 1 ? "1 minute" : `${minutes} minutes`;

const withKept = (offered: ReadonlyArray<number>, kept: number): Array<number> =>
  [...new Set([...offered, kept])].toSorted((a, b) => a - b);

function Pick({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string | number;
  options: ReadonlyArray<{ value: string | number; label: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Amount({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      <span>{label}</span>
      <Input
        inputMode="decimal"
        autoComplete="off"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

const amountOf = (typed: string): number | undefined => {
  const amount = Number(typed.replace(/^\$/, "").replace(",", "."));
  return typed.trim() !== "" && Number.isFinite(amount) && amount >= 0 ? amount : undefined;
};

async function saveSettings(next: Partial<CostSettings>): Promise<void> {
  await api.setCostSettings(next);
  keepCostSettings(next);
}

export function HitAlerts({ kept }: { kept: CacheAlerts }) {
  return (
    <Group label="Cache hit alerts">
      <Item name="Alerts" value={kept.then === "nothing" ? "Off" : `Below ${kept.below}% hits`}>
        {(close): ReactNode => (
          <HitAlertsForm
            kept={kept}
            save={(next) => saveSettings({ cache: next })}
            onSaved={close}
          />
        )}
      </Item>
    </Group>
  );
}

function HitAlertsForm({
  kept,
  save,
  onSaved,
}: {
  kept: CacheAlerts;
  save: (next: CacheAlerts) => Promise<void>;
  onSaved: () => void;
}) {
  const [after, setAfter] = useState(kept.then);
  const [typedBelow, setBelow] = useState(String(kept.below));
  const [typedLeast, setLeast] = useState(String(kept.least));
  const below = amountOf(typedBelow.replace(/\s*%\s*$/, ""));
  const least = amountOf(typedLeast);
  return (
    <SaveForm
      isReady={below !== undefined && below <= 100 && least !== undefined}
      save={() => save({ then: after, below: below ?? kept.below, least: least ?? kept.least })}
      onSaved={onSaved}
    >
      <p className="quiet">
        Each provider’s daily hit rate is checked as your agents work. A low rate is looked into
        once, and again only if it recovers and drops.
      </p>
      <Pick
        label="When a provider’s cache hits are low"
        value={after}
        options={AFTER}
        onChange={(next) => setAfter(AFTER.find(({ value }) => value === next)?.value ?? after)}
      />
      {after !== "nothing" && (
        <>
          <Amount label="Below this share of hits, in %" value={typedBelow} onChange={setBelow} />
          <Amount
            label="After this many million tokens that day"
            value={typedLeast}
            onChange={setLeast}
          />
        </>
      )}
    </SaveForm>
  );
}

export function WarmthSetting({ isOn }: { isOn: boolean }) {
  const action = useAction();
  return (
    <Group label="Cache warming">
      <div className="item">
        <div className="item-body">
          <SwitchLine
            label="Keep idle threads cached"
            isOn={action.pending ? !isOn : isOn}
            isPending={action.pending}
            disabled={action.pending}
            onChange={(next) => void action.run(() => saveSettings({ warm: { isOn: next } }))}
          />
          <p className="quiet">
            Claude’s cache expires after an hour, and continuing a thread then costs up to 80 times
            as much. Warming re-reads idle threads every 55 minutes while that’s likely to save
            money.
          </p>
          <Notice problem={action.problem} />
        </div>
      </div>
    </Group>
  );
}

export function CostControls({
  settings: { alerts, sleep },
  hasCloudflare,
}: {
  settings: CostSettings;
  hasCloudflare: boolean;
}) {
  return (
    <Group title="Settings">
      {hasCloudflare && (
        <Item name="Alerts" value={alerts.then === "nothing" ? "Off" : `$${alerts.month} a month`}>
          {(close): ReactNode => (
            <AlertsForm
              kept={alerts}
              save={(next) => saveSettings({ alerts: next })}
              onSaved={close}
            />
          )}
        </Item>
      )}
      <Item name="Idle sandboxes" value={`Stop after ${minutesText(sleep.quiet)}`}>
        {(close): ReactNode => (
          <SleepForm kept={sleep} save={(next) => saveSettings({ sleep: next })} onSaved={close} />
        )}
      </Item>
    </Group>
  );
}

function AlertsForm({
  kept,
  save,
  onSaved,
}: {
  kept: CostAlerts;
  save: (next: CostAlerts) => Promise<void>;
  onSaved: () => void;
}) {
  const [after, setAfter] = useState(kept.then);
  const [times, setTimes] = useState(kept.times);
  const [perHour, setPerHour] = useState(kept.perHour);
  const [typedLeast, setLeast] = useState(String(kept.least));
  const [typedDay, setDay] = useState(String(kept.day));
  const [typedMonth, setMonth] = useState(String(kept.month));
  const [typedIdle, setIdle] = useState(String(kept.idle));
  const least = amountOf(typedLeast);
  const day = amountOf(typedDay);
  const month = amountOf(typedMonth);
  const idle = amountOf(typedIdle);
  return (
    <SaveForm
      isReady={
        least !== undefined && day !== undefined && month !== undefined && idle !== undefined
      }
      save={() =>
        save({
          then: after,
          times,
          perHour,
          least: least ?? kept.least,
          day: day ?? kept.day,
          month: month ?? kept.month,
          idle: idle ?? kept.idle,
        })
      }
      onSaved={onSaved}
    >
      <p className="quiet">
        Each day’s Cloudflare costs are checked once the day is over. Daily amounts are at list
        price; the monthly budget is what Cloudflare bills after your plan’s allowances.
      </p>
      <Pick
        label="When costs jump"
        value={after}
        options={AFTER}
        onChange={(next) => setAfter(AFTER.find(({ value }) => value === next)?.value ?? after)}
      />
      {after !== "nothing" && (
        <>
          <Amount label="Monthly budget, in US dollars" value={typedMonth} onChange={setMonth} />
          <Pick
            label="Alert when an hour of agents’ work costs"
            value={perHour}
            options={withKept(TIMES, kept.perHour).map((value) => ({
              value,
              label: `${value} times its usual`,
            }))}
            onChange={(next) => setPerHour(Number(next))}
          />
          <Amount
            label="Or idle sandboxes cost, in US dollars a day"
            value={typedIdle}
            onChange={setIdle}
          />
          <Pick
            label="Or a service costs"
            value={times}
            options={withKept(TIMES, kept.times).map((value) => ({
              value,
              label: `${value} times its usual day`,
            }))}
            onChange={(next) => setTimes(Number(next))}
          />
          <Amount
            label="And at least, in US dollars a day"
            value={typedLeast}
            onChange={setLeast}
          />
          <Amount
            label="Or all of Cloudflare costs, in US dollars a day"
            value={typedDay}
            onChange={setDay}
          />
        </>
      )}
    </SaveForm>
  );
}

const timesText = ({ quiet, programs, used }: SandboxSleep): string =>
  `${minutesText(quiet)} after the last command, ${minutesText(programs)} after it while a program still waits there, and ${minutesText(used)} after I last used one or wrote to its agent`;

function backTest(kept: SandboxSleep, next: SandboxSleep): string {
  const isChanged =
    kept.quiet !== next.quiet || kept.programs !== next.programs || kept.used !== next.used;
  const asked = isChanged
    ? `Test on what already happened what it would do to stop my agents’ idle sandboxes ${timesText(next)}. Now it is ${timesText(kept)}.`
    : `Find the best times to stop my agents’ idle sandboxes, by testing several on what already happened. Now it is ${timesText(kept)}.`;
  return `${asked} sandbox_events in sessions_sql has the starts and stops, with how long each start took, and messages has when each command ran. Show me what each would have cost, how many more or fewer starts there would have been, and how long agents and I would have waited for them. Say which times you would pick. I set them myself, on my Cost page: ${location.origin}/cost.`;
}

function SleepForm({
  kept,
  save,
  onSaved,
}: {
  kept: SandboxSleep;
  save: (next: SandboxSleep) => Promise<void>;
  onSaved: () => void;
}) {
  const [quiet, setQuiet] = useState(String(kept.quiet));
  const [programs, setPrograms] = useState(String(kept.programs));
  const [used, setUsed] = useState(String(kept.used));
  const sleep = { quiet: Number(quiet), programs: Number(programs), used: Number(used) };
  const isReady = Object.values(sleep).every(isMinutes);
  return (
    <SaveForm
      isReady={isReady}
      save={() => save(sleep)}
      onSaved={onSaved}
      beside={
        <button
          type="button"
          className="plain"
          disabled={!isReady}
          onClick={() => void askInNew(backTest(kept, sleep))}
        >
          Test on past days
        </button>
      }
    >
      <p className="quiet">
        Stopping sooner costs less. Files are kept, but running programs end and the next command
        waits for a restart.
      </p>
      <Amount label="Minutes after an agent’s last command" value={quiet} onChange={setQuiet} />
      <Amount
        label="Minutes while a program is still running"
        value={programs}
        onChange={setPrograms}
      />
      <Amount
        label="Minutes after you used it or messaged its agent"
        value={used}
        onChange={setUsed}
      />
    </SaveForm>
  );
}
