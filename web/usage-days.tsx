import { useMemo, useRef, useState } from "react";
import { costText, dayText } from "./figure-text.ts";
import { isIn } from "./usage-model.ts";
import type { Span } from "./usage-model.ts";

export const spanText = ({ from, to }: Span): string =>
  from === to ? `on ${dayText(from)}` : `from ${dayText(from)} to ${dayText(to)}`;

const NO_PARTS: ReadonlyArray<{ key: string; name: string }> = [];

type Spent = { day: string; cost: number; part?: string };

/**
 * A column for each day, in the `parts` it is made of, the first at its foot. Pressing one shows that day; another, the
 * days between; again, all.
 */
export function Days({
  days,
  rows,
  parts = NO_PARTS,
  span,
  onPress,
}: {
  days: ReadonlyArray<string>;
  rows: ReadonlyArray<Spent>;
  parts?: ReadonlyArray<{ key: string; name: string }>;
  span: Span | undefined;
  onPress: (day: string) => void;
}) {
  const [inspecting, inspect] = useState<string>();
  const dragged = useRef(false);
  const { columns, most } = useMemo(() => {
    const byDay = Map.groupBy(rows, ({ day }) => day);
    const sum = (of: ReadonlyArray<Spent>) => of.reduce((all, { cost }) => all + cost, 0);
    const totals = new Map(Array.from(byDay, ([day, own]) => [day, sum(own)]));
    const most = Math.max(...totals.values(), 0);
    const columns = days.map((day) => {
      const own = byDay.get(day) ?? [];
      const total = totals.get(day) ?? 0;
      const of = parts
        .map(({ key, name }) => ({
          key,
          name,
          cost: sum(own.filter(({ part }) => part === key)),
        }))
        .filter(({ cost }) => cost > 0);
      const label = [
        `${dayText(day)}: ${costText(total)}`,
        ...(of.length > 1 ? of.map(({ name, cost }) => `${name} ${costText(cost)}`) : []),
      ].join(", ");
      return { day, total, of, label };
    });
    return { columns, most };
  }, [days, rows, parts]);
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
        {columns.map(({ day, total, of, label }) => {
          return (
            <button
              key={day}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={span !== undefined && isIn(span, day)}
              data-inspecting={inspecting === label ? "" : undefined}
              onClick={(event) => {
                if (event.detail === 0 || !dragged.current) {
                  onPress(day);
                }
              }}
            >
              <span
                className="column"
                style={{ blockSize: `${most === 0 ? 0 : (Math.max(0, total) / most) * 100}%` }}
              >
                {parts.length === 0 ? (
                  <span style={{ blockSize: "100%" }} />
                ) : (
                  of.map(({ key, cost }) => (
                    <span
                      key={key}
                      data-part={parts.findIndex((part) => part.key === key)}
                      style={{ blockSize: `${(cost / total) * 100}%` }}
                    />
                  ))
                )}
              </span>
            </button>
          );
        })}
      </div>
      <div className="ends quiet">
        <span>{dayText(days[0] ?? "")}</span>
        <span>{dayText(days.at(-1) ?? "")}</span>
      </div>
      {parts.length > 1 && (
        <p className="legend quiet">
          {parts.map(({ key, name }, index) => (
            <span key={key}>
              <span className="swatch" data-part={index} />
              {name}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
