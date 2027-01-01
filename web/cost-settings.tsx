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
import type { WarmRule } from "../src/keep-warm.ts";
import { keepCostSettings } from "./answers.ts";
import { api } from "./api.ts";
import { askInNew } from "./ask-in-new.ts";
import { Group, Item, SaveForm } from "./settings-part.tsx";

const AFTER: ReadonlyArray<{ value: AfterJump; label: string }> = [
  { value: "fix", label: "Have an agent fix it" },
  { value: "report", label: "Have an agent only report" },
  { value: "nothing", label: "Do nothing" },
];

// agent-default (not a user rule): 2026-12-29 — the multiples offered.
const TIMES = [2, 3, 5, 10];

const minutesText = (minutes: number): string =>
  minutes === 1 ? "1 minute" : `${minutes} minutes`;

/** `offered` with `kept`, which may have been set elsewhere. */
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

/** Who looks into a provider whose cache hits fall below a rate. */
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
        Each provider’s rate of the day, checked as your agents work. While it stays low, one look
        is enough; the next comes once it was up again and falls.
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
            label="Once it was sent this many million tokens that day"
            value={typedLeast}
            onChange={setLeast}
          />
        </>
      )}
    </SaveForm>
  );
}

const MESSAGES = { 1: "1 message", 2: "2–5 messages", 6: "6+ messages" } as const;
// agent-default (not a user rule): 2027-01-01 — the kinds of agent listed, those with the most pauses first.
const MOST_RULES = 10;

/** Whether the cache of resting agents is renewed, and for how long that pays for each kind of them now. */
export function WarmthSetting({ isOn, rules }: { isOn: boolean; rules: ReadonlyArray<WarmRule> }) {
  const [next, setNext] = useState(isOn);
  return (
    <Group label="Keep Claude’s cache warm">
      <Item name="Renew for resting agents" value={isOn ? "While it pays" : "Off"}>
        {(close): ReactNode => (
          <SaveForm isReady save={() => saveSettings({ warm: { isOn: next } })} onSaved={close}>
            <p className="quiet">
              Claude’s cache lasts an hour, and reading it starts the hour anew. Each day your last
              four weeks say how likely agents of each kind are to go on, and so for how long that
              pays.
            </p>
            <Pick
              label="Renew the cache"
              value={next ? "on" : "off"}
              options={[
                { value: "on", label: "While it pays" },
                { value: "off", label: "Never" },
              ]}
              onChange={(value) => setNext(value === "on")}
            />
            {rules.length > 0 && (
              <dl className="detail">
                {rules
                  .slice(0, MOST_RULES)
                  .map(({ project, isHelper, turns, pauses, back, hours }) => (
                    <div key={`${project} ${isHelper} ${turns}`}>
                      <dt>
                        {project ?? "No project"}, {isHelper ? "helpers" : "yours"},{" "}
                        {MESSAGES[turns]}
                      </dt>
                      <dd>
                        {hours === 1
                          ? "1 h"
                          : `${hours.toFixed(1)} h, ${back} of ${pauses} went on`}
                      </dd>
                    </div>
                  ))}
              </dl>
            )}
          </SaveForm>
        )}
      </Item>
    </Group>
  );
}

/** What happens by itself about costs: who looks into a jump, and when idle sandboxes stop. */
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
        <Item
          name="Alerts"
          value={alerts.then === "nothing" ? "Off" : `${alerts.times}× usual, or $${alerts.day}`}
        >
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
  const [typedLeast, setLeast] = useState(String(kept.least));
  const [typedDay, setDay] = useState(String(kept.day));
  const least = amountOf(typedLeast);
  const day = amountOf(typedDay);
  return (
    <SaveForm
      isReady={least !== undefined && day !== undefined}
      save={() => save({ then: after, times, least: least ?? kept.least, day: day ?? kept.day })}
      onSaved={onSaved}
    >
      <p className="quiet">
        Cloudflare’s costs of each day are checked once it is over, at list price.
      </p>
      <Pick
        label="When they jump"
        value={after}
        options={AFTER}
        onChange={(next) => setAfter(AFTER.find(({ value }) => value === next)?.value ?? after)}
      />
      {after !== "nothing" && (
        <>
          <Pick
            label="A service jumps at"
            value={times}
            options={withKept(TIMES, kept.times).map((value) => ({
              value,
              label: `${value} times its usual day`,
            }))}
            onChange={(next) => setTimes(Number(next))}
          />
          <Amount
            label="and at least, in US dollars a day"
            value={typedLeast}
            onChange={setLeast}
          />
          <Amount
            label="Or all of Cloudflare, in US dollars a day"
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

/** The task to find out what other times would have done, `next` when that is chosen and not what holds now. */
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
        Sooner costs less. A stopped sandbox keeps its files, but the next command waits for it to
        start again, and programs that ran in it have ended.
      </p>
      <Amount label="Minutes after an agent’s last command" value={quiet} onChange={setQuiet} />
      <Amount
        label="Minutes while a program still waits there"
        value={programs}
        onChange={setPrograms}
      />
      <Amount
        label="Minutes after you used it or wrote to its agent"
        value={used}
        onChange={setUsed}
      />
    </SaveForm>
  );
}
