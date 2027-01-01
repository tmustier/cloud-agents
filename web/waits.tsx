import { CalendarMonthIcon } from "@earendil-works/elanor-icons-react/calendar-month";
import { VisibilityIcon } from "@earendil-works/elanor-icons-react/visibility";
import { WebAssetIcon } from "@earendil-works/elanor-icons-react/web-asset";
import { Popover } from "@earendil-works/elanor-react";
import type { ReactNode } from "react";
import {
  moment,
  momentFrom,
  RESULTS,
  runningScript,
  scheduleLabel,
} from "../clients/pi-roam/shared/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/shared/schedule-label.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { isRunnerWatch, watchLabel } from "../clients/pi-roam/shared/watch-label.ts";
import { useCoarsePointer } from "./hooks.ts";
import { useMinute } from "./minute.ts";
import { CloseIcon, TerminalIcon } from "./icons.tsx";

function WatchAddress({ url, label }: { url: string; label: string }) {
  const touch = useCoarsePointer();
  if (isRunnerWatch(url)) {
    return label;
  }
  if (!touch) {
    return (
      <a href={url} target="_blank" rel="noreferrer" title={url}>
        {label}
      </a>
    );
  }
  return (
    <Popover.Root>
      <Popover.Trigger className="name">{label}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" sideOffset={8}>
          <Popover.Popup aria-label={label}>
            <a className="touch-detail" href={url} target="_blank" rel="noreferrer">
              {url}
            </a>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Line({
  sign,
  end,
  disabled,
  onEnd,
  children,
}: {
  sign: ReactNode;
  /** What its cross does. */
  end: string;
  disabled: boolean;
  onEnd: () => void;
  children: ReactNode;
}) {
  return (
    <li className="aside">
      <span className="sign">{sign}</span>
      <span className="gist">{children}</span>
      <button type="button" className="icon" aria-label={end} disabled={disabled} onClick={onEnd}>
        <CloseIcon />
      </button>
    </li>
  );
}

/** What wakes the agent once, and what it has open for its owner: a line for each, with a cross that ends it. */
export function Waits({
  isAtRest,
  watches,
  schedules,
  portals,
  disabled,
  onStop,
  onEnd,
  onOpen,
  onClose,
}: {
  /** Whether it waits for these before it goes on. */
  isAtRest: (item: string) => boolean;
  watches: ReadonlyArray<string>;
  schedules: ReadonlyArray<ScheduleRow>;
  portals: NonNullable<AgentRow["portals"]>;
  disabled: boolean;
  onStop: (url: string) => void;
  onEnd: (schedule: string) => void;
  onOpen: (port: number) => void;
  onClose: (port: number) => void;
}) {
  const now = useMinute();
  return (
    <>
      {watches.map((url) => {
        const label = watchLabel(url);
        const waits = isRunnerWatch(url)
          ? "Waiting for"
          : `Waiting for ${label.includes("@") ? "the checks" : "news"} of`;
        return (
          <Line
            key={url}
            sign={<VisibilityIcon />}
            end={`Stop ${isAtRest(url) ? waits.toLowerCase() : "watching"} ${label}`}
            disabled={disabled}
            onEnd={() => onStop(url)}
          >
            {isAtRest(url) ? waits : "Watching"} <WatchAddress url={url} label={label} />
          </Line>
        );
      })}
      {schedules.map((row) => {
        if (row.isCommand === true) {
          const what = row.doing ?? "a command";
          return (
            <Line
              key={row.id}
              sign={<TerminalIcon />}
              end={`Stop the command: ${row.doing ?? row.message}`}
              disabled={disabled}
              onEnd={() => onEnd(row.id)}
            >
              {row.doing === undefined && (isAtRest(row.id) ? "Waiting for " : "Running ")}
              <Popover.Root>
                <Popover.Trigger className="name">{what}</Popover.Trigger>
                <ScheduleDetails row={row} when={row.doing ?? "Command"} />
              </Popover.Root>
            </Line>
          );
        }
        const when =
          "once" in row.time ? momentFrom(row.time.once, now, "en") : scheduleLabel(row, "en");
        const script = runningScript([row]);
        return (
          <Line
            key={row.id}
            sign={<CalendarMonthIcon />}
            end={isAtRest(row.id) ? `Stop waiting until ${when}` : `Stop the schedule: ${when}`}
            disabled={disabled}
            onEnd={() => onEnd(row.id)}
          >
            {script === undefined ? (isAtRest(row.id) ? "Waiting until" : "Set for") : "Running"}{" "}
            <Popover.Root>
              <Popover.Trigger className="name">
                {script === undefined ? when : `a script since ${moment(script.startedAt, "en")}`}
              </Popover.Trigger>
              <ScheduleDetails row={row} when={when} />
            </Popover.Root>
          </Line>
        );
      })}
      {portals.map(({ port, title }) => (
        <Line
          key={port}
          sign={<WebAssetIcon />}
          end={`Close the portal: ${title}`}
          disabled={disabled}
          onEnd={() => onClose(port)}
        >
          <button type="button" className="name" onClick={() => onOpen(port)}>
            {title}
          </button>
        </Line>
      ))}
    </>
  );
}

function ScheduleDetails({ row, when }: { row: ScheduleRow; when: string }) {
  return (
    <Popover.Portal>
      <Popover.Positioner side="top" sideOffset={8}>
        <Popover.Popup>
          <div className="schedule">
            <Popover.Title>{when}</Popover.Title>
            {row.message !== row.doing && <p>{row.message}</p>}
            {row.script !== undefined && (
              <>
                <p className="quiet">
                  Wakes the agent only if this script prints something or fails:
                </p>
                <pre className="code">{row.script}</pre>
              </>
            )}
            <p className="quiet">
              {row.isCommand === true
                ? "The agent continues when it ends. Time limit: "
                : "Next run: "}
              {moment(row.nextAt, "en")}
              {row.last !== undefined && (
                <>
                  <br />
                  {`Last run: ${moment(row.last.at, "en")}, ${RESULTS.en[row.last.result] ?? row.last.result}`}
                </>
              )}
            </p>
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}
