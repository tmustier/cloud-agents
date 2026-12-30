import { Popover } from "@earendil-works/elanor-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { limitsLeft } from "../src/plan-limits.ts";
import type { Limits, LimitWindow, PlanLimits } from "../src/plan-limits.ts";
import { ago } from "./agent-list.tsx";
import { answers } from "./answers.ts";
import { costText, percentText } from "./figure-text.ts";
import { useAnswer } from "./hooks.ts";
import { FAMILIES } from "./model-families.ts";

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayAndTime = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

const shareLeft = ({ used }: LimitWindow): number => Math.max(0, Math.min(1, 1 - used));

const scarcest = ({ windows }: PlanLimits): number => Math.min(...windows.map(shareLeft));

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

const resetText = ({ hours, resetsAt }: LimitWindow): string =>
  `resets ${(hours < DAY ? time : hours > WEEK ? date : dayAndTime).format(resetsAt)}`;

const roundDollars = (amount: number): string => costText(amount).replace(/\.00$/, "");

/** What is left of a window in dollars, for a plan that counts in them, else in percent. */
const amountLeft = (window: LimitWindow): string =>
  window.dollars === undefined
    ? percentText(shareLeft(window))
    : costText(Math.max(0, window.dollars.of - window.dollars.used));

const byLeft = ({ windows }: PlanLimits): Array<LimitWindow> =>
  windows.toSorted((a, b) => shareLeft(a) - shareLeft(b));

// agent-default (not a user rule): 2026-12-26 — how often an open screen checks what has ended.
const TICK_MS = 60_000;

function useLimits(readAgain?: unknown) {
  const { value, problem, refresh } = useAnswer(answers.limits);
  const [now, setNow] = useState(Date.now);
  const previous = useRef(readAgain);
  useEffect(() => {
    if (previous.current !== readAgain && !document.hidden) {
      void refresh();
    }
    previous.current = readAgain;
  }, [readAgain, refresh]);
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const follow = () => {
      clearInterval(timer);
      if (!document.hidden) {
        setNow(Date.now());
        timer = setInterval(() => {
          setNow(Date.now());
          void refresh();
        }, TICK_MS);
      }
    };
    follow();
    document.addEventListener("visibilitychange", follow);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", follow);
    };
  }, [refresh]);
  return { value, problem, now };
}

function Windows({ limits, now }: { limits: PlanLimits; now: number }) {
  const asOf = ago(limits.at, now);
  return (
    <>
      {limits.windows.map((window) => (
        <div key={window.hours}>
          <dt>{windowName(window.hours)}</dt>
          <dd>
            {amountLeft(window)} {window.dollars && `of ${roundDollars(window.dollars.of)} `}left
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
  const [now] = useState(Date.now);
  const limits = limitsLeft(useContext(PlansContext)[provider], now);
  return limits !== undefined && <span className="plan-left">{leftText(limits)}</span>;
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

/** What is left of a subscription's scarcest window. */
export const leastLeft = (limits: PlanLimits): string =>
  byLeft(limits).slice(0, 1).map(amountLeft).join("");

export const leftText = (limits: PlanLimits): string => `${leastLeft(limits)} left`;

/** How long ago a provider said what is left, unless it just did. */
export function saidText({ at }: PlanLimits, now: number): string | undefined {
  const asOf = ago(at, now);
  return asOf === "now" ? undefined : `${asOf} ago`;
}

/** The scarcest window of a subscription as a bar, and the others in words. */
export function PlanBar({
  limits,
  isUnread,
}: {
  limits: PlanLimits;
  /** Its provider didn't say when last asked. */
  isUnread: boolean;
}) {
  const [first, ...others] = byLeft(limits);
  if (first === undefined) {
    return null;
  }
  const left = shareLeft(first);
  const more = [
    first.used > 0 ? `${windowName(first.hours)}, ${resetText(first)}` : windowName(first.hours),
    ...(first.dollars === undefined
      ? []
      : [`${percentText(left)} of ${roundDollars(first.dollars.of)} left`]),
    ...others.map((one) => `${windowName(one.hours)}: ${amountLeft(one)} left`),
  ];
  return (
    <div className="plan-bar" data-low={left < LOW ? "" : undefined}>
      <span className="bar-left" aria-hidden="true">
        <span style={{ inlineSize: `${left * 100}%` }} />
      </span>
      <span className="quiet">{more.join(". ")}</span>
      {isUnread && <PlanUnread />}
    </div>
  );
}

export const PlanUnread = () => <span className="quiet">Couldn’t read usage</span>;

/** Stands in for a `PlanBar` until what is left is read. */
export function PlanBarCover() {
  return (
    <div className="plan-bar" aria-hidden="true">
      <span className="bar-left" />
      <span className="quiet">
        <span className="ghost" style={{ inlineSize: "60%" }} />
      </span>
    </div>
  );
}

/** What is left of a model provider's subscription by its scarcest window, once it is known; read again whenever `readAgain` changes. */
export function usePlan(provider: string, readAgain: unknown) {
  const { value, now } = useLimits(readAgain);
  const limits = limitsLeft(value?.plans[provider], now);
  return limits === undefined
    ? undefined
    : { limits, now, left: scarcest(limits), name: FAMILIES.get(provider) ?? provider };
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

/** A line of a chat's sheet for a subscription, by its scarcest window. */
export function PlanLine({ plan: { limits, left, name } }: { plan: Plan }) {
  const [first] = byLeft(limits);
  return (
    <div className="setup-line" data-low={lowOf(left)}>
      <span className="ring">
        <Arc left={left} />
      </span>
      <span className="gist">{leftText(limits)}</span>
      <span className="from">
        of {name}
        {first !== undefined && first.used > 0 && `, ${resetText(first)}`}
      </span>
    </div>
  );
}

/** How much is left of the subscription a chat's model runs on, by its scarcest window, which a press spells out. */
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
  const { limits, now, left, name } = plan;
  const percent = Math.round(left * 100);
  return (
    <Popover.Root>
      <Popover.Trigger
        className="icon ring"
        aria-label={`${leastLeft(limits)} of ${name} left`}
        title={`${leastLeft(limits)} of ${name} left`}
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
