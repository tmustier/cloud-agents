import { CalendarMonthIcon } from "@earendil-works/elanor-icons-react/calendar-month";
import { VisibilityIcon } from "@earendil-works/elanor-icons-react/visibility";
import { WebAssetIcon } from "@earendil-works/elanor-icons-react/web-asset";
import { Chip, Popover } from "@earendil-works/elanor-react";
import { moment, RESULTS, scheduleLabel } from "../clients/pi-roam/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { watchLabel } from "../clients/pi-roam/watch-label.ts";
import { MarkSign } from "./agent-list.tsx";
import { useCoarsePointer } from "./hooks.ts";
import { CloseIcon } from "./icons.tsx";

function WatchAddress({ url, label }: { url: string; label: string }) {
  const touch = useCoarsePointer();
  if (!touch) {
    return (
      <a href={url} target="_blank" rel="noreferrer" title={url}>
        {label}
      </a>
    );
  }
  return (
    <Popover.Root>
      <Popover.Trigger className="watch-address">{label}</Popover.Trigger>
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

/**
 * What an agent at rest waits for before it goes on by itself, where the chat says "Working…" while it runs:
 * a line for each, with a button that calls it off.
 */
export function Awaited({
  watches,
  schedules,
  disabled,
  onStop,
  onEnd,
}: {
  watches: ReadonlyArray<string>;
  schedules: ReadonlyArray<ScheduleRow>;
  disabled: boolean;
  onStop: (url: string) => void;
  onEnd: (schedule: string) => void;
}) {
  if (watches.length + schedules.length === 0) {
    return null;
  }
  return (
    <ul className="awaited">
      {watches.map((url) => {
        const label = watchLabel(url);
        const what = label.includes("@") ? "the checks of" : "news of";
        return (
          <li key={url}>
            <MarkSign mark="waiting" />
            <span>
              Waiting for {what} <WatchAddress url={url} label={label} />
              <button
                type="button"
                className="icon"
                aria-label={`Stop waiting for ${what} ${label}`}
                disabled={disabled}
                onClick={() => onStop(url)}
              >
                <CloseIcon />
              </button>
            </span>
          </li>
        );
      })}
      {schedules.map((row) => {
        const when = scheduleLabel(row, "en");
        return (
          <li key={row.id}>
            <MarkSign mark="waiting" />
            <span>
              Waiting until{" "}
              <Popover.Root>
                <Popover.Trigger className="when">{when}</Popover.Trigger>
                <ScheduleDetails row={row} when={when} />
              </Popover.Root>
              <button
                type="button"
                className="icon"
                aria-label={`Stop waiting until ${when}`}
                disabled={disabled}
                onClick={() => onEnd(row.id)}
              >
                <CloseIcon />
              </button>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** What the agent has open for its owner, and what wakes it: news on GitHub, and its schedules. */
export function WatchChips({
  watches,
  schedules,
  portals,
  disabled,
  onStop,
  onEnd,
  onOpen,
  onClose,
}: {
  watches: ReadonlyArray<string>;
  schedules: ReadonlyArray<ScheduleRow>;
  portals: NonNullable<AgentRow["portals"]>;
  disabled: boolean;
  onStop: (url: string) => void;
  onEnd: (schedule: string) => void;
  onOpen: (port: number) => void;
  onClose: (port: number) => void;
}) {
  if (watches.length + schedules.length + portals.length === 0) {
    return null;
  }
  return (
    <div className="watches">
      {portals.map(({ port, title }) => (
        <Chip.Root key={port}>
          <Chip.Icon>
            <WebAssetIcon />
          </Chip.Icon>
          <Chip.Label>
            <button type="button" className="when" onClick={() => onOpen(port)}>
              {title}
            </button>
          </Chip.Label>
          <Chip.Remove
            aria-label={`Close the portal: ${title}`}
            disabled={disabled}
            onClick={() => onClose(port)}
          />
        </Chip.Root>
      ))}
      {watches.map((url) => (
        <Chip.Root key={url}>
          <Chip.Icon>
            <VisibilityIcon />
          </Chip.Icon>
          <Chip.Label>
            <WatchAddress url={url} label={`Watching ${watchLabel(url)}`} />
          </Chip.Label>
          <Chip.Remove
            aria-label={`Stop watching ${watchLabel(url)}`}
            disabled={disabled}
            onClick={() => onStop(url)}
          />
        </Chip.Root>
      ))}
      {schedules.map((row) => (
        <Chip.Root key={row.id}>
          <Chip.Icon>
            <CalendarMonthIcon />
          </Chip.Icon>
          <ScheduleButton row={row} />
          <Chip.Remove
            aria-label={`Stop the schedule: ${scheduleLabel(row, "en")}`}
            disabled={disabled}
            onClick={() => onEnd(row.id)}
          />
        </Chip.Root>
      ))}
    </div>
  );
}

function ScheduleButton({ row }: { row: ScheduleRow }) {
  const when = scheduleLabel(row, "en");
  return (
    <Popover.Root>
      <Chip.Label>
        <Popover.Trigger className="when">{when}</Popover.Trigger>
      </Chip.Label>
      <ScheduleDetails row={row} when={when} />
    </Popover.Root>
  );
}

function ScheduleDetails({ row, when }: { row: ScheduleRow; when: string }) {
  return (
    <Popover.Portal>
      <Popover.Positioner side="top" sideOffset={8}>
        <Popover.Popup>
          <div className="schedule">
            <Popover.Title>{when}</Popover.Title>
            <p>{row.message}</p>
            {row.script !== undefined && (
              <>
                <p className="quiet">
                  Wakes the agent only if this script prints something or fails:
                </p>
                <pre className="code">{row.script}</pre>
              </>
            )}
            <p className="quiet">
              Next: {moment(row.nextAt, "en")}
              {row.last !== undefined && (
                <>
                  <br />
                  {`Last: ${moment(row.last.at, "en")}, ${RESULTS.en[row.last.result] ?? row.last.result}`}
                </>
              )}
            </p>
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}
