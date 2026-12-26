import { useEffect, useState } from "react";
import { limitsLeft } from "../src/claude-limits.ts";
import type { LimitWindow } from "../src/claude-limits.ts";
import { ago } from "./agent-list.tsx";
import { api } from "./api.ts";
import { percentText } from "./figure-text.ts";
import { useRead } from "./hooks.ts";

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayAndTime = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});

const left = ({ hours, used, resetsAt }: LimitWindow): string =>
  `${percentText(Math.max(0, 1 - used))} left, resets ${(hours < 24 ? time : dayAndTime).format(resetsAt)}`;

// agent-default (not a user rule): 2026-12-26 — how often an open screen checks what has ended.
const TICK_MS = 60_000;

/** What is left of the Claude subscription; nothing until a model has answered on one, or once its window has ended. */
export function ClaudeLimit() {
  const { value } = useRead(api.limits);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const limits = limitsLeft(value ?? undefined, now);
  if (limits === undefined) {
    return null;
  }
  const asOf = ago(limits.at, now);
  return (
    <dl className="detail limit">
      {limits.windows.map((window) => (
        <div key={window.hours}>
          <dt>Claude, {window.hours < 24 ? `${window.hours} hours` : "week"}</dt>
          <dd>{left(window)}</dd>
        </div>
      ))}
      <div>
        <dt>As of</dt>
        <dd>{asOf === "now" ? asOf : `${asOf} ago`}</dd>
      </div>
    </dl>
  );
}
