import { Popover } from "@earendil-works/elanor-react";
import { createContext, useContext, useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { countsModel, limitsLeft, ofAllModels, ofSomeModels } from "../src/plan-limits.ts";
import type { Limits, LimitWindow, PlanLimits } from "../src/plan-limits.ts";
import { ago } from "./agent-list.tsx";
import { answers } from "./answers.ts";
import { costText, percentText } from "./figure-text.ts";
import { useAnswer } from "./hooks.ts";
import { useMinute } from "./minute.ts";
import { isReading } from "./reading.ts";
import { FAMILIES, providerIn } from "./model-families.ts";

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayAndTime = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

const shareLeft = ({ used }: LimitWindow): number => Math.max(0, Math.min(1, 1 - used));

const NO_PLANS: Limits["plans"] = {};
const DAY = 24;
const WEEK = 7 * DAY;
const SHORTEST_MONTH = 28 * DAY;

const windowName = (hours: number): string =>
  hours === WEEK
    ? "This week"
    : hours >= SHORTEST_MONTH
      ? "This month"
      : hours < DAY
        ? `${Math.round(hours)} hours`
        : `${Math.round(hours / DAY)} days`;

const shortName = ({ hours, models }: LimitWindow): string =>
  models ??
  (hours === WEEK
    ? "Week"
    : hours >= SHORTEST_MONTH
      ? "Month"
      : hours < DAY
        ? `${Math.round(hours)}h`
        : `${Math.round(hours / DAY)} days`);

const whenReset = ({ hours, resetsAt }: LimitWindow): string =>
  (hours < DAY ? time : hours > WEEK ? date : dayAndTime).format(resetsAt);

const resetText = (window: LimitWindow): string => `resets ${whenReset(window)}`;

const roundDollars = (amount: number): string => costText(amount).replace(/\.00$/, "");

/** What is left of a window in dollars, for a plan that counts in them, else in percent. */
const amountLeft = (window: LimitWindow): string =>
  window.dollars === undefined
    ? percentText(shareLeft(window))
    : costText(Math.max(0, window.dollars.of - window.dollars.used));

const leftText = (window: LimitWindow): string =>
  window.dollars === undefined ? "left" : `of ${roundDollars(window.dollars.of)} left`;

const byLeft = (windows: ReadonlyArray<LimitWindow>): Array<LimitWindow> =>
  windows.toSorted((a, b) => shareLeft(a) - shareLeft(b));

const isShort = ({ hours }: LimitWindow): boolean => hours < DAY;
const isUsedUp = (window: LimitWindow): boolean => shareLeft(window) === 0;

/** The scarcest window of a day or longer, or of hours in a plan that has only those. */
function leadingOf(windows: ReadonlyArray<LimitWindow>): LimitWindow | undefined {
  const long = windows.filter((window) => !isShort(window));
  return byLeft(long.length > 0 ? long : windows)[0];
}

/** What says whether a plan can be used: its leading window, or one of hours while that is used up. */
const decidingOf = (windows: ReadonlyArray<LimitWindow>): LimitWindow | undefined =>
  windows.find((window) => isShort(window) && isUsedUp(window)) ?? leadingOf(windows);

function useLimits(busy?: boolean) {
  const { value, problem, refresh } = useAnswer(answers.limits);
  const now = useMinute();
  const previousBusy = useRef(busy);
  useEffect(() => {
    if (previousBusy.current === true && busy === false && isReading()) {
      void refresh();
    }
    previousBusy.current = busy;
  }, [busy, refresh]);
  const previousMinute = useRef(now);
  useEffect(() => {
    if (previousMinute.current !== now && isReading()) {
      void answers.limits.look();
    }
    previousMinute.current = now;
  }, [now]);
  return { value, problem, now };
}

function Windows({ limits, now }: { limits: PlanLimits; now: number }) {
  const asOf = ago(limits.at, now);
  return (
    <>
      {limits.windows.map((window) => (
        <div key={`${window.hours} ${window.models}`}>
          <dt>
            {window.models !== undefined && `${window.models}, `}
            {window.models === undefined
              ? windowName(window.hours)
              : windowName(window.hours).toLowerCase()}
          </dt>
          <dd>
            {amountLeft(window)} {leftText(window)}
            {window.used > 0 && <span className="quiet">, {resetText(window)}</span>}
          </dd>
        </div>
      ))}
      {asOf !== "now" && (
        <div>
          <dt>As of</dt>
          <dd className="quiet">{asOf} ago</dd>
        </div>
      )}
    </>
  );
}

const PlansContext = createContext<Limits["plans"]>({});

/** Reads what is left once, for the `PlanLeft`s inside. */
export function PlansRead({ children }: { children: ReactNode }) {
  const { value } = useAnswer(answers.limits);
  return <PlansContext value={value?.plans ?? NO_PLANS}>{children}</PlansContext>;
}

/** What is left of `provider`'s subscription in two words, when it is known. */
export function PlanLeft({ provider }: { provider: string }) {
  const now = useMinute();
  const limits = limitsLeft(useContext(PlansContext)[provider], now);
  const deciding = decidingOf(limits?.windows.filter(ofAllModels) ?? []);
  return deciding !== undefined && <span className="plan-left">{amountLeft(deciding)} left</span>;
}

// agent-default (not a user rule): 2026-12-28 — from how little on the ring warns.
const LOW = 0.25;
const NEARLY_OUT = 0.05;

/** What is left of each subscription by its provider, without those whose windows have ended. */
export function usePlansLeft() {
  const { value, problem, now } = useLimits();
  return {
    planOf: (provider: string) => {
      const limits = limitsLeft(value?.plans[provider], now);
      return limits === undefined ? undefined : { limits, now };
    },
    read: { value, problem },
    isUnread: (provider: string) => value?.unread?.includes(provider) === true,
  };
}

/** When a subscription that is used up can be used again. */
export function backText({ windows }: PlanLimits): string | undefined {
  const [last] = windows
    .filter((window) => ofAllModels(window) && isUsedUp(window))
    .toSorted((a, b) => b.resetsAt - a.resetsAt);
  return last && `Back ${whenReset(last)}`;
}

/** How old the figures of a subscription are, once they are a minute old. */
export function usageAge({ limits, now }: { limits: PlanLimits; now: number }): string | undefined {
  const asOf = ago(limits.at, now);
  return asOf === "now" ? undefined : `Usage from ${asOf} ago`;
}

function PlanMeter({
  window,
  isMinor = false,
  isOpen,
  children,
}: {
  window: LimitWindow;
  isMinor?: boolean;
  /** Whether all there is to know of the window stands under its bar. */
  isOpen: boolean;
  children?: ReactNode;
}) {
  const left = shareLeft(window);
  return (
    <div
      className="plan-meter"
      data-minor={isMinor ? "" : undefined}
      data-low={left < LOW ? "" : undefined}
    >
      <span className="bar-left" aria-hidden="true">
        <span style={{ inlineSize: `${left * 100}%` }} />
      </span>
      <span className="quiet">
        {shortName(window)} <b>{amountLeft(window)}</b>
        {isOpen ? ` ${leftText(window)}` : children}
      </span>
      {isOpen && window.used > 0 && (
        <span className="quiet resets">Resets {whenReset(window)}</span>
      )}
    </div>
  );
}

/** The leading window of a subscription as a bar, and beside it those of single models and of hours. Open, each has a line of its own. */
export function PlanBar({
  limits: { windows },
  isOpen = false,
  isUnread,
}: {
  limits: PlanLimits;
  isOpen?: boolean;
  /** Its provider didn't say when last asked. */
  isUnread: boolean;
}) {
  const leading = leadingOf(windows.filter(ofAllModels));
  const beside = [
    ...windows.filter(ofSomeModels),
    ...windows.filter((window) => ofAllModels(window) && isShort(window)),
  ].filter((window) => window !== leading);
  return (
    <div className="plan-bar" data-open={isOpen ? "" : undefined}>
      {leading !== undefined && (
        <PlanMeter window={leading} isOpen={isOpen}>
          {" left"}
          {leading.used > 0 && `, ${resetText(leading)}`}
        </PlanMeter>
      )}
      {beside.length > 0 && (
        <div className="plan-beside">
          {beside.map((window) => (
            <PlanMeter
              key={`${window.hours} ${window.models}`}
              window={window}
              isMinor={isShort(window)}
              isOpen={isOpen}
            />
          ))}
        </div>
      )}
      {isUnread && <PlanUnread />}
    </div>
  );
}

export const PlanUnread = () => <span className="quiet">Couldn’t read usage</span>;

/** Stands in for a `PlanBar` until what is left is read. */
export function PlanBarCover() {
  return (
    <div className="plan-bar" aria-hidden="true">
      <div className="plan-meter">
        <span className="bar-left" />
        <span className="quiet">
          <span className="ghost" style={{ inlineSize: "80%" }} />
        </span>
      </div>
    </div>
  );
}

/** What is left for `model` of its provider's subscription, once it is known; read again when a turn finishes (`busy: true → false`). */
export function usePlan(model: string, busy: boolean) {
  const { value, now } = useLimits(busy);
  const provider = providerIn(model);
  const known = limitsLeft(value?.plans[provider], now);
  const windows = known?.windows.filter((window) => countsModel(window, model)) ?? [];
  const deciding = decidingOf(windows);
  if (known === undefined || deciding === undefined) {
    return undefined;
  }
  const name = FAMILIES.get(provider) ?? provider;
  return {
    limits: { ...known, windows },
    now,
    deciding,
    left: shareLeft(deciding),
    name,
    says: `${amountLeft(deciding)} of ${deciding.models ?? name} left`,
  };
}

export type Plan = NonNullable<ReturnType<typeof usePlan>>;

/** For `data-low`, which colours an `Arc`. */
export const lowOf = (left: number) =>
  left < NEARLY_OUT ? "out" : left < LOW ? "soon" : undefined;

/** `left`, from 0 to 1, as a part of a circle. */
export function Arc({ left }: { left: number }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="14" />
      <circle
        cx="16"
        cy="16"
        r="14"
        pathLength="100"
        strokeDasharray={`${Math.max(left * 100, 0.01)} 100`}
      />
    </svg>
  );
}

/** A line of a chat's sheet for its subscription. */
export function PlanLine({ plan: { deciding, left, name } }: { plan: Plan }) {
  return (
    <div className="setup-line" data-low={lowOf(left)}>
      <span className="ring">
        <Arc left={left} />
      </span>
      <span className="gist">{amountLeft(deciding)} left</span>
      <span className="from">
        of {deciding.models ?? name}
        {deciding.used > 0 && `, ${resetText(deciding)}`}
      </span>
    </div>
  );
}

/** How much is left of the subscription a chat's model runs on, which a press spells out. */
export function PlanRing({
  plan,
  context,
  onUsage,
}: {
  plan: Plan | undefined;
  /** How full the conversation is, in words. */
  context: string;
  onUsage: () => void;
}) {
  if (plan === undefined) {
    return <span className="icon" aria-hidden="true" />;
  }
  const { limits, now, left, name, says } = plan;
  const percent = Math.round(left * 100);
  return (
    <Popover.Root>
      <Popover.Trigger
        className="icon ring"
        aria-label={says}
        title={says}
        data-low={lowOf(left)}
        data-full={percent === 100 || undefined}
      >
        <Arc left={left} />
        <span>{percent}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={8}>
          <Popover.Popup className="plan">
            <h3>{name}</h3>
            <dl className="detail">
              <Windows limits={limits} now={now} />
              <div>
                <dt>This chat</dt>
                <dd>{context}</dd>
              </div>
            </dl>
            <Popover.Close onClick={onUsage}>Tokens and cost</Popover.Close>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
